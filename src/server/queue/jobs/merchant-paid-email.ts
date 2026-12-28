// src/server/queue/jobs/merchant-paid-email.ts
//
// Tells a shop by email that a customer paid it, once per settled payment. It has a
// queue of its own, so an email that fails is tried again without touching the payout.
//
// Not sent for a payout made by Xendit, which emails its own receipt to the same address.
import "server-only";
import { createHash } from "node:crypto";
import { PaymentStatus } from "@/generated/prisma/client";
import { formatDayTimeYear } from "@/lib/dates";
import { dec, displayPhp } from "@/lib/money";
import { db } from "@/server/db";
import { sendEmail, type Email } from "@/server/email/send";
import type { MerchantPaidEmailJobData } from "@/server/queue/queues";
import { isXenditPayout } from "@/server/rails/xendit";

/** The same UUID for every try of one payment's email, as Brevo asks. */
function idempotencyKey(paymentId: string): string {
  const h = createHash("sha256").update(`merchant-paid:${paymentId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function merchantPaidEmail(
  to: string,
  paid: { amount: string; settledAt: Date; reference: string; payoutRef: string },
): Email {
  const link = `${(process.env.APP_URL ?? "").trim().replace(/\/+$/, "")}/merchant/transactions`;
  const intro = `A customer paid you ${paid.amount} with HeyPay. The money was sent to your payout account.`;
  const why =
    "You get this email each time a customer pays your shop. You can change the address in HeyPay under Settings.";
  const rows = [
    ["Amount", paid.amount],
    ["Date and time", `${formatDayTimeYear(paid.settledAt)} (Philippine time)`],
    ["Payment reference", paid.reference],
    ["Payout reference", paid.payoutRef],
  ];
  return {
    to,
    subject: `A customer paid you ${paid.amount}`,
    text: [
      intro,
      rows.map(([label, value]) => `${label}: ${value}`).join("\n"),
      `See your payments: ${link}`,
      why,
    ].join("\n\n"),
    html: [
      `<div style="font-family:Inter,Arial,sans-serif;color:#1d1b1a;max-width:480px">`,
      `<p>${intro}</p>`,
      `<table style="border-collapse:collapse;font-size:14px;margin:16px 0">`,
      ...rows.map(
        ([label, value]) =>
          `<tr><td style="color:#4e4643;padding:4px 16px 4px 0;vertical-align:top">${label}</td><td style="font-weight:700;padding:4px 0;word-break:break-word">${value}</td></tr>`,
      ),
      `</table>`,
      `<p><a href="${link}" style="color:#006874;font-weight:700">See your payments</a></p>`,
      `<p style="color:#4e4643;font-size:14px">${why}</p>`,
      `</div>`,
    ].join(""),
  };
}

/** Safe to run again, and twice at once. Throws when the send fails, so the queue retries it. */
export async function processMerchantPaidEmailJob(job: {
  data: MerchantPaidEmailJobData;
}): Promise<void> {
  const payment = await db.payment.findUnique({
    where: { id: job.data.paymentId },
    include: { merchant: { select: { payoutEmail: true } } },
  });
  const to = payment?.merchant?.payoutEmail;
  if (!payment || !to || payment.status !== PaymentStatus.SETTLED) return;
  const { id, reference, settledAt, payoutRef } = payment;
  if (!settledAt || !payoutRef || isXenditPayout(payoutRef)) return;

  // Only one run can take this mark, so only one sends.
  const claimed = await db.payment.updateMany({
    where: { id, merchantEmailedAt: null },
    data: { merchantEmailedAt: new Date() },
  });
  if (claimed.count === 0) return;
  try {
    const amount = displayPhp(dec((payment.netSettledPhp ?? payment.amountPhp).toString()));
    await sendEmail({
      ...merchantPaidEmail(to, { amount, settledAt, reference, payoutRef }),
      idempotencyKey: idempotencyKey(id),
    });
  } catch (err) {
    await db.payment.update({ where: { id }, data: { merchantEmailedAt: null } });
    throw err;
  }
}
