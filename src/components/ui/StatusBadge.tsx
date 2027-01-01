import type { PaymentStatus } from "@/generated/prisma/client";
import { statusLabel, statusTone } from "@/lib/payment-status";
import { Badge } from "./Badge";

export function StatusBadge({
  status,
  label,
  past = false,
}: {
  status: PaymentStatus | "SETTLED" | "PENDING" | "FAILED" | string;
  label?: string;
  /** A step the payment has moved on from: nothing about it is still moving. */
  past?: boolean;
}) {
  const tone = statusTone(status);
  return (
    <Badge tone={tone} pulse={tone === "pending" && !past}>
      {label ?? statusLabel(status)}
    </Badge>
  );
}
