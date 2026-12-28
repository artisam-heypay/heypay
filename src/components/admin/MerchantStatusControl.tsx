"use client";
import { useState, useTransition } from "react";
import type { MerchantStatus } from "@/generated/prisma/client";
import { StatBadge } from "@/components/admin/StatBadge";
import { ConfirmDialog } from "@/components/admin/ConfirmDialog";

const TONE: Record<MerchantStatus, "settled" | "pending" | "error" | "neutral"> = {
  ACTIVE: "settled",
  PENDING_REVIEW: "pending",
  SUSPENDED: "error",
  DRAFT: "neutral",
};
const LABEL: Record<MerchantStatus, string> = {
  ACTIVE: "Active",
  PENDING_REVIEW: "Pending Review",
  SUSPENDED: "Suspended",
  DRAFT: "Draft",
};

export function MerchantStatusControl({
  id,
  businessName = "this shop",
  status,
  canActivate = true,
  seenAt: shownAt,
}: {
  id: string;
  businessName?: string;
  status: MerchantStatus;
  /** False for an incomplete draft missing bank or QRPH details. */
  canActivate?: boolean;
  /** When the merchant shown was last changed. */
  seenAt: string;
}) {
  const [seenAt, setSeenAt] = useState(shownAt);
  const [current, setCurrent] = useState<MerchantStatus>(status);
  const [confirmSuspend, setConfirmSuspend] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function change(next: MerchantStatus) {
    setError(null);
    start(async () => {
      const res = await fetch(`/api/admin/merchants/${id}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next, seenAt }),
      }).catch(() => null);
      if (!res) {
        setError("No connection. Check the status before you try again.");
        setConfirmSuspend(false);
        return;
      }
      if (!res.ok) {
        const answer = await res.json().catch(() => null);
        setError(answer?.error?.message ?? "Update failed");
        setConfirmSuspend(false);
        return;
      }
      const body = await res.json();
      setCurrent(body.status as MerchantStatus);
      setSeenAt(body.updatedAt as string);
      setConfirmSuspend(false);
    });
  }

  return (
    <div className="flex flex-col gap-stack-sm">
      <div className="flex flex-wrap items-center gap-stack-sm">
        <StatBadge tone={TONE[current]} pulse={current === "PENDING_REVIEW"}>
          {LABEL[current]}
        </StatBadge>
        {current !== "ACTIVE" &&
          (canActivate ? (
            <button
              type="button"
              onClick={() => change("ACTIVE")}
              disabled={pending}
              aria-label={`Activate ${businessName}`}
              className="inline-flex min-h-11 items-center whitespace-nowrap rounded-lg border border-primary-ink/40 bg-primary/5 px-stack-md py-2 text-label-md uppercase text-primary-ink hover:bg-primary/15 disabled:opacity-50"
            >
              Activate
            </button>
          ) : (
            <span className="text-body-sm text-on-surface-variant">Not set up yet</span>
          ))}
        {current !== "SUSPENDED" ? (
          <button
            type="button"
            onClick={() => setConfirmSuspend(true)}
            disabled={pending}
            aria-label={`Suspend ${businessName}`}
            className="inline-flex min-h-11 items-center whitespace-nowrap rounded-lg border border-error/40 bg-error/5 px-stack-md py-2 text-label-md uppercase text-error hover:bg-error/15 disabled:opacity-50"
          >
            Suspend
          </button>
        ) : null}
      </div>
      {error ? (
        <span role="alert" className="text-body-sm text-error">
          {error}
        </span>
      ) : null}
      <ConfirmDialog
        open={confirmSuspend}
        tone="error"
        pending={pending}
        title={`Suspend ${businessName}?`}
        body="Customers won't be able to pay this shop until you activate it again."
        confirmLabel="Suspend shop"
        onCancel={() => setConfirmSuspend(false)}
        onConfirm={() => change("SUSPENDED")}
      />
    </div>
  );
}
