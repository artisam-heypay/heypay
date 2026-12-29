import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PayerTransferListItem } from "@/server/payer/send";
import { TransferList } from "./TransferList";

const DEST = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

const item = (id: string, over: Partial<PayerTransferListItem> = {}): PayerTransferListItem => ({
  id,
  amount: `${id}.0000000 XLM`,
  destination: DEST,
  memo: null,
  txUrl: `https://stellar.expert/explorer/testnet/tx/${id}`,
  createdAt: new Date("2026-12-30T04:00:00Z").toISOString(),
  ...over,
});

describe("TransferList", () => {
  it("shows an empty state that explains where sends appear", () => {
    render(<TransferList initial={[]} />);
    expect(screen.getByText("Nothing sent yet. Your sends will show here.")).toBeInTheDocument();
  });

  it("shows amount, short address, optional memo, and a View transaction link", () => {
    render(<TransferList initial={[item("10", { memo: "order-42" })]} />);
    expect(screen.getByText("10.0000000 XLM")).toBeInTheDocument();
    expect(screen.getByText("GBBD…FLA5")).toHaveAttribute("title", DEST);
    expect(screen.getByText("Memo: order-42")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View transaction" })).toHaveAttribute(
      "href",
      "https://stellar.expert/explorer/testnet/tx/10",
    );
  });

  it("shows Checking instead of a transaction link for an open unconfirmed send", () => {
    render(<TransferList initial={[item("5", { txUrl: null })]} />);
    expect(screen.getByText("Checking")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "View transaction" })).not.toBeInTheDocument();
  });

  it("loads more rows when given a cursor and loadMore action", async () => {
    const loadMore = vi.fn().mockResolvedValue({ items: [item("2")], nextCursor: undefined });
    render(<TransferList initial={[item("1")]} initialCursor="cur" loadMore={loadMore} />);
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(loadMore).toHaveBeenCalledWith("cur");
    expect(await screen.findByText("2.0000000 XLM")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
  });
});
