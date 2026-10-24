import "server-only";
import { db } from "@/server/db";
import { personProperties, type AnalyticsPerson } from "@/lib/analytics-person";
import { analyticsEnabled, captureRawEvent, type AnalyticsActor } from "./analytics";

/**
 * What PostHog shows on the person page so a profile can be matched to an
 * account: the email, the HeyPay (custodial) wallet address and when the
 * account was made. A payer who connected their own wallet also gets that
 * address. Merchants and admins have no wallet, so only the email is sent.
 *
 * Every signed-in page waits for this, so it never throws: a failed lookup only
 * leaves the details out.
 */
export async function analyticsPerson(userId: string): Promise<AnalyticsPerson> {
  if (!analyticsEnabled()) return {};
  try {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: {
        email: true,
        walletMode: true,
        externalPublicKey: true,
        createdAt: true,
        wallet: { select: { stellarPublicKey: true } },
      },
    });
    if (!user) return {};
    const hasWallet = Boolean(user.wallet || user.externalPublicKey);
    return {
      email: user.email ?? undefined,
      walletAddress: user.wallet?.stellarPublicKey,
      walletMode: hasWallet ? user.walletMode : undefined,
      externalWalletAddress: user.externalPublicKey ?? undefined,
      signedUpAt: user.createdAt.toISOString(),
    };
  } catch (err) {
    console.error("[analytics] failed to load person", { error: (err as Error).message });
    return {};
  }
}

/**
 * Sends the person properties from the server at sign-up, at login and when a
 * payer connects their own wallet, so PostHog has them even when posthog-js
 * never runs in the browser (script blocked, tab closed before the dashboard
 * loaded). Fire-and-forget, like captureEvent.
 */
export function syncAnalyticsPerson(user: AnalyticsActor & { username: string }): void {
  if (!analyticsEnabled()) return;
  void analyticsPerson(user.id).then((person) => {
    const { set, setOnce } = personProperties({
      ...person,
      role: user.role,
      username: user.username,
    });
    captureRawEvent("$set", user.id, { $set: set, $set_once: setOnce });
  });
}
