import { render, screen } from "@testing-library/react";
import { it, expect } from "vitest";
import { BusinessQrCard } from "./BusinessQrCard";

const SHOP = {
  qrSvg: "<svg data-testid='qr'></svg>",
  businessName: "Bean Co",
  isLive: true,
  payout: { bank: "BPI", last4: "1234" },
};

it("renders the QR and its downloads", () => {
  render(<BusinessQrCard {...SHOP} />);
  expect(screen.getByText("My Business QR")).toBeInTheDocument();
  // There is no page for a shop's own link, so none is offered to copy.
  expect(screen.queryByRole("button", { name: /Copy link/i })).not.toBeInTheDocument();
  // Print-ready files, not an SVG a print shop or phone may not open.
  expect(screen.getByRole("link", { name: /Download PDF/i })).toHaveAttribute(
    "href",
    "/api/merchant/qr/download?format=pdf",
  );
  expect(screen.getByRole("link", { name: /Download PNG/i })).toHaveAttribute(
    "href",
    "/api/merchant/qr/download?format=png",
  );
});

it("says where the pesos go, and leaves it out before there is an account", () => {
  const { rerender } = render(<BusinessQrCard {...SHOP} />);
  expect(screen.getByText(/•••• 1234/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Change" })).toHaveAttribute(
    "href",
    "/merchant/settings",
  );
  rerender(<BusinessQrCard {...SHOP} payout={null} />);
  expect(screen.queryByRole("link", { name: "Change" })).not.toBeInTheDocument();
});

it("does not say customers can scan it while the shop is not live", () => {
  render(<BusinessQrCard {...SHOP} isLive={false} />);
  expect(screen.queryByText(/They scan it with/)).not.toBeInTheDocument();
  expect(screen.getByText(/once your shop is active/)).toBeInTheDocument();
});
