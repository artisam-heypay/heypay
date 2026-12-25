import { describe, it, expect, beforeEach, vi } from "vitest";
import { cookieJar } from "../../helpers/mock-cookies";
import { resetDb } from "../../helpers/db";
import { NextRequest } from "next/server";

vi.mock("@/server/redis", async () => {
  const { makeFakeRedis } = await import("../../helpers/fake-redis");
  return { redis: makeFakeRedis() };
});

import { redis } from "@/server/redis";
import { db } from "@/server/db";
import { hashPassword } from "@/server/auth/password";
import { SESSION_COOKIE } from "@/server/auth/sessions";
import { loginAction } from "@/app/(auth)/actions";
import { POST } from "@/app/api/auth/login/route";
import { signInWithPassword } from "@/server/auth/login";

const fake = redis as unknown as { _reset: () => void };

const ctx = { params: Promise.resolve({}) };
const mk = (body: unknown) =>
  new NextRequest("http://localhost:3000/api/auth/login", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
      origin: "http://localhost:3000",
    },
    body: JSON.stringify(body),
  });

async function seedUser() {
  await db.user.create({
    data: { username: "alice", passwordHash: await hashPassword("supersecret1"), role: "PAYER" },
  });
}

describe("POST /api/auth/login", () => {
  beforeEach(async () => {
    cookieJar.clear();
    fake._reset();
    await resetDb();
    await seedUser();
  });

  it("logs in with correct credentials and sets a cookie", async () => {
    const res = await POST(mk({ username: "alice", password: "supersecret1" }), ctx);
    expect(res.status).toBe(200);
    expect((await res.json()).user).toMatchObject({ username: "alice", role: "PAYER" });
    expect(cookieJar.get(SESSION_COOKIE)?.value).toBeTruthy();
  });

  it("returns the SAME generic 401 for wrong password and unknown user", async () => {
    const wrong = await POST(mk({ username: "alice", password: "nope" }), ctx);
    const unknown = await POST(mk({ username: "ghost", password: "whatever1" }), ctx);
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect((await wrong.json()).error.message).toBe((await unknown.json()).error.message);
  });

  it("logs in with the account's email, however it is capitalised", async () => {
    await db.user.update({
      where: { username: "alice" },
      data: { email: "alice@example.com", emailVerifiedAt: new Date() },
    });
    const res = await POST(mk({ username: "Alice@Example.com", password: "supersecret1" }), ctx);
    expect(res.status).toBe(200);
    expect((await res.json()).user).toMatchObject({ username: "alice" });
  });

  it("gives a Google-only account, which has no password, the same generic 401", async () => {
    await db.user.create({
      data: { username: "gina", email: "gina@example.com", googleSub: "sub-1", role: "PAYER" },
    });
    const res = await POST(mk({ username: "gina@example.com", password: "anything1" }), ctx);
    const unknown = await POST(mk({ username: "ghost", password: "whatever1" }), ctx);
    expect(res.status).toBe(401);
    expect((await res.json()).error.message).toBe((await unknown.json()).error.message);
  });

  it("locks the account after repeated failures (429 on the 6th attempt)", async () => {
    for (let i = 0; i < 5; i++) {
      const r = await POST(mk({ username: "alice", password: "wrongpw" }), ctx);
      expect(r.status).toBe(401);
    }
    const sixth = await POST(mk({ username: "alice", password: "supersecret1" }), ctx);
    expect(sixth.status).toBe(429); // locked even though the password is now correct
  });

  it("locks out the address guessing, not the owner of the account", async () => {
    const from = (ip: string, password: string) =>
      signInWithPassword({ username: "alice", password }, { ip }).then(
        () => "in",
        (e: { status: number }) => e.status,
      );
    for (let i = 0; i < 5; i++) expect(await from("203.0.113.9", "wrongpw")).toBe(401);
    expect(await from("203.0.113.9", "supersecret1")).toBe(429);
    expect(await from("198.51.100.7", "supersecret1")).toBe("in");
  });

  it("still locks an account that is guessed at from many addresses", async () => {
    const alice = await db.user.findUniqueOrThrow({ where: { username: "alice" } });
    await redis.set(`fails:${alice.id}`, "99");
    const from = (ip: string, password: string) =>
      signInWithPassword({ username: "alice", password }, { ip }).catch(
        (e: { status: number }) => e.status,
      );
    expect(await from("203.0.113.100", "wrongpw")).toBe(401);
    expect(await from("198.51.100.7", "supersecret1")).toBe(429);
  });

  it("limits how many accounts one address can try through the sign-in form", async () => {
    const attempt = async (username: string) => {
      const data = new FormData();
      data.set("username", username);
      data.set("password", "supersecret1");
      return (await loginAction({}, data)).error;
    };
    for (let i = 0; i < 20; i++) expect(await attempt(`ghost${i}`)).toMatch(/Invalid/);
    expect(await attempt("alice")).toBeTruthy();
    expect(cookieJar.get(SESSION_COOKIE)).toBeUndefined();
  });

  it("lets a crowd on one Wi-Fi sign in, since a right password uses up nothing", async () => {
    const passwordHash = await hashPassword("supersecret1");
    const crowd = Array.from({ length: 30 }, (_, i) => `guest${i}`);
    await db.user.createMany({
      data: crowd.map((username) => ({ username, passwordHash, role: "PAYER" as const })),
    });
    for (const username of crowd) {
      expect((await POST(mk({ username, password: "supersecret1" }), ctx)).status).toBe(200);
    }
  });

  it("does not let right passwords buy more guesses at other accounts", async () => {
    for (let i = 0; i < 20; i++) {
      if (i % 5 === 0) {
        expect((await POST(mk({ username: "alice", password: "supersecret1" }), ctx)).status).toBe(
          200,
        );
      }
      expect((await POST(mk({ username: `ghost${i}`, password: "guess" }), ctx)).status).toBe(401);
    }
    expect((await POST(mk({ username: "ghost99", password: "guess" }), ctx)).status).toBe(429);
  });

  it("limits how often one account can sign in", async () => {
    const signIn = async () =>
      (await POST(mk({ username: "alice", password: "supersecret1" }), ctx)).status;
    for (let i = 0; i < 20; i++) expect(await signIn()).toBe(200);
    expect(await signIn()).toBe(429);
  });

  it("counts wrong passwords on the sign-in form towards the same lock", async () => {
    const form = async (password: string) => {
      const data = new FormData();
      data.set("username", "alice");
      data.set("password", password);
      return (await loginAction({}, data)).error;
    };
    for (let i = 0; i < 5; i++) expect(await form("wrongpw")).toMatch(/Invalid/);
    expect(await form("supersecret1")).toMatch(/temporarily locked/);
    expect((await POST(mk({ username: "alice", password: "supersecret1" }), ctx)).status).toBe(429);
    expect(cookieJar.get(SESSION_COOKIE)).toBeUndefined();
  });
});
