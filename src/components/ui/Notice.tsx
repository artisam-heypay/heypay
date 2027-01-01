import { clsx } from "clsx";
import type { ReactNode } from "react";
import type { IconName } from "@/lib/icons";
import { Icon } from "./Icon";

const TONE: Record<"error" | "ok", { box: string; icon: IconName; role: "alert" | "status" }> = {
  error: { box: "bg-error/10 text-error", icon: "error", role: "alert" },
  ok: { box: "bg-primary/10 text-primary-ink", icon: "check_circle", role: "status" },
};

/** How a request went, said next to what asked for it. */
export function Notice({
  tone,
  className,
  children,
}: {
  tone: "error" | "ok";
  className?: string;
  children: ReactNode;
}) {
  const { box, icon, role } = TONE[tone];
  return (
    <p
      role={role}
      className={clsx(
        "flex items-start gap-stack-sm rounded-lg px-stack-md py-stack-sm text-body-sm",
        box,
        className,
      )}
    >
      <Icon name={icon} className="shrink-0 text-xl" />
      <span className="min-w-0 self-center">{children}</span>
    </p>
  );
}
