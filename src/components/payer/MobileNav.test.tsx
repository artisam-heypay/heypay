import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const nav = vi.hoisted(() => ({ pathname: "/payer/dashboard" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

import { MobileNav } from "./MobileNav";

describe("MobileNav", () => {
  beforeEach(() => {
    nav.pathname = "/payer/dashboard";
  });

  const hrefs = () => screen.getAllByRole("link").map((l) => l.getAttribute("href"));

  it("renders the nav links around a Scan FAB, hidden on lg", () => {
    const { container } = render(<MobileNav swaps />);
    expect(hrefs()).toEqual([
      "/payer/dashboard",
      "/payer/transactions",
      "/payer/scan",
      "/payer/swap",
      "/payer/prefund",
      "/payer/settings",
    ]);
    const fab = screen.getByRole("link", { name: "Scan to Pay" });
    expect(fab).toHaveAttribute("href", "/payer/scan");
    expect(fab.className).toContain("min-h-11");
    expect(fab).toHaveTextContent("Pay");
    expect(container.querySelector("nav")?.className).toContain("lg:hidden");
  });

  it("leaves Swap out while swaps are off, with two links on each side of the FAB", () => {
    render(<MobileNav swaps={false} />);
    expect(hrefs()).toEqual([
      "/payer/dashboard",
      "/payer/transactions",
      "/payer/scan",
      "/payer/prefund",
      "/payer/settings",
    ]);
  });

  it("marks the page the payer is on", () => {
    nav.pathname = "/payer/swap";
    render(<MobileNav swaps />);
    expect(screen.getByRole("link", { name: "Swap" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Dashboard" })).not.toHaveAttribute("aria-current");
  });

  it("is opaque, so the page does not show through its labels", () => {
    const { container } = render(<MobileNav swaps />);
    const cls = container.querySelector("nav")?.className ?? "";
    expect(cls).toContain("bg-surface-container-lowest");
    expect(cls).not.toContain("glass");
  });

  it("is not shown on the confirm step", () => {
    nav.pathname = "/payer/pay/pay_123/confirm";
    const { container } = render(<MobileNav swaps />);
    expect(container.querySelector("nav")).toBeNull();
  });
});
