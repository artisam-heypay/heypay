// src/server/merchant/checkouts.ts
//
// A checkout is one order a merchant asks to be paid for through the API. The
// payer opens its link or scans its QR code, and pays it as any other payment:
// the merchant and the amount come from the checkout, never from the payer.
import "server-only";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import QRCode from "qrcode";
import { Prisma, type ApiMode, type Checkout, type PaymentStatus } from "@/generated/prisma/client";
import { badRequest, conflict, notFound, serverError } from "@/lib/errors";
import { dec, displayPhp, type Decimal } from "@/lib/money";
import { shopPlace } from "@/lib/payee";
import { NEVER_PAID } from "@/lib/payment-status";
import { phpAmountSchema } from "@/lib/schemas/amount";
import { db } from "@/server/db";
import { pilotLimits } from "@/server/payments/pilot-limits";
import { assertWithinPayoutLimit } from "@/server/payments/payout-limit";
import type { TxClient } from "@/server/payments/state-machine";
import { encodeCheckoutQr } from "@/server/qrph/encode";
import { isMainnet } from "@/server/stellar/horizon";
import type { ApiCaller } from "./api-keys";
import { apiPaymentStatus, escrowProof, type EscrowProof } from "./api-payments";

export type CheckoutStatus = "OPEN" | "PROCESSING" | "PAID" | "REFUNDED" | "FAILED" | "EXPIRED";

export const createCheckoutSchema = z.object({
  amountPhp: phpAmountSchema,
  orderRef: z.string().trim().min(1).max(64),
  /** How long the payer has to start paying. */
  expiresInMinutes: z.number().int().min(5).max(1440).default(60),
});
const idempotencyKeySchema = z.string().trim().min(1).max(200);

const ATTEMPTS = {
  payments: {
    where: { status: { notIn: NEVER_PAID } },
    include: { events: { select: { toStatus: true } } },
    orderBy: { createdAt: "desc" },
  },
} satisfies Prisma.CheckoutInclude;
type CheckoutWithAttempts = Prisma.CheckoutGetPayload<{ include: typeof ATTEMPTS }>;

type Attempt = { status: PaymentStatus; events: { toStatus: PaymentStatus }[] };
const reached = (a: Attempt, status: PaymentStatus) => a.events.some((e) => e.toStatus === status);

/**
 * Where a checkout stands, and the payment that decides it. A payment that
 * failed before any crypto moved leaves the checkout open, so the payer can try
 * again until it expires. One that was refunded, or whose refund failed, closes it.
 */
export function checkoutState<P extends Attempt>(
  checkout: { expiresAt: Date; payments: P[] },
  now: Date = new Date(),
): { status: CheckoutStatus; payment: P | null } {
  const attempts = checkout.payments.filter((p) => !NEVER_PAID.includes(p.status));
  const find = (test: (p: P) => boolean) => attempts.find(test) ?? null;

  const paid = find((p) => p.status === "SETTLED");
  if (paid) return { status: "PAID", payment: paid };
  const underWay = find((p) => apiPaymentStatus(p.status) === "PROCESSING");
  if (underWay) return { status: "PROCESSING", payment: underWay };
  const refunded = find((p) => p.status === "REFUNDED");
  if (refunded) return { status: "REFUNDED", payment: refunded };
  const stuck = find((p) => p.status === "FAILED" && reached(p, "REFUND_PENDING"));
  if (stuck) return { status: "FAILED", payment: stuck };

  if (now < checkout.expiresAt) return { status: "OPEN", payment: null };
  const failed = find((p) => p.status === "FAILED" && reached(p, "AUTHORIZED"));
  return failed ? { status: "FAILED", payment: failed } : { status: "EXPIRED", payment: null };
}

export type ApiCheckout = {
  id: string;
  mode: ApiMode;
  status: CheckoutStatus;
  orderRef: string;
  amountPhp: string;
  payUrl: string;
  qrPayload: string;
  qrDataUrl: string;
  paymentId: string | null;
  escrow: EscrowProof | null;
  expiresAt: string;
  createdAt: string;
};

function payUrl(id: string): string {
  const base = process.env.APP_URL?.trim();
  if (!base) throw serverError("APP_URL is not set.");
  return new URL(`/payer/checkout/${id}`, base).toString();
}

