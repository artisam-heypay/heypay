import { Icon } from "@/components/ui";

/** The network's name, short enough to sit beside a page title on a phone. */
export function NetworkStatus({ mainnet }: { mainnet: boolean }) {
  const network = mainnet ? "Stellar Mainnet pilot" : "Stellar Testnet";
  const short = network.replace(/^Stellar\s+/, "");
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-body-sm font-medium text-on-surface-variant">
      <Icon name="check_circle" filled className="text-lg text-primary-ink" />
      <span className="sm:hidden">{short}</span>
      <span className="hidden sm:inline">{network}</span>
      <span className="sr-only">, connected</span>
    </span>
  );
}
