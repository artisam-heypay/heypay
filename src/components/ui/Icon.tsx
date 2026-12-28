import { clsx } from "clsx";
import type { IconName } from "@/lib/icons";

export function Icon({
  name,
  filled = false,
  className,
  "aria-hidden": ariaHidden = true,
}: {
  name: IconName;
  filled?: boolean;
  className?: string;
  "aria-hidden"?: boolean;
}) {
  return (
    <span
      aria-hidden={ariaHidden}
      className={clsx("material-symbols-outlined select-none", filled && "icon-filled", className)}
    >
      {name}
    </span>
  );
}
