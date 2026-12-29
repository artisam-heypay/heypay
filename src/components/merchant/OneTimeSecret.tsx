"use client";
import { useId, useState } from "react";

const buttonClass = "min-h-11 rounded-full px-stack-md text-body-md font-semibold";

/** A key or secret just made, on screen until the merchant says they saved it. */
export function OneTimeSecret({
  kind,
  label = kind,
  value,
  onSaved,
}: {
  kind: "key" | "secret";
  /** Which one, as in "Copy your new live key now". */
  label?: string;
  value: string;
  onSaved: () => void;
}) {
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const titleId = useId();

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  }

  return (
    <div className="flex flex-col gap-stack-sm rounded-lg bg-primary/10 p-stack-md">
      <p id={titleId} className="text-body-md font-semibold">
        Copy your new {label} now. You won&apos;t see it again.
      </p>
      <code className="select-all break-all font-mono text-mono-data">{value}</code>
      <div className="flex flex-wrap gap-stack-sm">
        <button
          type="button"
          autoFocus // what asked for it may be gone, and a screen reader reads the line above
          aria-describedby={titleId}
          onClick={() => void copy()}
          className={`${buttonClass} bg-primary text-on-primary`}
        >
          {copyStatus === "copied" ? "Copied" : `Copy ${kind}`}
        </button>
        <button
          type="button"
          onClick={onSaved}
          className={`${buttonClass} text-primary-ink hover:bg-primary/5`}
        >
          I saved it
        </button>
      </div>
      {copyStatus === "failed" && (
        <p role="alert" className="text-body-sm text-error">
          Couldn&apos;t copy. Select the {kind} above to copy it.
        </p>
      )}
    </div>
  );
}
