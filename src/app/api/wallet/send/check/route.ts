// src/app/api/wallet/send/check/route.ts
//
// Checks a send before the payer confirms it, and says what it would do: the
// fee, and whether it opens a new account. Nothing is held or moved.
import { route, json, parseBody } from "@/lib/http";
import { dec } from "@/lib/money";
import { sendDetailsSchema, type SendCheckResponse } from "@/lib/send";
import { requireRole } from "@/server/auth/sessions";
import { assertSameOrigin } from "@/server/auth/csrf";
import { rateLimit } from "@/server/auth/rate-limit";
import { planSend } from "@/server/payer/send";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireRole("PAYER");
  await rateLimit(`send-check:user:${user.id}`, { limit: 30, windowSec: 60 });
  const details = await parseBody(req, sendDetailsSchema);

  const plan = await planSend({ ...details, userId: user.id, amount: dec(details.amount) });
  const body: SendCheckResponse = {
    asset: plan.asset,
    amount: plan.amount.toFixed(7),
    destination: plan.destination,
    memo: plan.memo,
    feeXlm: plan.feeXlm.toFixed(7),
    opensAccount: plan.opensAccount,
  };
  return json(body);
});
