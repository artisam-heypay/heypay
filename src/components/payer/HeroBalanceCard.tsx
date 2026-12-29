import Link from "next/link";
import { Icon } from "@/components/ui";
import { HoldingsLive, type HoldingsSnapshot } from "./HoldingsLive";

const action =
  "inline-flex min-h-11 items-center justify-center gap-stack-sm rounded-full px-stack-lg py-3 " +
  "font-display text-body-md font-bold transition-colors";

/** The payer's balance, what the last day did to it, and one row per coin. */
export function HeroBalanceCard({
  holdings,
  live = true,
  canSend = true,
}: {
  holdings: HoldingsSnapshot;
  live?: boolean;
  canSend?: boolean;
}) {
  // Swaps are between XLM and USDC, so they are offered once USDC is in the wallet's list.
  const canSwap = holdings.tokens.some((t) => t.asset === "USDC");
  return (
    <section aria-label="Your balance" className="tonal-card overflow-hidden rounded-xl">
      <HoldingsLive
        initial={holdings}
        live={live}
        actions={
          // Paying is the Scan card and the scan button, not an action here.
          <div className="flex flex-wrap gap-stack-sm">
            <Link
              href="/payer/prefund"
              className={`${action} bg-ink text-on-ink hover:bg-ink-raised`}
            >
              <Icon name="add_circle" className="text-xl" />
              Prefund
            </Link>
            {canSend && (
              <Link href="/payer/send" className={`${action} bg-white text-ink hover:bg-tint`}>
                <Icon name="send" className="text-xl" />
                Send
              </Link>
            )}
            {canSwap && (
              <Link href="/payer/swap" className={`${action} bg-white text-ink hover:bg-tint`}>
                <Icon name="swap_horiz" className="text-xl" />
                Swap
              </Link>
            )}
          </div>
        }
      />
    </section>
  );
}
