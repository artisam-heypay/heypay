"use client";
import { useEffect, useId, useState } from "react";
import { dec, displayPhp } from "@/lib/money";
import { formatDayTime } from "@/lib/dates";
import { Button, Dialog, Icon, Notice, StatusBadge } from "@/components/ui";
import { EscrowRefundPanel, type EscrowRefund } from "./EscrowRefundPanel";

/** The refund link's label says who returned the crypto, and how. */
const REFUND_LABELS = {
  timeout: "Timeout refund on Stellar",
  escrow: "Escrow refund on Stellar",
  treasury: "Refund on Stellar",
} as const;

/** About one Stellar ledger: the slack before asking again after the deadline. */
const SECONDS_PER_LEDGER = 5;
/** How often an open drawer asks whether a payment still in progress has moved. */
const POLL_MS = 3000;
/** Recheck self-refund eligibility while refunding if the first check had none. */
const REFUND_RECHECK_MS = 15_000;
/** A payment never leaves these. */
const FINAL = new Set(["SETTLED", "FAILED", "REFUNDED", "CANCELLED"]);

type PaymentDetail = {
  payment: {
    reference: string;
    status: string;
    amountPhp: string;
    quotedRate: string;
    asset: string;
    amountAsset: string;
    networkFeeXlm: string;
    escrowFeeXlm?: string | null;
    merchantName: string;
    stellarTxHash: string | null;
    stellarTxUrl: string | null;
    refundTxHash: string | null;
    refundTxUrl: string | null;
    refundKind?: "timeout" | "escrow" | "treasury" | null;
    escrowed?: boolean;
    escrowReleaseTxHash?: string | null;
    escrowReleaseTxUrl?: string | null;
    escrowRefund?: EscrowRefund | null;
    payoutRef?: string | null;
    createdAt: string;
  };
  events: { fromStatus: string | null; toStatus: string; createdAt: string }[];
};

function outcomeNote(status: string, amountPhpDisplay: string): string | null {
  if (status === "REFUNDED") return `Your ${amountPhpDisplay} is back in your wallet.`;
  if (status === "REFUND_PENDING")
    return `Your ${amountPhpDisplay} is being returned to your wallet.`;
  if (status === "FAILED") return `Your ${amountPhpDisplay} is still in your wallet.`;
  return null;
}

