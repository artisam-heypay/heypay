import { clsx } from "clsx";
import sprite from "@/assets/icons.svg";
import type { IconName } from "@/lib/icons";

/** One icon from the sprite. It takes the text colour, and its size from the font size. */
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
    <svg
      viewBox="0 0 256 256"
      fill="currentColor"
      aria-hidden={ariaHidden}
      className={clsx("icon", className)}
    >
      <use href={`${sprite.src}#${name}${filled ? "-filled" : ""}`} />
    </svg>
  );
}