type Standing = { checkout: CheckoutWithAttempts } & ReturnType<
  typeof checkoutState<CheckoutWithAttempts["payments"][number]>
>;

/**
 * A checkout and where it stands, as a shop may act on it. A shop closes the order
 * or makes a new checkout when it reads that the time to pay is over. A payment
 * confirmed in the last moment is not visible until its transaction ends, so that
 * answer waits for the lock that claimCheckout holds, and reads again.
 */
async function readStanding(where: Prisma.CheckoutWhereInput): Promise<Standing | null> {
  const read = async (client: TxClient): Promise<Standing | null> => {
    const now = new Date();
    const checkout = await client.checkout.findFirst({ where, include: ATTEMPTS });
    return checkout && { checkout, ...checkoutState(checkout, now) };
  };
  const first = await read(db);
  if (!first || (first.status !== "EXPIRED" && first.status !== "FAILED")) return first;
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "Checkout" WHERE id = ${first.checkout.id} FOR SHARE`;
    return read(tx);
  });
}

async function serialize({ checkout: c, status, payment }: Standing): Promise<ApiCheckout> {
  return {
    id: c.id,
    mode: c.mode,
    status,
    orderRef: c.orderRef,
    amountPhp: c.amountPhp.toFixed(2),
    payUrl: payUrl(c.id),
    qrPayload: c.qrPayload,
    qrDataUrl: await QRCode.toDataURL(c.qrPayload, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 512,
    }),
    paymentId: payment?.id ?? null,
    escrow: payment ? escrowProof(payment) : null,
    expiresAt: c.expiresAt.toISOString(),
    createdAt: c.createdAt.toISOString(),
  };
}

/** The checkout an idempotency key already made; refused when it was for another order. */
async function replay(
  caller: ApiCaller,
  idempotencyKey: string,
  input: { orderRef: string; amountPhp: Decimal },
): Promise<ApiCheckout | null> {
  const made = await readStanding({
    merchantId: caller.merchant.id,
    mode: caller.mode,
    idempotencyKey,
  });
  if (!made) return null;
  const { orderRef, amountPhp } = made.checkout;
  if (orderRef !== input.orderRef || !input.amountPhp.equals(amountPhp.toString())) {
    throw conflict("This Idempotency-Key was already used for a different checkout.");
  }
  return serialize(made);
}

export async function createCheckout(
  caller: ApiCaller,
  input: z.infer<typeof createCheckoutSchema>,
  idempotencyHeader: string | null,
): Promise<{ checkout: ApiCheckout; created: boolean }> {
  const { merchant, mode } = caller;
  let idempotencyKey: string | null = null;
  if (idempotencyHeader !== null) {
    const parsed = idempotencyKeySchema.safeParse(idempotencyHeader);
    if (!parsed.success) throw badRequest("Idempotency-Key must be 1 to 200 characters.");
    idempotencyKey = parsed.data;
    const made = await replay(caller, idempotencyKey, input);
    if (made) return { checkout: made, created: false };
  }

  // A test checkout can be made while the merchant is still waiting for approval.
  const mayCreate =
    merchant.status === "ACTIVE" || (mode === "TEST" && merchant.status !== "SUSPENDED");
  if (!mayCreate) throw conflict("This merchant cannot take payments right now.");
  const { perPayment } = pilotLimits();
  if (perPayment && input.amountPhp.greaterThan(perPayment)) {
    throw badRequest(`During the pilot, one payment can be up to ${displayPhp(perPayment)}.`, {
      reason: "pilot_payment_limit",
      maxPhp: perPayment.toFixed(2),
    });
  }
  assertWithinPayoutLimit(input.amountPhp);

  const id = `chk_${randomBytes(10).toString("hex")}`;
  let qrPayload: string;
  try {
    qrPayload = encodeCheckoutQr(merchant.qrphRaw, { id, amountPhp: input.amountPhp });
  } catch {
    throw conflict("Link your QR Ph code in HeyPay settings before creating a checkout.");
  }

  try {
    const saved = await db.checkout.create({
      data: {
        id,
        merchantId: merchant.id,
        mode,
        orderRef: input.orderRef,
        amountPhp: input.amountPhp.toFixed(2),
        qrPayload,
        idempotencyKey,
        expiresAt: new Date(Date.now() + input.expiresInMinutes * 60_000),
      },
      include: ATTEMPTS,
    });
    return {
      checkout: await serialize({ checkout: saved, status: "OPEN", payment: null }),
      created: true,
    };
  } catch (err) {
    // The same request sent twice at once: the first one made it.
    if (
      idempotencyKey &&
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      const made = await replay(caller, idempotencyKey, input);
      if (made) return { checkout: made, created: false };
    }
    throw err;
  }
}

/** Another merchant's checkout, or one of the other mode, reads as missing. */
export async function getApiCheckout(caller: ApiCaller, id: string): Promise<ApiCheckout> {
  const found = await readStanding({ id, merchantId: caller.merchant.id, mode: caller.mode });
  if (!found) throw notFound("Checkout not found.");
  return serialize(found);
}

/** Whether a checkout is a test one, and where it stands now. */
export async function checkoutStanding(
  id: string,
): Promise<{ mode: ApiMode; status: CheckoutStatus }> {
  const found = await readStanding({ id });
  if (!found) throw notFound("Checkout not found.");
  return { mode: found.checkout.mode, status: found.status };
}

/** Why a checkout cannot be paid, as the payer reads it; null when it can. */
export function checkoutRefusal(checkout: {
  mode: ApiMode;
  expiresAt: Date;
  payments: Attempt[];
}): string | null {
  if (checkout.mode === "TEST" && isMainnet()) {
    return "This is a test order from the store. It can't be paid with real money.";
  }
  switch (checkoutState(checkout).status) {
    case "OPEN":
      return null;
    case "PAID":
      return "This order is already paid.";
    case "PROCESSING":
      return "This order is already being paid.";
    case "REFUNDED":
      return "The payment for this order was refunded. Ask the store for a new payment link.";
    case "FAILED":
      return "The payment for this order failed. Ask the store for a new payment link.";
    case "EXPIRED":
      return "This payment link has expired. Ask the store for a new one.";
  }
}

/** The checkout as its payer sees it, or null when there is none. */
export async function checkoutForPayer(id: string) {
  const c = await db.checkout.findUnique({
    where: { id },
    include: {
      ...ATTEMPTS,
      merchant: {
        select: { businessName: true, location: true, qrphMerchantCity: true, logoKey: true },
      },
    },
  });
  if (!c) return null;
  return {
    id: c.id,
    merchantName: c.merchant.businessName,
    merchantCity: shopPlace(c.merchant),
    merchantLogoKey: c.merchant.logoKey,
    orderRef: c.orderRef,
    amountPhp: dec(c.amountPhp.toString()),
    refusal: checkoutRefusal(c),
  };
}

/** What a quote for this checkout pays, refused when it can no longer be paid. */
export async function payableCheckout(
  id: string,
): Promise<Pick<Checkout, "id" | "merchantId"> & { amountPhp: Decimal }> {
  const c = await db.checkout.findUnique({ where: { id }, include: ATTEMPTS });
  if (!c) throw notFound("Checkout not found.");
  const refusal = checkoutRefusal(c);
  if (refusal) throw conflict(refusal);
  return { id: c.id, merchantId: c.merchantId, amountPhp: dec(c.amountPhp.toString()) };
}

/**
 * For the transaction that authorizes a payment: refuses it when its checkout
 * can no longer be paid. It locks the checkout first, so of two payers who
 * confirm the same order at once, only one is charged.
 */
export async function claimCheckout(
  client: TxClient,
  payment: { checkoutId: string | null },
): Promise<void> {
  if (!payment.checkoutId) return;
  await client.$queryRaw`SELECT 1 FROM "Checkout" WHERE id = ${payment.checkoutId} FOR UPDATE`;
  await assertCheckoutPayable(client, payment);
}

/** The same check without the lock, before the payer is asked to sign. */
export async function assertCheckoutPayable(
  client: TxClient,
  payment: { checkoutId: string | null },
): Promise<void> {
  if (!payment.checkoutId) return;
  const c = await client.checkout.findUniqueOrThrow({
    where: { id: payment.checkoutId },
    include: ATTEMPTS,
  });
  const refusal = checkoutRefusal(c);
  if (refusal) throw conflict(refusal);
}
