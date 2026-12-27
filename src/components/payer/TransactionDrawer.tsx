"use client";
import { useEffect, useState } from "react";
import { formatDayTime } from "@/lib/dates";
import { dec } from "@/lib/money";
import { Icon, StatusBadge } from "@/components/ui";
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

export function TransactionDrawer({
  paymentId,
  onClose,
}: {
  paymentId: string;
  onClose: () => void;
}) {
  const [data, setData] = useState<PaymentDetail | null>(null);
  // Bumped to load the payment again after an escrow refund.
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/payments/${paymentId}?escrow=1`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: PaymentDetail | null) => setData(d))
      .catch(() => {});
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
  // button appears without reopening the drawer.
  const escrowRefund = data?.payment.escrowRefund;
  useEffect(() => {
    if (!escrowRefund || escrowRefund.available) return;
    const id = setTimeout(
      () => setVersion((v) => v + 1),
      (escrowRefund.secondsUntilAvailable + SECONDS_PER_LEDGER) * 1000,
    );
    return () => clearTimeout(id);
  }, [escrowRefund]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        aria-hidden
        onClick={onClose}
        className="absolute inset-0 bg-black/30 backdrop-blur-sm"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Payment detail"
        className="relative h-full w-full max-w-md overflow-y-auto bg-surface-container-lowest p-stack-lg shadow-xl"
      >
        <div className="flex items-center justify-between">
          <h2 className="font-display text-headline-md">Payment detail</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg hover:bg-surface-container-high"
          >
            <Icon name="close" />
          </button>
        </div>

        {!data ? (
          <p className="mt-stack-lg text-body-md text-on-surface-variant">Loading…</p>
        ) : (
          <div className="mt-stack-lg flex flex-col gap-stack-lg">
            <div>
              <p className="font-mono text-mono-data text-on-surface-variant">
                {data.payment.reference}
              </p>
              <p className="font-display text-headline-md">{data.payment.merchantName}</p>
              <div className="mt-stack-sm">
                <StatusBadge status={data.payment.status as never} />
              </div>
            </div>

            <dl className="divide-y divide-outline-variant">
              <Row label="Amount (PHP)" value={`₱${data.payment.amountPhp}`} />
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
                <Row label="Payout reference" value={data.payment.payoutRef} />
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
                  <li key={i} className="flex items-center justify-between gap-stack-md">
                    <StatusBadge status={e.toStatus as never} label={e.toStatus} />
                    <span className="text-body-sm text-on-surface-variant">
                      {formatDayTime(e.createdAt)}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** A transaction hash that opens in the public Stellar explorer. */
function TxLinkRow({ label, hash, href }: { label: string; hash: string; href: string }) {
  return (
    <div className="flex items-center justify-between gap-stack-md py-stack-sm">
      <dt className="shrink-0 text-body-md text-on-surface-variant">{label}</dt>
      <dd className="min-w-0">
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex max-w-full items-center gap-1 rounded text-primary underline-offset-2 hover:underline"
        >
          <span className="truncate font-mono text-mono-data">
            {hash.slice(0, 8)}…{hash.slice(-8)}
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
      <dt className="text-body-md text-on-surface-variant">{label}</dt>
      <dd className={mono ? "truncate font-mono text-mono-data" : "font-mono text-mono-data"}>
        {value}
      </dd>
    </div>
  );
}
