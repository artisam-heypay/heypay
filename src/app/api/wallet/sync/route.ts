// src/app/api/wallet/sync/route.ts
import { route, json } from "@/lib/http";
import { requireRole } from "@/server/auth/sessions";
import { assertSameOrigin } from "@/server/auth/csrf";
import { db } from "@/server/db";
import { syncWalletDeposits } from "@/server/queue/jobs/deposit-poller";
import { notFound } from "@/lib/errors";
import { captureUserEvent } from "@/server/observability/analytics";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireRole("PAYER");
  const wallet = await db.custodialWallet.findUnique({ where: { userId: user.id } });
  if (!wallet) throw notFound("wallet not found");
  const { balanceXlm, balances, newDeposits } = await syncWalletDeposits(wallet.id);
  captureUserEvent("wallet_refreshed", user, { new_deposits: newDeposits });
  return json({
    balanceXlm: balanceXlm.toFixed(7),
    balances: Object.fromEntries(Object.entries(balances).map(([a, v]) => [a, v.toFixed(7)])),
  });
});
