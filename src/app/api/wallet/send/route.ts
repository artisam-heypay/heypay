// src/app/api/wallet/send/route.ts
//
// Sends XLM or USDC from the payer's HeyPay wallet to an address they chose. A
// browser left signed in, or a copied session, must not be able to empty the
// wallet, so the payer shows it's them: with their password each time, or for an
// account with only Google, a Google sign-in from the last few minutes.
import { route, json, parseBody } from "@/lib/http";
import { dec } from "@/lib/money";
import { sendRequestSchema, type SendResponse } from "@/lib/send";
import { stellarTxUrl } from "@/lib/stellar-explorer";
import { requireRole } from "@/server/auth/sessions";
import { assertSameOrigin } from "@/server/auth/csrf";
import { assertOwnerForSend } from "@/server/auth/password-proof";
import { rateLimit } from "@/server/auth/rate-limit";
import { executeSend } from "@/server/payer/send";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireRole("PAYER");
  await rateLimit(`send:user:${user.id}`, { limit: 10, windowSec: 60 });
  const { password, amount, ...details } = await parseBody(req, sendRequestSchema);
  await assertOwnerForSend(user.id, password);

  const sent = await executeSend({ ...details, userId: user.id, amount: dec(amount) });
  const body: SendResponse = {
    txHash: sent.txHash,
    txUrl: stellarTxUrl(sent.txHash),
    asset: sent.asset,
    amount: sent.amount.toFixed(7),
    destination: sent.destination,
  };
  return json(body);
});
