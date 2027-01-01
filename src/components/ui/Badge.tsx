import { clsx } from "clsx";
import type { ReactNode } from "react";
import type { IconName } from "@/lib/icons";
import type { StatusTone } from "@/lib/payment-status";
import { Icon } from "./Icon";

const TONE: Record<StatusTone, { color: string; icon: IconName; filled: boolean }> = {
  settled: { color: "text-gain", icon: "check_circle", filled: true },
  pending: { color: "text-primary-ink", icon: "schedule", filled: true },
  failed: { color: "text-error", icon: "error", filled: true },
  neutral: { color: "text-on-surface-variant", icon: "radio_button_unchecked", filled: false },
};

/** A status: an icon and a word on the plain surface, so it never rests on colour alone. */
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
  const { color, icon, filled } = TONE[tone];
  return (
    <span
      data-tone={tone}
      className={clsx(
        "inline-flex items-center gap-1.5 whitespace-nowrap text-body-sm font-semibold",
        color,
      )}
    >
      <Icon
        name={icon}
        filled={filled}
        className={clsx("text-lg", pulse && "animate-status-pulse")}
      />
      {children}
    </span>
  );
}
