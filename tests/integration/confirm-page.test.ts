import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { makeMerchant, makePayer, resetDb } from "../helpers/db";
import { seedMerchantUser } from "../helpers/merchant";
import { db } from "@/server/db";
import { unauthorized } from "@/lib/errors";
import type { PaymentStatus } from "@/generated/prisma/client";

const user = { id: "", username: "ana", role: "PAYER" as const, isActive: true };
const requireUser = vi.hoisted(() => vi.fn());
vi.mock("@/server/auth/sessions", () => ({ requireRole: async () => user, requireUser }));
// The pay button's own part of the page needs a browser; here it only has to be seen.
vi.mock("@/components/payer/ConfirmPayment", async () => {
  const { createElement } = await import("react");
  return { ConfirmPayment: () => createElement("button") };
});
vi.mock("@/components/payer/CheckoutPay", () => ({ CheckoutPay: () => null }));

import CheckoutPage from "@/app/(payer)/payer/checkout/[id]/page";
import ConfirmPaymentPage from "@/app/(payer)/payer/pay/[paymentId]/confirm/page";
import { getPayerPayments, getRecentPayments } from "@/server/payer/data";
import { GET as STREAM } from "@/app/api/payments/[id]/stream/route";

/** The confirm page's HTML for a payment in `status`. */
async function pageFor(status: PaymentStatus): Promise<string> {
  const payer = await makePayer({ cachedXlm: "100.0000000" });
  const { merchant } = await makeMerchant();
  user.id = payer.user.id;
  const { id } = await db.payment.create({
    data: {
      reference: `TXN-${status}`,
      payerId: user.id,
      merchantId: merchant.id,
      amountPhp: "100.00",
      quotedRate: "10.00000000",
      amountAsset: "10.0000000",
      quoteExpiresAt: new Date(Date.now() - 60_000),
      status,
    },
  });
  return renderToStaticMarkup(
    await ConfirmPaymentPage({ params: Promise.resolve({ paymentId: id }) }),
  );
}

describe("confirm page of a payment past its quote", () => {
  beforeEach(resetDb);

  it.each([
    ["SETTLED", "Already paid"],
    ["PAYOUT_SUBMITTED", "Payment in progress"],
    ["REFUNDED", "Payment refunded"],
    ["CANCELLED", "Payment cancelled"],
  ] as const)("%s: says so and has no button that pays again", async (status, heading) => {
    const html = await pageFor(status);
    expect(html).toContain(heading);
    expect(html).toContain("₱100.00");
    expect(html).not.toContain("<button");
    // Cancelled payments are left out of the history, so it is not linked for one.
    expect(html.includes("/payer/transactions")).toBe(status !== "CANCELLED");
  });
});

describe("where the shop is, for the payer", () => {
  beforeEach(resetDb);

  it.each([
    ["as its owner typed it", "Barangay San Isidro", "Barangay San Isidro"],
    ["as its QR code says, when its owner typed nothing", null, "Barangay San I"],
  ])("%s", async (_, location, shown) => {
    const payer = await makePayer({ cachedXlm: "100.0000000" });
    const { merchant } = await seedMerchantUser({ location, qrphMerchantCity: "Barangay San I" });
    user.id = payer.user.id;
    const { id } = await db.payment.create({
      data: {
        reference: "TXN-PLACE",
        payerId: user.id,
        merchantId: merchant.id,
        amountPhp: "20.00",
        quotedRate: "10.00000000",
        amountAsset: "2.0000000",
        quoteExpiresAt: new Date(Date.now() + 60_000),
        status: "QUOTED",
      },
    });

    const confirm = await ConfirmPaymentPage({ params: Promise.resolve({ paymentId: id }) });
    expect(renderToStaticMarkup(confirm)).toContain(`>${shown}<`);
    await db.payment.update({ where: { id }, data: { status: "SETTLED" } });
    const lists = [
      await getRecentPayments(user.id),
      (await getPayerPayments(user.id, { limit: 5 })).items,
    ];
    expect(lists.map((list) => list.map((p) => p.merchantCity))).toEqual([[shown], [shown]]);
  });
});

describe("the shop's logo, for the payer", () => {
  beforeEach(resetDb);

  it.each([
    ["is shown when the shop has one", "logo-1", true],
    ["leaves no gap when the shop has none", null, false],
  ])("%s", async (_, logoKey, shown) => {
    const payer = await makePayer({ cachedXlm: "100.0000000" });
    const { merchant } = await seedMerchantUser({ logoKey });
    user.id = payer.user.id;
    const { id } = await db.payment.create({
      data: {
        reference: "TXN-LOGO",
        payerId: user.id,
        merchantId: merchant.id,
        amountPhp: "20.00",
        quotedRate: "10.00000000",
        amountAsset: "2.0000000",
        quoteExpiresAt: new Date(Date.now() + 60_000),
        status: "QUOTED",
      },
    });
    const checkout = await db.checkout.create({
      data: {
        id: "chk_logo",
        mode: "LIVE",
        merchantId: merchant.id,
        orderRef: "ORDER-1",
        amountPhp: "20.00",
        qrPayload: "QR",
        expiresAt: new Date(Date.now() + 60_000),
      },
    });

    const pages = [
      await ConfirmPaymentPage({ params: Promise.resolve({ paymentId: id }) }),
      await CheckoutPage({ params: Promise.resolve({ id: checkout.id }) }),
    ];
    for (const page of pages) {
      const html = renderToStaticMarkup(page);
      expect(html).toContain(merchant.businessName);
      expect(html.includes("/api/merchant/logo/logo-1")).toBe(shown);
      expect(html.includes("<img")).toBe(shown);
    }
  });
});

it("the status stream answers a signed-out visitor with 401", async () => {
  requireUser.mockRejectedValueOnce(unauthorized());
  const res = await STREAM(new NextRequest("http://localhost:3000/api/payments/p1/stream"), {
    params: Promise.resolve({ id: "p1" }),
  });
  expect(res.status).toBe(401);
});
