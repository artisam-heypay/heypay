"use client";
import { useState, useTransition, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { PaymentStatus } from "@/generated/prisma/client";
import { StatBadge } from "@/components/admin/StatBadge";
import { ConfirmDialog } from "@/components/admin/ConfirmDialog";
import { isManualReviewFailureReason, MANUAL_REVIEW_FAILURE_PREFIX } from "@/lib/payment-status";

const AMOUNT_MISMATCH = `${MANUAL_REVIEW_FAILURE_PREFIX}payout_amount_mismatch`;

type Action = "retry" | "refund" | "paid" | "not_paid";

function Portal({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") return null;
  return createPortal(children, document.body);
}

export type PaymentRowData = {
  id: string;
  reference: string;
  status: PaymentStatus;
  payerUsername: string;
  merchantName: string;
  amountPhp: string;
  asset: string;
  amountAsset: string;
  failureReason: string | null;
  createdAt: string;
};
type EventItem = {
  id: string;
  fromStatus: PaymentStatus | null;
  toStatus: PaymentStatus;
  detail: unknown;
  createdAt: string;
};

function tone(status: PaymentStatus): "settled" | "pending" | "error" | "neutral" {
  if (status === "SETTLED") return "settled";
  if (status === "FAILED" || status === "REFUND_PENDING" || status === "REFUNDED") return "error";
  if (status === "CREATED" || status === "CANCELLED") return "neutral";
  return "pending";
}

export function PaymentRow({ row }: { row: PaymentRowData }) {
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<EventItem[] | null>(null);
  const [dialog, setDialog] = useState<Action | null>(null);
  const [status, setStatus] = useState<PaymentStatus>(row.status);
  const [held, setHeld] = useState(isManualReviewFailureReason(row.failureReason));
  const [payoutRef, setPayoutRef] = useState("");
  const [paidPhp, setPaidPhp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  async function loadTimeline() {
    if (!open && !events) {
      const res = await fetch(`/api/admin/payments/${row.id}`, { credentials: "same-origin" });
      if (res.ok) setEvents((await res.json()).events as EventItem[]);
    }
    setOpen((v) => !v);
  }

  function act(kind: Action) {
    const resolving = kind === "paid" || kind === "not_paid";
    const body = resolving
      ? {
          outcome: kind,
          ...(kind === "paid" && payoutRef.trim() && { payoutRef: payoutRef.trim() }),
          ...(kind === "paid" && paidPhp.trim() && { paidPhp: paidPhp.trim() }),
        }
      : {};
    start(async () => {
      const res = await fetch(`/api/admin/payments/${row.id}/${resolving ? "resolve" : kind}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = await res.json().catch(() => null);
      if (res.ok) {
        setStatus(answer.status as PaymentStatus);
        if (resolving) setHeld(false);
      }
      setError(res.ok ? null : (answer?.error?.message ?? "That did not work. Try again."));
      setDialog(null);
    });
  }

  return (
    <>
      <tr className="border-t border-outline-variant align-top" data-payment-id={row.id}>
        <td className="px-stack-md py-3 font-mono text-mono-data text-on-surface">
          {row.reference}
        </td>
        <td className="px-stack-md py-3 text-body-md text-on-surface">
          {row.payerUsername} → {row.merchantName}
        </td>
        <td className="px-stack-md py-3">
          <div className="font-mono text-mono-data font-semibold text-on-surface">
            {row.amountAsset} {row.asset}
          </div>
          <div className="font-mono text-mono-data text-outline">₱{row.amountPhp}</div>
        </td>
        <td className="px-stack-md py-3">
          <StatBadge tone={tone(status)}>{status.replace(/_/g, " ")}</StatBadge>
          {held ? (
            <p className="mt-1 text-body-sm text-error">
              On hold:{" "}
              {row.failureReason?.slice(MANUAL_REVIEW_FAILURE_PREFIX.length).replace(/_/g, " ")}
            </p>
          ) : null}
        </td>
        <td className="px-stack-md py-3">
          <div className="flex flex-wrap gap-stack-sm">
            <button
              type="button"
              onClick={loadTimeline}
              aria-expanded={open}
              aria-label={`View timeline for ${row.reference}`}
              className="rounded-lg border border-outline-variant px-stack-md py-2 text-label-md uppercase text-on-surface hover:bg-surface-container-high"
            >
              {open ? "Hide" : "View timeline"}
            </button>
            <button
              type="button"
              onClick={() => setDialog(held ? "paid" : "retry")}
              aria-label={held ? undefined : "Retry payment"}
              className="rounded-lg bg-primary/10 px-stack-md py-2 text-label-md uppercase text-primary hover:bg-primary/20"
            >
              {held ? "Merchant was paid" : "Retry"}
            </button>
            <button
              type="button"
              onClick={() => setDialog(held ? "not_paid" : "refund")}
              aria-label={held ? undefined : "Refund payment"}
              className="rounded-lg bg-secondary/10 px-stack-md py-2 text-label-md uppercase text-secondary hover:bg-secondary/20"
            >
              {held ? "Merchant was not paid" : "Refund"}
            </button>
          </div>
          {error ? (
            <p role="alert" className="mt-1 text-body-sm text-error">
              {error}
            </p>
          ) : null}
        </td>
      </tr>
      {open && events ? (
        <tr className="border-t border-outline-variant bg-surface-container-low">
          <td colSpan={5} className="px-stack-md py-stack-md">
            <ol className="flex flex-col gap-stack-sm">
              {events.map((e) => (
                <li key={e.id} className="flex items-center gap-stack-md">
                  <span className="material-symbols-outlined text-primary" aria-hidden="true">
                    check_circle
                  </span>
                  <span className="font-mono text-mono-data text-on-surface">
                    {e.fromStatus ? `${e.fromStatus} → ` : ""}
                    {e.toStatus}
                  </span>
                  <span className="font-mono text-mono-data text-outline">
                    {new Date(e.createdAt).toISOString().replace("T", " ").slice(0, 19)}
                  </span>
                  {e.detail ? (
                    <span className="text-body-sm text-on-surface-variant">
                      {JSON.stringify(e.detail)}
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
          </td>
        </tr>
      ) : null}

      <Portal>
        <ConfirmDialog
          open={dialog === "retry"}
          tone="primary"
          pending={pending}
          title="Retry settlement"
          confirmLabel="Confirm retry"
          body={`Re-enqueue settlement for ${row.reference} from its current status?`}
          onCancel={() => setDialog(null)}
          onConfirm={() => act("retry")}
        />
      </Portal>
      <Portal>
        <ConfirmDialog
          open={dialog === "refund"}
          tone="error"
          pending={pending}
          title="Refund payment"
          confirmLabel="Confirm refund"
          body={`Send the payer's crypto back from the HeyPay treasury for ${row.reference}? Only possible before the merchant payout starts.`}
          onCancel={() => setDialog(null)}
          onConfirm={() => act("refund")}
        />
      </Portal>
      <Portal>
        <ConfirmDialog
          open={dialog === "paid"}
          tone="primary"
          pending={pending}
          title="Merchant was paid"
          confirmLabel="Confirm paid"
          body={`Find the transfer for ${row.reference} in the PayMongo dashboard and enter its id. HeyPay checks it before finishing the payment.`}
          onCancel={() => setDialog(null)}
          onConfirm={() => act("paid")}
        >
          <label className="mt-stack-md block text-body-md text-on-surface">
            Transfer id (starts with tr_). Leave blank to check the one on record.
            <input
              value={payoutRef}
              onChange={(e) => setPayoutRef(e.target.value)}
              className="mt-1 w-full rounded-lg border border-outline-variant bg-surface px-stack-md py-2 font-mono text-mono-data"
            />
          </label>
          {row.failureReason === AMOUNT_MISMATCH ? (
            <label className="mt-stack-md block text-body-md text-on-surface">
              Pesos the merchant got. This payment was for ₱{row.amountPhp}. Fill this in to accept
              the other amount.
              <input
                value={paidPhp}
                onChange={(e) => setPaidPhp(e.target.value)}
                inputMode="decimal"
                className="mt-1 w-full rounded-lg border border-outline-variant bg-surface px-stack-md py-2 font-mono text-mono-data"
              />
            </label>
          ) : null}
        </ConfirmDialog>
      </Portal>
      <Portal>
        <ConfirmDialog
          open={dialog === "not_paid"}
          tone="error"
          pending={pending}
          title="Merchant was not paid"
          confirmLabel="Confirm and refund"
          body={`Only confirm after checking the PayMongo dashboard: no transfer for ${row.reference} succeeded or is still pending. The payer gets their crypto back, and this cannot be undone.`}
          onCancel={() => setDialog(null)}
          onConfirm={() => act("not_paid")}
        />
      </Portal>
    </>
  );
}
