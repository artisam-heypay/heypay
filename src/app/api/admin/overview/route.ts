import { route, json } from "@/lib/http";
import { requireAdmin } from "@/server/admin/gate";
import { getOverview } from "@/server/admin/overview";
import { displayXlm, displayPhp } from "@/lib/money";

export const GET = route(async () => {
  await requireAdmin();
  const o = await getOverview();
  return json({
    counts: o.counts,
    volume: {
      totalXlm: o.volume.totalXlm.toFixed(7),
      totalPhpSettled: o.volume.totalPhpSettled.toFixed(2),
      displayXlm: displayXlm(o.volume.totalXlm),
      displayPhp: displayPhp(o.volume.totalPhpSettled),
    },
    stuckPayouts: o.stuckPayouts.map((s) => ({
      id: s.id,
      reference: s.reference,
      merchantName: s.merchantName,
      amountPhp: s.amountPhp.toFixed(2),
      payoutRef: s.payoutRef,
      pendingSince: s.pendingSince.toISOString(),
      createdAt: s.createdAt.toISOString(),
    })),
    recentFailures: o.recentFailures.map((f) => ({
      id: f.id,
      reference: f.reference,
      merchantName: f.merchantName,
      amountPhp: f.amountPhp.toFixed(2),
      failureReason: f.failureReason,
      status: f.status,
      createdAt: f.createdAt.toISOString(),
    })),
  });
});
