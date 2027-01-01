import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cookieJar } from "../../helpers/mock-cookies";
import { resetDb } from "../../helpers/db";
import { db } from "@/server/db";
import { hashPassword } from "@/server/auth/password";
import { createSession } from "@/server/auth/sessions";
import { dec } from "@/lib/money";
import { POST as change } from "@/app/api/auth/password/route";
import { POST as send } from "@/app/api/wallet/send/route";
import { POST as check } from "@/app/api/wallet/send/check/route";
import { executeSend, planSend } from "@/server/payer/send";

vi.mock("@/server/redis", async () => {
  const { makeFakeRedis } = await import("../../helpers/fake-redis");
  return { redis: makeFakeRedis() };
});
vi.mock("@/server/payer/send", () => ({ executeSend: vi.fn(), planSend: vi.fn() }));

const password = "owner-password";
const details = {
  asset: "XLM",
  amount: "10",
  destination: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  memo: null,
} as const;
const request = { ...details, password, requestId: randomUUID() };
function post(route: typeof send, body: unknown, site = "same-origin") {
  const path =
    route === change ? "auth/password" : route === send ? "wallet/send" : "wallet/send/check";
  return route(
    new NextRequest("http://localhost:3000/api/" + path, {
      method: "POST",
      headers: { "sec-fetch-site": site, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({}) },
  );
}

async function login(role: "PAYER" | "MERCHANT" = "PAYER", google = false) {
  const user = await db.user.create({
    data: {
      username: "ana",
      role,
      ...(google ? { googleSub: "google-1" } : { passwordHash: await hashPassword(password) }),
    },
  });
  await createSession(user.id, {});
  return user.id;
}

beforeEach(async () => {
  cookieJar.clear();
  vi.clearAllMocks();
  await resetDb();
  vi.mocked(executeSend).mockResolvedValue({ ...details, amount: dec(10), txHash: "a".repeat(64) });
});

describe.each([
  ["check", check],
  ["send", send],
] as const)("%s", (_, route) => {
  it("requires a payer", async () => {
    expect((await post(route, request)).status).toBe(401);
    await login("MERCHANT");
    expect((await post(route, request)).status).toBe(403);
    expect(planSend).not.toHaveBeenCalled();
    expect(executeSend).not.toHaveBeenCalled();
  });

  it("rejects cross-origin requests and bad input before planning or sending", async () => {
    await login();
    expect((await post(route, request, "cross-site")).status).toBe(403);
    expect((await post(route, { ...request, destination: "invalid" })).status).toBe(400);
    if (route === send) expect((await post(send, details)).status).toBe(400);
    expect(planSend).not.toHaveBeenCalled();
    expect(executeSend).not.toHaveBeenCalled();
  });
});

it("reviews the amount and fee without a password or a transfer", async () => {
  await login();
  vi.mocked(planSend).mockResolvedValue({
    ...details,
    amount: dec(10),
    feeXlm: dec("0.00001"),
    lockedXlm: dec(1),
    opensAccount: true,
  });
  expect(await (await post(check, details)).json()).toEqual({
    ...details,
    amount: "10.0000000",
    feeXlm: "0.0000100",
    opensAccount: true,
  });
  expect(executeSend).not.toHaveBeenCalled();
});

it("shares five wrong guesses with password changes and sends nothing", async () => {
  await login();
  for (let i = 0; i < 4; i++) {
    expect(
      (await post(change, { currentPassword: "bad", newPassword: "new-password" })).status,
    ).toBe(401);
  }
  const wrong = await post(send, { ...request, password: "bad" });
  expect(wrong.status).toBe(401);
  expect((await wrong.json()).error.code).toBe("WRONG_PASSWORD");
  expect((await post(send, request)).status).toBe(429);
  expect(executeSend).not.toHaveBeenCalled();
});

it("returns the password token after each correct password and never forwards the password", async () => {
  const userId = await login();
  for (let i = 0; i < 6; i++) {
    const requestId = randomUUID();
    const res = await post(send, { ...request, requestId });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      amount: "10.0000000",
      txUrl: expect.stringContaining("a".repeat(64)),
    });
    expect(executeSend).toHaveBeenLastCalledWith({
      ...details,
      userId,
      amount: dec(10),
      requestId,
    });
  }
});

it("accepts a fresh Google sign-in and refuses the same session after ten minutes", async () => {
  const userId = await login("PAYER", true);
  const body = { ...details, requestId: randomUUID() };
  expect((await post(send, body)).status).toBe(200);
  await db.session.updateMany({
    where: { userId },
    data: { createdAt: new Date(Date.now() - 600_000) },
  });
  const res = await post(send, { ...body, requestId: randomUUID() });
  expect(res.status).toBe(403);
  expect((await res.json()).error.code).toBe("CONFIRM_WITH_GOOGLE");
  expect(executeSend).toHaveBeenCalledTimes(1);
});
