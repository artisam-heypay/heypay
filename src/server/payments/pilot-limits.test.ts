import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { makeMerchant, makePayer, resetDb } from "../../../tests/helpers/db";
import { db } from "@/server/db";
import { dec } from "@/lib/money";
import type { PaymentStatus } from "@/generated/prisma/client";
import { newPaymentReference } from "./reference";

vi.mock("@/server/queue/queues", () => ({ enqueueSettle: vi.fn(async () => {}) }));

import { confirmPayment } from "./confirm";
import { assertWithinPilotLimits, pilotLimits, pilotLimitsNote } from "./pilot-limits";
import { createQuote, payableAssets } from "./quote";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** `authorizedAgoMs` is when the payer confirmed it; a payment never confirmed has none. */
async function makePayment(
  payerId: string,
  amountPhp: string,
  status: PaymentStatus,
  authorizedAgoMs = 0,
): Promise<string> {
  const { id } = await db.payment.create({
    data: {
      reference: newPaymentReference(),
      payerId,
      amountPhp,
      quotedRate: "10.00000000",
      amountAsset: dec(amountPhp).dividedBy(10).toFixed(7),
      networkFeeXlm: "0.0000100",
      status,
      // Quoted a minute before it was confirmed.
      createdAt: new Date(Date.now() - authorizedAgoMs - MINUTE),
      quoteExpiresAt: new Date(Date.now() + 90_000),
      ...(status !== "QUOTED" && {
        events: {
          create: {
            fromStatus: "QUOTED",
            toStatus: "AUTHORIZED",
            createdAt: new Date(Date.now() - authorizedAgoMs),
          },
        },
      }),
    },
  });
  return id;
}

const confirm = (paymentId: string, payerId: string) =>
  confirmPayment({ paymentId, payerId, idemKey: randomUUID() });

beforeEach(async () => {
  vi.stubEnv("PILOT_MAX_PAYMENT_PHP", "250");
  vi.stubEnv("PILOT_MAX_USER_DAILY_PHP", "500");
  vi.stubEnv("QR_PAYOUT_RAIL", "mock"); // the payments here have no shop
  await resetDb();
});
afterEach(() => vi.unstubAllEnvs());

describe("the limits in force", () => {
  it("has none off mainnet and the pilot's own on mainnet when nothing is set", () => {
    vi.stubEnv("PILOT_MAX_PAYMENT_PHP", "");
    vi.stubEnv("PILOT_MAX_USER_DAILY_PHP", "");
    expect(pilotLimits()).toEqual({ perPayment: null, perDay: null });
    expect(pilotLimitsNote()).toBeNull();
    vi.stubEnv("STELLAR_NETWORK", "mainnet");
    vi.stubEnv("STELLAR_NETWORK_PASSPHRASE", "");
    expect(pilotLimitsNote()).toBe(
      "Pilot limit: up to ₱250.00 per payment and ₱500.00 in 24 hours.",
    );
  });

  it.each(["0", "-5", "abc", "1e3", "250.005", "₱250", "Infinity"])("refuses %j", (value) => {
    vi.stubEnv("PILOT_MAX_PAYMENT_PHP", value);
    expect(() => pilotLimits()).toThrow(/PILOT_MAX_PAYMENT_PHP must be a positive peso amount/);
  });
});

describe("one payment", () => {
  it("may be the limit exactly, and not a centavo more", async () => {
    const { user } = await makePayer();
    const check = (php: string) =>
      assertWithinPilotLimits(db, { payerId: user.id, amountPhp: dec(php) });
    await expect(check("250.00")).resolves.toBeUndefined();
    await expect(check("250.01")).rejects.toMatchObject({
      status: 400,
      message: "During the pilot, one payment can be up to ₱250.00.",
    });
  });

  it("is refused at the quote, before a price is asked for or a payment made", async () => {
    const { user } = await makePayer();
    const { merchant } = await makeMerchant();
    const input = { payerId: user.id, merchantId: merchant.id, amountPhp: dec("251") };
    await expect(createQuote(input)).rejects.toThrow(/one payment can be up to/);
    await expect(payableAssets(user.id, dec("251"))).rejects.toThrow(/one payment can be up to/);
    expect(await db.payment.count()).toBe(0);
  });
});

describe("24 hours of payments", () => {
  it("counts what was authorized, refunded included, and nothing older or never sent", async () => {
    const { user } = await makePayer();
    const { user: other } = await makePayer();
    // Quoted more than 24 hours ago, confirmed less than 24 hours ago.
    await makePayment(user.id, "100.00", "SETTLED", 24 * HOUR - MINUTE / 2);
    await makePayment(user.id, "100.00", "REFUNDED");
    await makePayment(user.id, "100.00", "AUTHORIZED");
    await makePayment(user.id, "200.00", "SETTLED", 24 * HOUR + MINUTE / 2);
    for (const status of ["QUOTED", "FAILED", "CANCELLED"] as const) {
      await makePayment(user.id, "200.00", status);
    }
    await makePayment(other.id, "200.00", "SETTLED");
    const check = (php: string) =>
      assertWithinPilotLimits(db, { payerId: user.id, amountPhp: dec(php) });
    await expect(check("200.00")).resolves.toBeUndefined();
    await expect(check("200.01")).rejects.toMatchObject({
      status: 409,
      message: "During the pilot, you can pay up to ₱500.00 in 24 hours. You have ₱200.00 left.",
    });
  });

  it("holds when several quotes are confirmed at the same moment", async () => {
    const { user, wallet } = await makePayer();
    const ids = await Promise.all(
      Array.from({ length: 4 }, () => makePayment(user.id, "200.00", "QUOTED")),
    );
    const results = await Promise.allSettled(ids.map((id) => confirm(id, user.id)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    for (const r of results) {
      if (r.status === "rejected") expect(String(r.reason)).toMatch(/₱100\.00 left/);
    }
    expect(await db.payment.count({ where: { status: "AUTHORIZED" } })).toBe(2);
    // The refused ones hold nothing: two payments of 20 XLM and their fees.
    const held = await db.custodialWallet.findUniqueOrThrow({ where: { id: wallet.id } });
    expect(held.reservedXlm.toFixed(7)).toBe("40.0000200");
  });
});

it("refuses to confirm a quote made before the limit was lowered", async () => {
  const { user } = await makePayer();
  const id = await makePayment(user.id, "200.00", "QUOTED");
  vi.stubEnv("PILOT_MAX_PAYMENT_PHP", "150");
  await expect(confirm(id, user.id)).rejects.toThrow(/up to ₱150\.00/);
  expect((await db.payment.findUniqueOrThrow({ where: { id } })).status).toBe("QUOTED");
});
