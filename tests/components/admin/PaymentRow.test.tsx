/**
 * @vitest-environment jsdom
 */
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PaymentRow } from "@/components/admin/PaymentRow";

const row = {
  id: "p1",
  reference: "TXN-ABCD1234",
  status: "FAILED" as const,
  payerUsername: "alice",
  merchantName: "Sari Store",
  amountPhp: "100.00",
  asset: "XLM",
  amountAsset: "10.0000000",
  failureReason: "PDAX timeout",
  createdAt: "2026-06-28T00:00:00.000Z",
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/retry"))
        return new Response(JSON.stringify({ status: "FAILED" }), { status: 200 });
      return new Response(
        JSON.stringify({
          ...row,
          events: [
            {
              id: "e1",
              fromStatus: "AUTHORIZED",
              toStatus: "STELLAR_SUBMITTED",
              detail: null,
              createdAt: "2026-06-28T00:00:01.000Z",
            },
            {
              id: "e2",
              fromStatus: "STELLAR_SUBMITTED",
              toStatus: "FAILED",
              detail: { reason: "PDAX timeout" },
              createdAt: "2026-06-28T00:00:02.000Z",
            },
          ],
          stellarTxHash: null,
          payoutRef: null,
          refundTxHash: null,
        }),
        { status: 200 },
      );
    }),
  );
});

afterEach(() => {
  cleanup();
});

describe("PaymentRow", () => {
  it("expands to load the event timeline", async () => {
    render(
      <ul>
        <PaymentRow row={row} />
      </ul>,
    );
    fireEvent.click(screen.getByRole("button", { name: /view timeline/i }));
    await waitFor(() =>
      expect(screen.getByText("AUTHORIZED → STELLAR_SUBMITTED")).toBeInTheDocument(),
    );
    expect(screen.getByText("STELLAR_SUBMITTED → FAILED")).toBeInTheDocument();
    expect(screen.getByText(/PDAX timeout/)).toBeInTheDocument();
  });

  it("asks whether the merchant was paid when the payment is on hold", async () => {
    render(
      <ul>
        <PaymentRow
          row={{
            ...row,
            status: "STELLAR_CONFIRMED",
            failureReason: "manual_review:payout_lookup_inconclusive",
          }}
        />
      </ul>,
    );
    expect(screen.getByText(/On hold: payout lookup inconclusive/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /retry payment/i })).toBeNull();

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: "does not match" } }), { status: 409 }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Merchant was not paid/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirm and refund/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("does not match");
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "PAYOUT_SUBMITTED" }), { status: 200 }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Merchant was paid/i }));
    fireEvent.change(screen.getByLabelText(/transfer id/i), { target: { value: " tr_1 " } });
    fireEvent.click(screen.getByRole("button", { name: /confirm paid/i }));
    expect(await screen.findByText("Paying Out")).toBeInTheDocument();
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/admin/payments/p1/resolve",
      expect.objectContaining({ body: JSON.stringify({ outcome: "paid", payoutRef: "tr_1" }) }),
    );
    expect(screen.queryByText(/On hold/)).toBeNull();
  });

  it("asks an admin to say they looked when HeyPay cannot look the payout up", async () => {
    render(
      <ul>
        <PaymentRow row={{ ...row, failureReason: "manual_review:payout_ambiguous" }} />
      </ul>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Merchant was not paid/i }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    const refused = { message: "Look for it first.", details: { reason: "payout_not_checked" } };
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: refused }), { status: 409 }),
    );
    fireEvent.click(screen.getByRole("button", { name: /confirm and refund/i }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /I looked in PayMongo/i }));

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "REFUND_PENDING" }), { status: 200 }),
    );
    fireEvent.click(screen.getByRole("button", { name: /confirm and refund/i }));
    expect(await screen.findByText("Refunding")).toBeInTheDocument();
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/admin/payments/p1/resolve",
      expect.objectContaining({
        body: JSON.stringify({ outcome: "not_paid", checkedAtRail: true }),
      }),
    );
  });

  it("lets an admin accept the amount the merchant really got", async () => {
    render(
      <ul>
        <PaymentRow row={{ ...row, failureReason: "manual_review:payout_amount_mismatch" }} />
      </ul>,
    );
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ status: "PAYOUT_SUBMITTED" }), { status: 200 }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Merchant was paid/i }));
    fireEvent.change(screen.getByLabelText(/pesos the merchant got/i), {
      target: { value: "95" },
    });
    fireEvent.click(screen.getByRole("button", { name: /confirm paid/i }));
    await waitFor(() =>
      expect(fetch).toHaveBeenLastCalledWith(
        "/api/admin/payments/p1/resolve",
        expect.objectContaining({ body: JSON.stringify({ outcome: "paid", paidPhp: "95" }) }),
      ),
    );
  });

  it("retry asks for confirmation then POSTs", async () => {
    render(
      <ul>
        <PaymentRow row={row} />
      </ul>,
    );
    fireEvent.click(screen.getByRole("button", { name: /retry payment/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirm retry/i }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/admin/payments/p1/retry",
        expect.objectContaining({ method: "POST", credentials: "same-origin" }),
      ),
    );
  });
});
