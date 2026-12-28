"use client";
import { useEffect, useId, useRef, type ReactNode } from "react";
import { Dialog } from "@/components/ui";

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  tone = "primary",
  onConfirm,
  onCancel,
  pending,
  children,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  tone?: "primary" | "error";
  /** Left out when the dialog is inside a form: its button then submits that form. */
  onConfirm?: () => void;
  onCancel: () => void;
  pending?: boolean;
  /** Anything to fill in before confirming, under the text. */
  children?: ReactNode;
}) {
  const headingId = useId();
  const bodyId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    // Destructive confirmations default focus to Cancel so an accidental Enter
    // never sends money, suspends a shop, or locks out an account.
    const target = tone === "error" ? cancelRef.current : confirmRef.current;
    target?.focus();
  }, [open, tone]);

  if (!open) return null;

  return (
    <Dialog
      labelledBy={headingId}
      describedBy={bodyId}
      locked={Boolean(pending)}
      onClose={() => {
        if (!pending) onCancel();
      }}
      className="fixed inset-0 z-50 m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-xl border-0 bg-surface-container-lowest p-stack-lg text-on-surface shadow-xl backdrop:bg-on-surface/40 backdrop:backdrop-blur-xs"
    >
      <h2 id={headingId} className="font-display text-headline-md text-on-surface">
        {title}
      </h2>
      <p id={bodyId} className="mt-stack-sm text-body-md text-on-surface-variant">
        {body}
      </p>
      {children}
      <div className="mt-stack-lg flex flex-wrap justify-end gap-stack-sm">
        <button
          ref={cancelRef}
          type="button"
          onClick={onCancel}
          disabled={pending}
          className="inline-flex min-h-11 items-center rounded-lg border border-outline px-stack-lg py-2 font-display text-body-md font-medium text-on-surface hover:bg-surface-container-high disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          ref={confirmRef}
          type={onConfirm ? "button" : "submit"}
          onClick={onConfirm}
          disabled={pending}
          className={`inline-flex min-h-11 items-center rounded-lg px-stack-lg py-2 font-display text-body-md font-bold disabled:opacity-50 ${
            tone === "error" ? "bg-error text-on-error" : "bg-primary text-on-primary"
          }`}
        >
          {pending ? "Working…" : confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
