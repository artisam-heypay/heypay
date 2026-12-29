import type { Metadata } from "next";
import { Role } from "@/generated/prisma/client";
import { authNotice } from "@/lib/auth-notices";
import type { SendAsset } from "@/lib/send";
import { passwordProof } from "@/server/auth/password-proof";
import { requireRole } from "@/server/auth/sessions";
import { getWalletSummary } from "@/server/payer/data";
import { getPayerTransfers, sendable, sendableAssets, sendsAvailable } from "@/server/payer/send";
import { swapRates } from "@/server/payer/swap";
import { getOwnWallet, nonCustodialEnabled, ownWalletAccount } from "@/server/wallet/external";
import { ownWalletName } from "@/server/wallet/lantern-frame";
import { Card } from "@/components/ui";
import { OwnWalletNotice } from "@/components/payer/OwnWalletNotice";
import { SendPanel, type SendAssetSummary } from "@/components/payer/SendPanel";

export const metadata: Metadata = { title: "Send" };

type Props = { searchParams: Promise<{ error?: string | string[] }> };

export default async function PayerSendPage({ searchParams }: Props) {
  const [{ error }, user] = await Promise.all([searchParams, requireRole(Role.PAYER)]);
  const availableAssets = sendsAvailable() ? sendableAssets() : [];
  const wallet = availableAssets.length > 0 ? await getWalletSummary(user.id) : null;

  if (!wallet) {
    return (
      <div className="flex flex-col gap-stack-lg">
        <h1 className="font-display text-headline-lg-mobile lg:text-headline-lg">Send</h1>
        <Card>
          <p className="text-body-md">Sending is not available right now.</p>
        </Card>
      </div>
    );
  }

  const [rates, proof, recent, own, walletName, limits] = await Promise.all([
    swapRates(),
    passwordProof(user.id),
    getPayerTransfers(user.id, { limit: 10 }),
    nonCustodialEnabled() ? getOwnWallet(user.id) : Promise.resolve(null),
    ownWalletName(),
    sendable(user.id).catch(() => null),
  ]);

  const maxByAsset: Partial<Record<SendAsset, string>> = limits
    ? Object.fromEntries(limits.max.map((m) => [m.asset, m.amount.toFixed(7)]))
    : {};

  const assets: SendAssetSummary[] = availableAssets.map((asset) => {
    const balance = wallet.balances.find((b) => b.asset === asset);
    return {
      asset,
      available: balance?.available.toFixed(7) ?? "0.0000000",
      max: maxByAsset[asset] ?? null,
    };
  });

  const paysFromOwn = Boolean(own && ownWalletAccount(own));
  const ownWallet = own?.externalPublicKey
    ? { address: own.externalPublicKey, name: walletName }
    : null;

  return (
    <div className="flex flex-col gap-stack-lg">
      <h1 className="font-display text-headline-lg-mobile lg:text-headline-lg">Send</h1>
      {paysFromOwn && (
        <OwnWalletNotice>
          You pay with {walletName} now. This sends from your HeyPay wallet.
        </OwnWalletNotice>
      )}
      <SendPanel
        assets={assets}
        rates={rates}
        lockedXlm={limits ? limits.lockedXlm.toFixed(7) : null}
        proof={proof}
        username={user.username}
        googleNotice={authNotice(error)}
        ownWallet={ownWallet}
        recentSends={recent.items}
      />
    </div>
  );
}
