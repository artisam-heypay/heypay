// src/app/api/payments/[id]/cancel/route.ts
import { route, json } from "@/lib/http";
import { requireRole } from "@/server/auth/sessions";
import { assertSameOrigin } from "@/server/auth/csrf";
import { db } from "@/server/db";
import { applyTransition } from "@/server/payments/state-machine";
import { notFound, forbidden, conflict } from "@/lib/errors";

// Cancellable only until the payer confirms. From then on the settle job may be
// sending the crypto at any moment, so calling it off could strand it.
const CANCELLABLE = new Set(["CREATED", "QUOTED"]);

export const POST = route(async (req, ctx) => {
  assertSameOrigin(req);
  const user = await requireRole("PAYER");
  const payment = await db.payment.findUnique({ where: { id: ctx.params.id! } });
  if (!payment) throw notFound("payment not found");
  if (payment.payerId !== user.id) throw forbidden("not your payment");
  if (!CANCELLABLE.has(payment.status))
    throw conflict(`cannot cancel payment in status ${payment.status}`);
  // Called off, not failed: kept out of the failures admins look into. Nothing is
  // held for a payment before it is confirmed, so there is nothing to release.
  const updated = await applyTransition(db, payment, "CANCELLED", { reason: "cancelled by payer" });
  return json({ status: updated.status });
});
