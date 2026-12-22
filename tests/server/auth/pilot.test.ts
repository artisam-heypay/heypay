import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cookieJar } from "../../helpers/mock-cookies";
import { resetDb } from "../../helpers/db";
import { NextRequest } from "next/server";

vi.mock("@/server/redis", async () => {
  const { makeFakeRedis } = await import("../../helpers/fake-redis");
  return { redis: makeFakeRedis() };
});
vi.mock("@/server/stellar/wallet", () => ({
  walletService: {
    generate: () => ({ publicKey: "GTEST", encryptedSecret: "v1:enc", secretKeyVersion: 1 }),
  },
}));
vi.mock("@/server/email/send", () => ({ sendEmail: vi.fn(async () => undefined) }));

import { redis } from "@/server/redis";
import { db } from "@/server/db";
import { sendEmail } from "@/server/email/send";
import { hashPassword } from "@/server/auth/password";
import { pilotAdmits, pilotInviteOnly } from "@/server/auth/pilot";
import { resolveGoogleAccount } from "@/server/auth/google";
import {
  createSession,
  getSessionUser,
  lookupSession,
  SESSION_COOKIE,
} from "@/server/auth/sessions";
import { loginAction } from "@/app/(auth)/actions";
import { POST as LOGIN } from "@/app/api/auth/login/route";
import { POST as SIGNUP } from "@/app/api/auth/signup/route";
import { POST as RESEND } from "@/app/api/auth/signup/resend/route";
import { POST as VERIFY } from "@/app/api/auth/signup/verify/route";

