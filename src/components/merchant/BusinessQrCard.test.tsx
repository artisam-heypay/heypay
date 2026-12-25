import { render, screen } from "@testing-library/react";
import { it, expect } from "vitest";
import { BusinessQrCard } from "./BusinessQrCard";

it("renders the QR and its downloads", () => {
  render(<BusinessQrCard qrSvg="<svg data-testid='qr'></svg>" businessName="Bean Co" />);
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
