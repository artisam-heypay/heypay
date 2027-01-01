/** Account details PostHog keeps on a signed-in user's person profile. */
export type AnalyticsPerson = {
  email?: string;
  walletAddress?: string;
  walletMode?: string;
  externalWalletAddress?: string;
  signedUpAt?: string;
};

function compact(props: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(props).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

/**
 * PostHog person properties for a signed-in user, under the names the "HeyPay
 * users" dashboard reads. The browser and the server both send them. Absent
 * values are left out rather than sent as null, so a property is never wiped
 * by a caller that did not load it.
 */
export function personProperties(user: { role: string; username: string } & AnalyticsPerson): {
  set: Record<string, string>;
  setOnce: Record<string, string>;
} {
  return {
    set: compact({
      role: user.role,
      username: user.username,
      email: user.email,
      wallet_address: user.walletAddress,
      wallet_mode: user.walletMode,
      external_wallet_address: user.externalWalletAddress,
    }),
    setOnce: compact({ signed_up_at: user.signedUpAt }),
  };
}
