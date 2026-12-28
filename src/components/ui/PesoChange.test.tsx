import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { PesoChange } from "./PesoChange";

describe("PesoChange", () => {
  it("shows a rise in green with a plus, and what it is of the value before", () => {
    render(<PesoChange change="23.00" value="1023.00" />);
    const change = screen.getByTestId("peso-change");
    expect(change).toHaveTextContent("+₱23.00 (2.3%)");
    expect(change).toHaveAttribute("data-direction", "up");
    expect(change.className).toContain("text-gain");
  });

  it("shows a fall in red with a minus", () => {
    render(<PesoChange change="-23.00" value="977.00" />);
    const change = screen.getByTestId("peso-change");
    expect(change).toHaveTextContent("-₱23.00 (2.3%)");
    expect(change).toHaveAttribute("data-direction", "down");
    expect(change.className).toContain("text-loss");
  });

  it("is neither when nothing changed", () => {
    render(<PesoChange change="0.00" value="977.00" />);
    const change = screen.getByTestId("peso-change");
    expect(change).toHaveTextContent(/^₱0\.00$/);
    expect(change.querySelector("svg")).toBeNull();
  });

  it("gives no percentage of a value that was nothing before", () => {
    render(<PesoChange change="907.50" value="907.50" />);
    expect(screen.getByTestId("peso-change")).toHaveTextContent(/^\+₱907\.50$/);
  });
});
