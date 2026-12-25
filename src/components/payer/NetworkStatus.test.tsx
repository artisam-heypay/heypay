import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NetworkStatus } from "./NetworkStatus";

describe("NetworkStatus", () => {
  it("names mainnet as the pilot, and never Testnet, when real money moves", () => {
    render(<NetworkStatus mainnet />);
    expect(screen.getByText("Stellar Mainnet pilot")).toBeInTheDocument();
    expect(screen.queryByText(/testnet/i)).not.toBeInTheDocument();
  });

  it("names Testnet everywhere else", () => {
    render(<NetworkStatus mainnet={false} />);
    expect(screen.getByText("Stellar Testnet")).toBeInTheDocument();
    expect(screen.queryByText(/mainnet/i)).not.toBeInTheDocument();
  });
});
