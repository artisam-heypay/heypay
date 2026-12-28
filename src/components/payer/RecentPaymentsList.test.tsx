import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { RecentPaymentsList } from "./RecentPaymentsList";
import { dec } from "@/lib/money";
import type { RecentPayment } from "@/server/payer/data";

const rows: RecentPayment[] = [
  {
    id: "p1",
    reference: "TXN-AAAAAAAA",
    merchantName: "Sari Store",
    merchantCity: "Manila",
    asset: "XLM" as const,
    amountAsset: dec("8.33"),
    amountPhp: dec("100"),
    status: "SETTLED",
    createdAt: new Date("2026-06-30T00:00:00Z").toISOString(),
  },
  {
    id: "p2",
    reference: "TXN-BBBBBBBB",
    merchantName: "Cafe Luna",
    merchantCity: null,
    asset: "XLM" as const,
    amountAsset: dec("4"),
    amountPhp: dec("48"),
    status: "PAYOUT_SUBMITTED",
    createdAt: new Date("2026-06-29T00:00:00Z").toISOString(),
  },
];

describe("RecentPaymentsList", () => {
  it("renders rows with merchant, money, and status badges", () => {
    render(<RecentPaymentsList payments={rows} />);
    expect(screen.getByText("Sari Store")).toBeInTheDocument();
    expect(screen.getByText("Cafe Luna")).toBeInTheDocument();
    expect(screen.getByText("Settled")).toBeInTheDocument();
    expect(screen.getByText("Paying Out")).toBeInTheDocument();
    expect(screen.getByText("8.33 XLM")).toBeInTheDocument();
  });

  it("makes every row a button that opens the payment detail", () => {
    render(<RecentPaymentsList payments={rows} />);
    expect(
      screen.getByRole("button", { name: /₱100\.00 to Sari Store.*view details/i }),
    ).toHaveAttribute("aria-haspopup", "dialog");
  });

  it("renders an empty state guiding unfunded payers to add money", () => {
    render(<RecentPaymentsList payments={[]} hasBalance={false} />);
    expect(
      screen.getByText("Add money to your wallet before your first payment"),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Add money/ })).toHaveAttribute(
      "href",
      "/payer/prefund",
    );
  });
});
