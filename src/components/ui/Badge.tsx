import { clsx } from "clsx";
import type { ReactNode } from "react";
import type { StatusTone } from "@/lib/payment-status";

const TONE: Record<StatusTone, { chip: string; dot: string }> = {
  settled: { chip: "bg-gain-container text-gain", dot: "bg-gain" },
  pending: { chip: "bg-tint text-primary-ink", dot: "bg-tertiary" },
  failed: { chip: "bg-error/10 text-error", dot: "bg-error" },
  neutral: { chip: "bg-surface-container-high text-on-surface-variant", dot: "bg-outline" },
};

/** A status chip: a dot and a word, so the state never rests on colour alone. */
export function Badge({
  tone,
  pulse = false,
  children,
}: {
  tone: StatusTone;
  /** For something still moving. */
  pulse?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-stack-sm whitespace-nowrap rounded-full px-3 py-1 text-label-md",
        TONE[tone].chip,
      )}
    >
      <span
        data-testid="status-dot"
        aria-hidden
        className={clsx(
          "h-1.5 w-1.5 shrink-0 rounded-full",
          TONE[tone].dot,
          pulse && "animate-status-pulse",
        )}
      />
      {children}
    </span>
  );
}
