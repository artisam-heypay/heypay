import { clsx } from "clsx";
import { forwardRef, type ButtonHTMLAttributes } from "react";
import type { IconName } from "@/lib/icons";
import { Icon } from "./Icon";

type Variant = "primary-pill" | "outline-pill" | "secondary-pill" | "onboarding";

const base =
  "inline-flex items-center justify-center gap-stack-sm font-display font-bold rounded-full " +
  "transition-[filter,transform] disabled:opacity-60 disabled:pointer-events-none min-h-11";

const variants: Record<Variant, string> = {
  "primary-pill":
    "bg-primary text-on-primary shadow-lg shadow-primary/20 hover:brightness-110 active:scale-95",
  "outline-pill":
    "border-2 border-primary text-primary-ink bg-transparent hover:bg-primary/5 active:scale-95",
  "secondary-pill": "bg-secondary text-on-secondary hover:brightness-110 active:scale-95",
  onboarding: "bg-secondary text-on-secondary hover:-translate-y-[2px]",
};

const largeText: Record<Variant, string> = {
  "primary-pill": "text-headline-md",
  "outline-pill": "text-body-lg",
  "secondary-pill": "text-headline-md",
  onboarding: "text-body-lg",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: "md" | "lg";
  /** The label names an amount: smaller on a phone, so that it stays on one line. */
  longLabel?: boolean;
  trailingIcon?: IconName;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "primary-pill",
    size = "lg",
    longLabel = false,
    trailingIcon,
    loading,
    children,
    className,
    disabled,
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      className={clsx(
        base,
        variants[variant],
        size === "md"
          ? "px-stack-md py-2 text-body-md"
          : [
              "px-stack-lg py-4",
              longLabel ? "text-body-lg sm:text-headline-md" : largeText[variant],
            ],
        className,
      )}
      {...rest}
    >
      {loading && <Icon name="progress_activity" className="animate-spin" />}
      <span>{children}</span>
      {trailingIcon && !loading && <Icon name={trailingIcon} />}
    </button>
  );
});
