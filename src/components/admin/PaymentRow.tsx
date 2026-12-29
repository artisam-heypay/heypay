"use client";
import { useState, useTransition } from "react";
import type { PaymentStatus } from "@/generated/prisma/client";
import { Icon, StatusBadge } from "@/components/ui";
import { ConfirmDialog } from "@/components/admin/ConfirmDialog";
import { formatDayTime } from "@/lib/dates";
import { dec, displayAssetShort, displayPhp } from "@/lib/money";
import {
  isManualReviewFailureReason,
  MANUAL_REVIEW_FAILURE_PREFIX,
  PAYOUT_NOT_CHECKED_REASON,
} from "@/lib/payment-status";

type Action = "retry" | "refund" | "paid" | "not_paid";

export type PaymentRowData = {
  id: string;
  reference: string;
  status: PaymentStatus;
  payerUsername: string;
  merchantName: string;
  amountPhp: string;
  asset: string;
  amountAsset: string;
  payoutRef?: string | null;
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

const FINAL_STATUSES = new Set<PaymentStatus>(["SETTLED", "FAILED", "REFUNDED", "CANCELLED"]);
const NON_RETRYABLE = new Set<PaymentStatus>([
  "SETTLED",
  "REFUND_PENDING",
  "REFUNDED",
  "CANCELLED",
  "CREATED",
  "QUOTED",
]);

function waitingAge(iso: string): string | null {
  const diffMin = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `waiting ${diffMin}m`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 48) return `waiting ${hrs}h`;
  return `waiting ${Math.floor(hrs / 24)}d`;
}

