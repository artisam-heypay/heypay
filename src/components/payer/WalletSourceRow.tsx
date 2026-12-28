import Link from "next/link";
import { Icon, MoneyAmount } from "@/components/ui";
import type { Decimal } from "@/lib/money";
import { useOwnWalletName } from "@/components/wallet/OwnWalletName";

export function WalletSourceRow({
  publicKey,
  availableAsset,
  approxPhp,
  requiredAsset,
  asset = "XLM",
  own = false,
}: {
  /** The payer's own wallet pays, not the HeyPay one: nothing here can top it up. */
  own?: boolean;
  publicKey: string;
  availableAsset: Decimal;
  approxPhp: Decimal;
  requiredAsset: Decimal;
  asset?: string;
}) {
  const insufficient = availableAsset.lessThan(requiredAsset);
  const walletName = useOwnWalletName();
  return (
    <div className="rounded-lg bg-surface-container-highest p-stack-md">
      <div className="flex flex-wrap items-center justify-between gap-x-stack-md gap-y-stack-sm">
        <div className="flex min-w-0 items-center gap-stack-sm">
          <Icon name="account_balance_wallet" className="text-primary" />
          <div className="min-w-0">
            <p className="text-body-md">{own ? `Your wallet (${walletName})` : "HeyPay Wallet"}</p>
            <p className="font-mono text-mono-data text-on-surface-variant" title={publicKey}>
              {publicKey.slice(0, 4)}…{publicKey.slice(-4)}
            </p>
          </div>
        </div>
        <MoneyAmount xlm={availableAsset} asset={asset} php={approxPhp} size="row" short />
      </div>
      {insufficient && own && (
        <p className="mt-stack-sm text-body-sm text-error">
          Not enough {asset} in your wallet for this payment and its network fees.
        </p>
      )}
      {insufficient && !own && (
        <p className="mt-stack-sm text-body-sm text-error">
          Not enough {asset} —{" "}
          <Link href="/payer/prefund" className="rounded font-bold underline">
            add more
          </Link>
          {asset === "XLM" ? "." : " or pay with XLM."}
        </p>
      )}
    </div>
  );
}
