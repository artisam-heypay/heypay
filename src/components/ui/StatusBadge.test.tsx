import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { StatusBadge } from "./StatusBadge";

describe("StatusBadge", () => {
  it("shows the 'Settled' label and an icon (not color alone)", () => {
    const { container } = render(<StatusBadge status="SETTLED" />);
    expect(screen.getByText("Settled")).toBeInTheDocument();
    expect(container.querySelector("use")).toHaveAttribute(
      "href",
      expect.stringContaining("#check_circle"),
    );
  });

  it("shows a granular pending label with a pulsing icon for in-flight states", () => {
    const { container } = render(<StatusBadge status="PDAX_TRADING" />);
    expect(screen.getByText("Pending Trade")).toBeInTheDocument();
    expect(container.querySelector("svg")).toHaveClass("animate-status-pulse");
  });

  it("shows 'Failed' in error styling", () => {
    render(<StatusBadge status="FAILED" />);
    const label = screen.getByText("Failed");
    expect(label).toBeInTheDocument();
    expect(label.className).toContain("text-error");
  });
});