export function TransactionDrawer({
  paymentId,
  onClose,
}: {
  paymentId: string;
  onClose: () => void;
}) {
  const headingId = useId();
  const [data, setData] = useState<PaymentDetail | null>(null);
  const [loadError, setLoadError] = useState(false);
  // Bumped to load the payment again after an escrow refund or retry.
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoadError(false);
    fetch(`/api/payments/${paymentId}?escrow=1`, { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<PaymentDetail>;
      })
      .then((d) => {
        setData(d);
        setLoadError(false);
      })
      .catch((err) => {
        if ((err as { name?: string })?.name === "AbortError") return;
        setLoadError(true);
      });
    return () => controller.abort();
  }, [paymentId, version]);

  // A payment still in progress moves on while the drawer is open. Ask for its
  // status alone (reading the escrow asks the Soroban RPC), and load the whole
  // payment again once it has changed.
  const status = data?.payment.status;
  useEffect(() => {
    if (!status || FINAL.has(status)) return;
    const controller = new AbortController();
    const id = setInterval(() => {
      fetch(`/api/payments/${paymentId}`, { signal: controller.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { payment: { status: string } } | null) => {
          if (d && d.payment.status !== status) setVersion((v) => v + 1);
        })
        .catch(() => {});
    }, POLL_MS);
    return () => {
      controller.abort();
      clearInterval(id);
    };
  }, [paymentId, status]);

  // Look again once the escrow deadline should have passed, so the refund
  // button appears without reopening the drawer. Also recheck periodically if
  // a REFUND_PENDING payment has no escrowRefund info yet.
  const escrowRefund = data?.payment.escrowRefund;
  useEffect(() => {
    if (escrowRefund && !escrowRefund.available) {
      const id = setTimeout(
        () => setVersion((v) => v + 1),
        (escrowRefund.secondsUntilAvailable + SECONDS_PER_LEDGER) * 1000,
      );
      return () => clearTimeout(id);
    }
    if (!escrowRefund && status === "REFUND_PENDING" && data?.payment.escrowed) {
      const id = setTimeout(() => setVersion((v) => v + 1), REFUND_RECHECK_MS);
      return () => clearTimeout(id);
    }
  }, [escrowRefund, status, data?.payment.escrowed]);

  const phpDisplay = data ? displayPhp(dec(data.payment.amountPhp)) : "";
  const note = data ? outcomeNote(data.payment.status, phpDisplay) : null;

  return (
    <Dialog
      labelledBy={headingId}
      onClose={onClose}
      className="fixed inset-y-0 left-auto right-0 z-50 m-0 h-dvh max-h-none w-full max-w-md border-0 bg-surface-container-lowest p-0 text-on-surface shadow-xl backdrop:bg-black/30 backdrop:backdrop-blur-sm"
    >
      <div className="h-full overflow-y-auto p-stack-lg">
        <div className="flex items-center justify-between">
          <h2 id={headingId} className="font-display text-headline-md">
            Payment detail
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-surface-container-high"
          >
            <Icon name="close" />
          </button>
        </div>

        {!data && loadError ? (
          <div className="mt-stack-lg flex flex-col items-start gap-stack-md">
            <Notice tone="error">Couldn&apos;t load this payment.</Notice>
            <Button
              type="button"
              size="md"
              variant="outline-pill"
              onClick={() => setVersion((v) => v + 1)}
            >
              Try again
            </Button>
          </div>
        ) : !data ? (
          <p className="mt-stack-lg text-body-md text-on-surface-variant">Loading…</p>
        ) : (
          <div className="mt-stack-lg flex flex-col gap-stack-lg">
            <div>
              <p className="font-mono text-mono-data text-on-surface-variant">
                {data.payment.reference}
              </p>
              <p className="font-display text-headline-md">{data.payment.merchantName}</p>
              <p className="text-body-sm text-on-surface-variant">
                {formatDayTime(data.payment.createdAt)}
              </p>
              <div className="mt-stack-sm">
                <StatusBadge status={data.payment.status as never} />
              </div>
              {note && <p className="mt-stack-sm text-body-md font-bold text-on-surface">{note}</p>}
            </div>

            <dl className="divide-y divide-outline-variant">
              <Row label="Amount (PHP)" value={phpDisplay} />
              <Row
                label="Rate"
                value={`1 ${data.payment.asset} = ₱${dec(data.payment.quotedRate).toFixed(2)}`}
              />
              <Row
                // Nothing has left the wallet until the payment is on Stellar, and a
                // refunded payment's crypto is back in it.
                label={`${data.payment.asset} ${
                  data.payment.status === "REFUNDED"
                    ? "refunded"
                    : data.payment.stellarTxHash
                      ? "debited"
                      : "amount"
                }`}
                value={`${data.payment.amountAsset} ${data.payment.asset}`}
              />
              <Row label="Network fee" value={`${data.payment.networkFeeXlm} XLM`} />
              {data.payment.escrowFeeXlm && (
                <Row
                  // The network keeps it, whatever happens to the payment.
                  label={
                    data.payment.status === "REFUNDED" ? "Escrow fee (not refunded)" : "Escrow fee"
                  }
                  value={`${data.payment.escrowFeeXlm} XLM`}
                />
              )}
              {data.payment.stellarTxHash && data.payment.stellarTxUrl && (
                <TxLinkRow
                  label={data.payment.escrowed ? "Escrow deposit on Stellar" : "Payment on Stellar"}
                  hash={data.payment.stellarTxHash}
                  href={data.payment.stellarTxUrl}
                />
              )}
              {data.payment.payoutRef && (
                <Row label="Payout reference" value={data.payment.payoutRef} mono />
              )}
              {data.payment.escrowReleaseTxHash && data.payment.escrowReleaseTxUrl && (
                <TxLinkRow
                  label="Escrow release on Stellar"
                  hash={data.payment.escrowReleaseTxHash}
                  href={data.payment.escrowReleaseTxUrl}
                />
              )}
              {data.payment.refundTxHash && data.payment.refundTxUrl && (
                <TxLinkRow
                  label={REFUND_LABELS[data.payment.refundKind ?? "treasury"]}
                  hash={data.payment.refundTxHash}
                  href={data.payment.refundTxUrl}
                />
              )}
            </dl>

            {data.payment.escrowRefund && (
              <EscrowRefundPanel
                paymentId={paymentId}
                asset={data.payment.asset}
                state={data.payment.escrowRefund}
                onRefunded={() => setVersion((v) => v + 1)}
              />
            )}

            <div>
              <h3 className="font-display text-body-lg">Timeline</h3>
              <ol className="mt-stack-sm flex flex-col gap-stack-sm">
                {data.events.map((e, i) => (
                  <li key={i} className="flex items-center justify-between gap-stack-sm">
                    <StatusBadge
                      status={e.toStatus as never}
                      label={e.toStatus}
                      past={i < data.events.length - 1 || FINAL.has(data.payment.status)}
                    />
                    <span className="whitespace-nowrap text-right text-body-sm tabular-nums text-on-surface-variant">
                      {formatDayTime(e.createdAt)}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** A transaction hash that opens in the public Stellar explorer. */
function TxLinkRow({ label, hash, href }: { label: string; hash: string; href: string }) {
  return (
    <div className="flex items-center justify-between gap-stack-md py-1">
      <dt className="shrink-0 text-body-md text-on-surface-variant">{label}</dt>
      <dd className="min-w-0">
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 max-w-full items-center gap-1 rounded text-primary-ink underline-offset-2 hover:underline"
        >
          <span className="whitespace-nowrap font-mono text-mono-data">
            {hash.slice(0, 6)}…{hash.slice(-4)}
          </span>
          <Icon name="open_in_new" className="shrink-0 text-base" />
          <span className="sr-only">View on Stellar explorer (opens in a new tab)</span>
        </a>
      </dd>
    </div>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-stack-md py-stack-sm">
      <dt className="shrink-0 text-body-md text-on-surface-variant">{label}</dt>
      <dd
        className={
          mono
            ? "min-w-0 truncate font-mono text-mono-data tabular-nums"
            : "text-right font-mono text-mono-data tabular-nums"
        }
        title={mono ? value : undefined}
      >
        {value}
      </dd>
    </div>
  );
}
