// src/server/payments/pilot-limits.ts
//
// How much one payment, and one payer in 24 hours, may move during the mainnet
// pilot, and that the payer is still invited to it. Checked when a payment is
// quoted, so the payer hears it early, and again when it is authorized, which is
// the check that holds.
import "server-only";
import { PaymentStatus, type Prisma } from "@/generated/prisma/client";
import { badRequest, conflict } from "@/lib/errors";
import { dec, Decimal, displayPhp } from "@/lib/money";
import { assertPilotAdmits } from "@/server/auth/pilot";
import { isMainnet } from "@/server/stellar/horizon";
import type { TxClient } from "./state-machine";

const WINDOW_MS = 24 * 60 * 60 * 1000;

// What mainnet falls back on, so a missing variable never means no limit there.
const MAINNET_DEFAULTS = { PILOT_MAX_PAYMENT_PHP: "250", PILOT_MAX_USER_DAILY_PHP: "500" } as const;

/** Authorized payments that ended without moving anything. */
const NOT_SPENT: PaymentStatus[] = [PaymentStatus.FAILED, PaymentStatus.CANCELLED];

function limitFrom(name: keyof typeof MAINNET_DEFAULTS): Decimal | null {
  const raw = (process.env[name] ?? "").trim().replace(/^["']+|["']+$/g, "");
  if (!raw) return isMainnet() ? dec(MAINNET_DEFAULTS[name]) : null;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(raw) || dec(raw).isZero()) {
    throw new Error(`${name} must be a positive peso amount, such as 250 or 250.00`);
  }
  return dec(raw);
}

/** The limits in force; null where there is none. Throws when a value is not a peso amount. */
export function pilotLimits(): { perPayment: Decimal | null; perDay: Decimal | null } {
  return {
    perPayment: limitFrom("PILOT_MAX_PAYMENT_PHP"),
    perDay: limitFrom("PILOT_MAX_USER_DAILY_PHP"),
  };
}

/** The limits as the payer reads them before paying, or null when there are none. */
export function pilotLimitsNote(): string | null {
  const { perPayment, perDay } = pilotLimits();
  const parts = [
    perPayment && `${displayPhp(perPayment)} per payment`,
    perDay && `${displayPhp(perDay)} in 24 hours`,
  ].filter(Boolean);
  return parts.length > 0 ? `Pilot limit: up to ${parts.join(" and ")}.` : null;
}

/**
 * Refuses a payment that is over the pilot limits, or whose payer is not invited
 * (any more). A payment counts for 24 hours
 * from when it was authorized, even if it was refunded since; a quote does not.
 */
export async function assertWithinPilotLimits(
  client: TxClient,
  payment: { payerId: string; amountPhp: Decimal },
): Promise<void> {
  // Someone off the list may still be signed in to finish an earlier payment.
  const payer = await client.user.findUniqueOrThrow({
    where: { id: payment.payerId },
    select: { email: true, role: true },
  });
  await assertPilotAdmits(payer, client);
  const { perPayment, perDay } = pilotLimits();
  if (perPayment && payment.amountPhp.greaterThan(perPayment)) {
    throw badRequest(`During the pilot, one payment can be up to ${displayPhp(perPayment)}.`, {
      reason: "pilot_payment_limit",
      maxPhp: perPayment.toFixed(2),
    });
  }
  if (!perDay) return;

  const where: Prisma.PaymentWhereInput = {
    payerId: payment.payerId,
    status: { notIn: NOT_SPENT },
    events: {
      some: {
        toStatus: PaymentStatus.AUTHORIZED,
        createdAt: { gte: new Date(Date.now() - WINDOW_MS) },
      },
    },
  };
  const { _sum } = await client.payment.aggregate({ where, _sum: { amountPhp: true } });
  const left = Decimal.max(perDay.minus(dec(_sum.amountPhp?.toString() ?? "0")), 0);
  if (payment.amountPhp.greaterThan(left)) {
    throw conflict(
      `During the pilot, you can pay up to ${displayPhp(perDay)} in 24 hours. ` +
        `You have ${displayPhp(left)} left.`,
      { reason: "pilot_daily_limit", maxPhp: perDay.toFixed(2), leftPhp: left.toFixed(2) },
    );
  }
}

/**
 * The same check for the transaction that authorizes a payment. It first locks
 * the payer's row, so two payments authorized at the same moment are counted one
 * after the other and cannot both fit in the same remaining amount.
 */
export async function claimWithinPilotLimits(
  tx: TxClient,
  payment: { payerId: string; amountPhp: Decimal },
): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "User" WHERE id = ${payment.payerId} FOR NO KEY UPDATE`;
  await assertWithinPilotLimits(tx, payment);
}