const ctx = { params: Promise.resolve({}) };
const mk = (path: string, body: unknown) =>
  new NextRequest(`http://localhost:3000/api/auth/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
      origin: "http://localhost:3000",
    },
    body: JSON.stringify(body),
  });

const PASSWORD = "supersecret1";
async function makeUser(email: string | null, role: "PAYER" | "ADMIN" = "PAYER") {
  return db.user.create({
    data: {
      username: `u_${Math.random().toString(36).slice(2)}`,
      email,
      passwordHash: await hashPassword(PASSWORD),
      role,
    },
  });
}
const signup = (email: string) =>
  SIGNUP(mk("signup", { email, username: "new_user", password: PASSWORD, role: "PAYER" }), ctx);

beforeEach(async () => {
  vi.stubEnv("PILOT_INVITE_ONLY", "true");
  vi.stubEnv("PILOT_ALLOWED_EMAILS", " Ana@Example.com, ben@example.com ");
  cookieJar.clear();
  (redis as unknown as { _reset: () => void })._reset();
  vi.mocked(sendEmail).mockClear();
  await resetDb();
});
afterEach(() => vi.unstubAllEnvs());

describe("whether the pilot is invite-only", () => {
  it.each([
    ["testnet", "", false],
    ["testnet", "true", true],
    ["mainnet", "", true],
    ["mainnet", "flase", true],
    ["mainnet", "false", false],
  ])("on %s with PILOT_INVITE_ONLY=%j: %s", (network, flag, expected) => {
    vi.stubEnv("STELLAR_NETWORK", network);
    vi.stubEnv("STELLAR_NETWORK_PASSPHRASE", "");
    vi.stubEnv("PILOT_INVITE_ONLY", flag);
    expect(pilotInviteOnly()).toBe(expected);
  });

  it("admits nobody but admins while the list is empty", () => {
    vi.stubEnv("PILOT_ALLOWED_EMAILS", "");
    expect(pilotAdmits({ email: "" })).toBe(false);
    expect(pilotAdmits({ email: "ana@example.com" })).toBe(false);
    expect(pilotAdmits({ email: null, role: "ADMIN" })).toBe(true);
  });
});

describe("email sign-up", () => {
  it("refuses an email not on the list, and emails it nothing", async () => {
    const res = await signup("stranger@example.com");
    expect(res.status).toBe(403);
    expect((await res.json()).error.message).toMatch(/invite-only pilot/);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await db.pendingSignup.count()).toBe(0);
  });

  it("creates the account of an invited email, however it is capitalised", async () => {
    expect((await signup("ANA@example.com")).status).toBe(202);
    const code = vi.mocked(sendEmail).mock.calls[0]![0].text.match(/\b\d{6}\b/)![0];
    expect((await VERIFY(mk("signup/verify", { code }), ctx)).status).toBeLessThan(300);
    expect(await getSessionUser()).toMatchObject({ username: "new_user" });
  });

  it("creates no account when the invite is withdrawn before the code is entered", async () => {
    await signup("ana@example.com");
    const code = vi.mocked(sendEmail).mock.calls[0]![0].text.match(/\b\d{6}\b/)![0];
    vi.stubEnv("PILOT_ALLOWED_EMAILS", "ben@example.com");
    expect((await VERIFY(mk("signup/verify", { code }), ctx)).status).toBe(403);
    expect(await db.user.count()).toBe(0);
    // Nor is a new code sent, even once the wait between codes is over.
    await db.pendingSignup.updateMany({ data: { lastSentAt: new Date(0) } });
    expect((await RESEND(mk("signup/resend", {}), ctx)).status).toBe(403);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });
});

describe("Google sign-in", () => {
  const profile = (email: string) => ({ sub: `sub-${email}`, email, emailVerified: true });

  it("refuses a new person not on the list and creates nothing", async () => {
    expect(await resolveGoogleAccount(profile("stranger@example.com"), "PAYER")).toEqual({
      kind: "not_invited",
    });
    expect(await db.user.count()).toBe(0);
  });

  it("refuses an existing account not on the list, without linking it", async () => {
    const user = await makeUser("stranger@example.com");
    expect(await resolveGoogleAccount(profile("stranger@example.com"), null)).toEqual({
      kind: "not_invited",
    });
    expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).googleSub).toBeNull();
  });

  it("refuses an account already linked to Google once it is off the list", async () => {
    await resolveGoogleAccount(profile("ana@example.com"), "PAYER");
    vi.stubEnv("PILOT_ALLOWED_EMAILS", "ben@example.com");
    expect(await resolveGoogleAccount(profile("ana@example.com"), null)).toEqual({
      kind: "not_invited",
    });
  });

  it("signs up an invited person", async () => {
    expect(await resolveGoogleAccount(profile("ana@example.com"), "PAYER")).toMatchObject({
      kind: "signed_in",
      created: true,
    });
  });
});

describe("password sign-in", () => {
  const login = (username: string, password = PASSWORD) =>
    LOGIN(mk("login", { username, password }), ctx);
  const form = (username: string, password = PASSWORD) => {
    const data = new FormData();
    data.set("username", username);
    data.set("password", password);
    return data;
  };

  it("refuses an account not on the list, on the API and on the form", async () => {
    await makeUser("stranger@example.com");
    expect((await login("stranger@example.com")).status).toBe(403);
    expect((await loginAction({}, form("stranger@example.com"))).error).toMatch(/invite-only/);
    expect(cookieJar.get(SESSION_COOKIE)).toBeUndefined();
    expect(await db.session.count()).toBe(0);
  });

  it("says nothing about the pilot when the password is wrong", async () => {
    await makeUser("stranger@example.com");
    expect((await login("stranger@example.com", "wrong-pass")).status).toBe(401);
    expect((await loginAction({}, form("stranger@example.com", "wrong-pass"))).error).toMatch(
      /Invalid/,
    );
  });

  it("lets invited people and admins in", async () => {
    await makeUser("ana@example.com");
    expect((await login("ana@example.com")).status).toBe(200);
    const admin = await makeUser(null, "ADMIN");
    expect((await login(admin.username)).status).toBe(200);
  });
});

it("ends a session already open when its email comes off the list", async () => {
  const user = await makeUser("ana@example.com");
  await createSession(user.id, {});
  const token = cookieJar.get(SESSION_COOKIE)!.value;
  expect(await getSessionUser()).toMatchObject({ id: user.id });
  vi.stubEnv("PILOT_ALLOWED_EMAILS", "ben@example.com");
  expect(await getSessionUser()).toBeNull();
  expect(await lookupSession(token)).toBeNull();
});
