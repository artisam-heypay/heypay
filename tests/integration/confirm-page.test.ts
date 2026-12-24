import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { makeMerchant, makePayer, resetDb } from "../helpers/db";
import { db } from "@/server/db";
import { unauthorized } from "@/lib/errors";
import type { PaymentStatus } from "@/generated/prisma/client";

const user = { id: "", username: "ana", role: "PAYER" as const, isActive: true };
const requireUser = vi.hoisted(() => vi.fn());
vi.mock("@/server/auth/sessions", () => ({ requireRole: async () => user, requireUser }));

import ConfirmPaymentPage from "@/app/(payer)/payer/pay/[paymentId]/confirm/page";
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

it("the status stream answers a signed-out visitor with 401", async () => {
  requireUser.mockRejectedValueOnce(unauthorized());
  const res = await STREAM(new NextRequest("http://localhost:3000/api/payments/p1/stream"), {
    params: Promise.resolve({ id: "p1" }),
  });
  expect(res.status).toBe(401);
});
