import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { SettingsForms } from "@/components/merchant/SettingsForms";

const merchant = {
  id: "m1",
  businessName: "Bean Co",
  location: null,
  logoKey: null,
  status: "ACTIVE",
  qrphRaw: "RAW",
  qrphMerchantName: "BEAN CO",
  qrphMerchantCity: "CEBU",
  qrphMerchantId: "M1",
  qrphImageKey: null,
  qrphCountry: "PH",
  qrphCurrency: "608",
  settlementBankCode: "BPI",
  settlementBankName: "Bank of the Philippine Islands",
  accountName: "Ana",
  accountNumberLast4: "7890",
  payoutEmail: "bean@example.com",
  createdAt: "2026-06-01T00:00:00Z",
  updatedAt: "2026-06-01T00:00:00Z",
} as const;

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ merchant }), { status: 200 })),
  );
});

describe("SettingsForms", () => {
  it("shows current last4 masked and PATCHes the business name", async () => {
    render(<SettingsForms merchant={merchant} />);

    expect(screen.getByText(/•••• 7890/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Business name/i), {
      target: { value: "New Co" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save business/i }));

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/merchant/me",
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
  });

  it("saves the shop location, and says what customers see without one", async () => {
    render(<SettingsForms merchant={merchant} />);

    const field = screen.getByLabelText("Shop location");
    expect(field).toHaveValue("");
    expect(field).toHaveAccessibleDescription(/the place in your QR code: CEBU\./);

    fireEvent.change(field, { target: { value: "Cebu City" } });
    fireEvent.click(screen.getByRole("button", { name: /Save business/i }));

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/merchant/me",
        expect.objectContaining({
          body: JSON.stringify({ businessName: "Bean Co", location: "Cebu City" }),
        }),
      ),
    );
  });

  it("renders the shop's own sections and the ones it is given", () => {
    render(
      <SettingsForms merchant={merchant}>
        <h2>Change password</h2>
      </SettingsForms>,
    );

    expect(screen.getByRole("heading", { name: /Business identity/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Settlement account/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /QRPH/i })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /Change password/i })).toBeInTheDocument();
  });
});
