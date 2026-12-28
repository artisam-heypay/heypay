import type { ReactNode } from "react";
import { Badge } from "@/components/ui";
import type { StatusTone } from "@/lib/payment-status";

type Tone = "settled" | "pending" | "error" | "neutral";

const MAP: Record<Tone, StatusTone> = {
  settled: "settled",
  pending: "pending",
  error: "failed",
  neutral: "neutral",
};

export function StatBadge({
  tone,
  pulse = false,
  children,
}: {
  tone: Tone;
  pulse?: boolean;
  children: ReactNode;
}) {
  return (
    <Badge tone={MAP[tone]} pulse={pulse}>
      {children}
    </Badge>
  );
}