export function PaymentRow({ row }: { row: PaymentRowData }) {
  const [open, setOpen] = useState(false);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [events, setEvents] = useState<EventItem[] | null>(null);
  const [dialog, setDialog] = useState<Action | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [status, setStatus] = useState<PaymentStatus>(row.status);
  const [held, setHeld] = useState(isManualReviewFailureReason(row.failureReason));
  const [payoutRef, setPayoutRef] = useState("");
  const [paidPhp, setPaidPhp] = useState("");
  const [mustCheck, setMustCheck] = useState(false);
  const [checked, setChecked] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [pending, start] = useTransition();

  const canRetry = !held && !NON_RETRYABLE.has(status);
  const canRefund = !held && status === "STELLAR_CONFIRMED";
  const phpDisplay = displayPhp(dec(row.amountPhp));
  const shortAsset = displayAssetShort(dec(row.amountAsset), row.asset);
  const age = !FINAL_STATUSES.has(status) ? waitingAge(row.createdAt) : null;

  async function fetchTimeline() {
    setLoadingEvents(true);
    setEventsError(null);
    try {
      const res = await fetch(`/api/admin/payments/${row.id}`, { credentials: "same-origin" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { events: EventItem[] };
      setEvents(data.events);
    } catch {
      setEventsError("Couldn't load the timeline. Try again.");
    } finally {
      setLoadingEvents(false);
    }
  }

  function toggleTimeline() {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    void fetchTimeline();
  }

  function openDialog(kind: Action) {
    setDialogError(null);
    setMustCheck(false);
    setChecked(false);
    setDialog(kind);
  }

  function act(kind: Action) {
    const resolving = kind === "paid" || kind === "not_paid";
    const body = resolving
      ? {
          outcome: kind,
          ...(kind === "paid" && payoutRef.trim() && { payoutRef: payoutRef.trim() }),
          ...(kind === "paid" && paidPhp.trim() && { paidPhp: paidPhp.trim() }),
          ...(kind === "not_paid" && checked && { checkedAtRail: true }),
        }
      : {};
    setDialogError(null);
    setNotice(null);
    start(async () => {
      const res = await fetch(`/api/admin/payments/${row.id}/${resolving ? "resolve" : kind}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).catch(() => null);
      if (!res) {
        const msg = "No connection. Check the status before you try again.";
        setDialogError(msg);
        setNotice({ kind: "err", text: msg });
        return;
      }
      const answer = await res.json().catch(() => null);
      if (res.ok) {
        setStatus(answer.status as PaymentStatus);
        if (resolving) setHeld(false);
        setEvents(null);
        setDialog(null);
        setNotice({
          kind: "ok",
          text: kind === "retry" ? "Retry queued." : "Updated.",
        });
        if (open) void fetchTimeline();
      } else {
        const msg = answer?.error?.message ?? "That did not work. Try again.";
        // Keep the dialog open when resolving a held payment so the operator can fix input.
        if (resolving) {
          setDialogError(msg);
          if (answer?.error?.details?.reason === PAYOUT_NOT_CHECKED_REASON) setMustCheck(true);
        } else {
          setNotice({ kind: "err", text: msg });
          setDialog(null);
        }
      }
    });
  }

  const holdDetail = row.failureReason
    ?.slice(MANUAL_REVIEW_FAILURE_PREFIX.length)
    .replace(/_/g, " ");

  return (
    <li data-payment-id={row.id} className="bg-surface-container-lowest">
      <div className="flex flex-col gap-stack-sm px-stack-md py-stack-md md:grid md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,0.9fr)_minmax(0,1fr)_minmax(0,1.4fr)] md:items-start md:gap-stack-md">
        {/* Reference + started time */}
        <div className="flex flex-wrap items-baseline justify-between gap-stack-sm md:block">
          <p className="whitespace-nowrap font-mono text-mono-data font-semibold text-on-surface">
            {row.reference}
          </p>
          <p className="text-body-sm text-on-surface-variant">{formatDayTime(row.createdAt)}</p>
          {age && <p className="text-body-sm font-medium text-primary-ink">{age}</p>}
        </div>

        {/* Payer -> Merchant */}
        <div className="min-w-0 text-body-md text-on-surface">
          <span className="font-medium">{row.payerUsername}</span> → {row.merchantName}
        </div>

        {/* Amount */}
        <div className="flex items-baseline gap-stack-sm md:block">
          <p className="whitespace-nowrap font-mono text-mono-data font-semibold tabular-nums text-on-surface">
            {phpDisplay}
          </p>
          <p
            className="whitespace-nowrap font-mono text-mono-data tabular-nums text-on-surface-variant"
            title={`${row.amountAsset} ${row.asset}`}
          >
            {shortAsset}
          </p>
        </div>

        {/* Status + hold reason */}
        <div>
          <StatusBadge status={status} />
          {held ? (
            <p className="mt-1 text-body-sm font-medium text-error">On hold: {holdDetail}</p>
          ) : null}
        </div>

        {/* Actions */}
        <div>
          <div className="flex flex-wrap gap-stack-sm">
            <button
              type="button"
              onClick={toggleTimeline}
              aria-expanded={open}
              aria-label={`View timeline for ${row.reference}`}
              className="inline-flex min-h-11 items-center whitespace-nowrap rounded-lg border border-outline px-stack-md py-2 text-label-md text-on-surface hover:bg-surface-container-high"
            >
              {open ? "Hide timeline" : "View timeline"}
            </button>

            {held ? (
              <>
                <button
                  type="button"
                  onClick={() => openDialog("paid")}
                  aria-label={`Merchant was paid for ${row.reference}`}
                  className="inline-flex min-h-11 items-center whitespace-nowrap rounded-lg border border-primary-ink/40 bg-primary/5 px-stack-md py-2 text-label-md text-primary-ink hover:bg-primary/15"
                >
                  Merchant was paid
                </button>
                <button
                  type="button"
                  onClick={() => openDialog("not_paid")}
                  aria-label={`Merchant was not paid for ${row.reference}`}
                  className="inline-flex min-h-11 items-center whitespace-nowrap rounded-lg border border-error/40 bg-error/5 px-stack-md py-2 text-label-md text-error hover:bg-error/15"
                >
                  Merchant was not paid
                </button>
              </>
            ) : (
              <>
                {canRetry && (
                  <button
                    type="button"
                    onClick={() => openDialog("retry")}
                    aria-label={`Retry payment ${row.reference}`}
                    className="inline-flex min-h-11 items-center whitespace-nowrap rounded-lg border border-primary-ink/40 bg-primary/5 px-stack-md py-2 text-label-md text-primary-ink hover:bg-primary/15"
                  >
                    Retry
                  </button>
                )}
                {canRefund && (
                  <button
                    type="button"
                    onClick={() => openDialog("refund")}
                    aria-label={`Refund payment ${row.reference}`}
                    className="inline-flex min-h-11 items-center whitespace-nowrap rounded-lg border border-error/40 bg-error/5 px-stack-md py-2 text-label-md text-error hover:bg-error/15"
                  >
                    Refund
                  </button>
                )}
              </>
            )}
          </div>
          {notice ? (
            <p
              role={notice.kind === "err" ? "alert" : "status"}
              className={`mt-1 text-body-sm ${
                notice.kind === "err" ? "text-error" : "text-primary-ink"
              }`}
            >
              {notice.text}
            </p>
          ) : null}
        </div>
      </div>

      {open && (
        <div className="border-t border-outline-variant bg-surface-container-low px-stack-md py-stack-md">
          {loadingEvents ? (
            <p className="text-body-sm text-on-surface-variant">Loading timeline…</p>
          ) : eventsError ? (
            <div className="flex flex-wrap items-center gap-stack-md">
              <p role="alert" className="text-body-sm text-error">
                {eventsError}
              </p>
              <button
                type="button"
                onClick={() => void fetchTimeline()}
                className="inline-flex min-h-11 items-center rounded-lg border border-outline px-stack-md py-1 text-body-sm font-medium text-on-surface hover:bg-surface-container-high"
              >
                Try again
              </button>
            </div>
          ) : events && events.length > 0 ? (
            <ol className="flex flex-col gap-stack-sm">
              {events.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center gap-x-stack-md gap-y-1">
                  <Icon name="check_circle" className="text-primary-ink" />
                  <span className="font-mono text-mono-data text-on-surface">
                    {e.fromStatus ? `${e.fromStatus} → ` : ""}
                    {e.toStatus}
                  </span>
                  <span className="whitespace-nowrap font-mono text-mono-data text-on-surface-variant">
                    {formatDayTime(e.createdAt)} PHT
                  </span>
                  {e.detail ? (
                    <details className="text-body-sm text-on-surface-variant">
                      <summary className="cursor-pointer font-medium text-primary-ink hover:underline">
                        Details
                      </summary>
                      <pre className="mt-1 max-w-full overflow-x-auto rounded bg-surface-container p-2 font-mono text-xs">
                        {JSON.stringify(e.detail, null, 2)}
                      </pre>
                    </details>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-body-sm text-on-surface-variant">No timeline events recorded.</p>
          )}
        </div>
      )}

      <ConfirmDialog
        open={dialog === "retry"}
        tone="primary"
        pending={pending}
        title="Retry payment"
        confirmLabel="Confirm retry"
        body={`Try ${row.reference} (${phpDisplay}, ${row.payerUsername} → ${row.merchantName}) again from where it stopped?`}
        onCancel={() => setDialog(null)}
        onConfirm={() => act("retry")}
      />

      <ConfirmDialog
        open={dialog === "refund"}
        tone="error"
        pending={pending}
        title="Refund payment"
        confirmLabel="Confirm refund"
        body={`Send ${row.payerUsername}'s crypto back from the HeyPay treasury for ${row.reference} (${phpDisplay} to ${row.merchantName})? Only possible before the merchant payout starts.`}
        onCancel={() => setDialog(null)}
        onConfirm={() => act("refund")}
      />

      <ConfirmDialog
        open={dialog === "paid"}
        tone="primary"
        pending={pending}
        title="Merchant was paid"
        confirmLabel="Confirm paid"
        body={`Confirm ${phpDisplay} to ${row.merchantName} (${row.reference}). ${
          row.payoutRef
            ? `Transfer on record: ${row.payoutRef}.`
            : "No transfer id is on record yet — enter the PayMongo transfer id below."
        }`}
        onCancel={() => setDialog(null)}
        onConfirm={() => act("paid")}
      >
        <label className="mt-stack-md block text-body-sm font-medium text-on-surface">
          Transfer id (starts with tr_). Leave blank to check the one on record.
          <input
            value={payoutRef}
            disabled={pending}
            onChange={(e) => setPayoutRef(e.target.value)}
            className="mt-1 min-h-11 w-full rounded-lg border border-outline bg-surface px-stack-md py-2 font-mono text-mono-data"
          />
        </label>
        <label className="mt-stack-md block text-body-sm font-medium text-on-surface">
          Pesos the merchant got, only if it was not {phpDisplay}.
          <input
            value={paidPhp}
            disabled={pending}
            onChange={(e) => setPaidPhp(e.target.value)}
            inputMode="decimal"
            className="mt-1 min-h-11 w-full rounded-lg border border-outline bg-surface px-stack-md py-2 font-mono text-mono-data"
          />
        </label>
        {dialogError && (
          <p role="alert" className="mt-stack-sm text-body-sm text-error">
            {dialogError}
          </p>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog === "not_paid"}
        tone="error"
        pending={pending}
        title="Merchant was not paid"
        confirmLabel="Confirm and refund"
        body={`Only confirm after checking PayMongo: no transfer for ${row.reference} (${phpDisplay}, ${row.payerUsername} → ${row.merchantName}${
          row.payoutRef ? `, transfer ${row.payoutRef}` : ", no transfer on record"
        }) succeeded or is pending. ${row.payerUsername} gets their crypto back, and this cannot be undone.`}
        onCancel={() => setDialog(null)}
        onConfirm={() => act("not_paid")}
      >
        {dialogError && (
          <p role="alert" className="mt-stack-sm text-body-sm text-error">
            {dialogError}
          </p>
        )}
        {mustCheck && (
          <label className="mt-stack-md flex min-h-11 items-start gap-stack-sm text-body-sm font-medium text-on-surface">
            <input
              type="checkbox"
              checked={checked}
              disabled={pending}
              onChange={(e) => setChecked(e.target.checked)}
              className="mt-0.5 size-5 shrink-0"
            />
            I looked in PayMongo for {phpDisplay} to {row.merchantName} around{" "}
            {formatDayTime(row.createdAt)}, and no such transfer succeeded or is pending.
          </label>
        )}
      </ConfirmDialog>
    </li>
  );
}
