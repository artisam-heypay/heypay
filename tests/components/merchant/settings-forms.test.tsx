import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { SettingsForms } from "@/components/merchant/SettingsForms";
import { LOGO_MAX_BYTES } from "@/lib/shop-logo";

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

  it("says HeyPay emails the shop at the address it saved", () => {
    render(<SettingsForms merchant={merchant} />);
    expect(screen.getByLabelText("Shop email")).toHaveValue("bean@example.com");
    expect(
      screen.getByText(/HeyPay emails you here each time a customer pays you/),
    ).toBeInTheDocument();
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

  it("uploads the logo to HeyPay itself, then shows it", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ merchant: { ...merchant, logoKey: "logo-1" } }), {
        status: 200,
      }),
    );
    const { container } = render(<SettingsForms merchant={merchant} />);
    expect(container.querySelector("img")).toBeNull();

    const picture = new File(["picture"], "shop.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText(/Upload logo/), { target: { files: [picture] } });

    expect(await screen.findByLabelText("Replace logo")).toBeEnabled();
    expect(container.querySelector("img")).toHaveAttribute("src", "/api/merchant/logo/logo-1");
    expect(fetch).toHaveBeenCalledTimes(1);
    const [path, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(path).toBe("/api/merchant/logo");
    expect((init!.body as FormData).get("logo")).toEqual(picture);
    // The browser has to write this header itself, with the form's boundary.
    expect(init!.headers).toBeUndefined();
  });

  it("says why a logo was not saved, also after the business was", async () => {
    render(<SettingsForms merchant={merchant} />);
    fireEvent.click(screen.getByRole("button", { name: /Save business/i }));
    await screen.findByText("Saved");

    const big = new File([new Uint8Array(LOGO_MAX_BYTES + 1)], "big.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText(/Upload logo/), { target: { files: [big] } });
    expect(await screen.findByText("Choose a picture under 8 MB.")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1); // the business; the file never left the phone

    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "Not a picture." } }), { status: 400 }),
    );
    const text = new File(["hello"], "notes.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText(/Upload logo/), { target: { files: [text] } });
    expect(await screen.findByText("Not a picture.")).toBeInTheDocument();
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
