import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { OnboardingWizard } from "@/components/merchant/onboarding/OnboardingWizard";
import type { MerchantDto } from "@/server/merchant/service";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const decodeImageToRaw = vi.hoisted(() => vi.fn());
vi.mock("@/lib/client/qr", () => ({ decodeImageToRaw }));
vi.mock("@/lib/client/upload", () => ({ presignAndUpload: async () => "qrph/key.png" }));

const initial = {
  id: "m1",
  businessName: "Bean Co",
  location: null,
  logoKey: null,
  status: "DRAFT",
  qrphRaw: "OLD-QRPH-RAW-PAYLOAD-1234567890",
  qrphMerchantName: "OLD SHOP",
  qrphMerchantCity: "MANILA",
  qrphMerchantId: "OLD1",
  qrphImageKey: null,
  qrphCountry: "PH",
  qrphCurrency: "608",
  settlementBankCode: "GCASH",
  settlementBankName: "GCash",
  accountName: "Juan Dela Cruz",
  accountNumberLast4: "4567",
  payoutEmail: "juan@example.com",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
} satisfies MerchantDto;

/** Opens the wizard for a shop with a QRPH linked already, and goes to the QRPH step. */
async function openQrStep() {
  render(<OnboardingWizard initial={initial} testMode />);

  // Step 1 → Step 2
  fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
  await screen.findByRole("heading", { name: "Settlement account" });

  // Step 2 → Step 3
  fireEvent.change(screen.getByLabelText(/Account number/i), {
    target: { value: "09171234567" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
  await screen.findByRole("heading", { name: "Link your QRPH" });
  vi.mocked(fetch).mockClear();
}

describe("OnboardingWizard, linking a QRPH", () => {
  beforeEach(() => {
    router.push.mockReset();
    router.refresh.mockReset();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/merchant/qrph") {
          return new Response(
            JSON.stringify({
              merchant: { qrphMerchantName: "NEW SHOP", qrphMerchantCity: "CEBU" },
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ merchant: { id: "m1" } }), { status: 200 });
      }),
    );
  });

  it("replaces the linked code with the one pasted", async () => {
    await openQrStep();

    // Merchant pastes a replacement QRPH string into the raw text field and clicks Continue.
    fireEvent.change(screen.getByLabelText(/Or paste raw QRPH text/i), {
      target: { value: "NEW-QRPH-RAW-PAYLOAD-9876543210" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
    await screen.findByRole("heading", { name: /Review/i });

    expect(fetch).toHaveBeenCalledWith(
      "/api/merchant/qrph",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ raw: "NEW-QRPH-RAW-PAYLOAD-9876543210" }),
      }),
    );
  });

  it("keeps the code pasted while a photo is still being read", async () => {
    let read!: (raw: string) => void;
    decodeImageToRaw.mockReturnValue(new Promise<string>((resolve) => (read = resolve)));
    await openQrStep();

    fireEvent.change(screen.getByLabelText(/Or paste raw QRPH text/i), {
      target: { value: "PASTED-BEFORE-THE-PHOTO" },
    });
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: [new File(["x"], "qr.png", { type: "image/png" })] },
    });
    fireEvent.change(screen.getByLabelText(/Or paste raw QRPH text/i), {
      target: { value: "PASTED-AFTER-THE-PHOTO" },
    });
    read("PHOTO-QRPH-RAW-PAYLOAD");

    await screen.findByText(/Detected: NEW SHOP/);
    expect(screen.getByLabelText(/Or paste raw QRPH text/i)).toHaveValue("PASTED-AFTER-THE-PHOTO");
  });

  it("goes by the photo when it was picked after the code was pasted", async () => {
    decodeImageToRaw.mockResolvedValue("PHOTO-QRPH-RAW-PAYLOAD");
    await openQrStep();
    fireEvent.change(screen.getByLabelText(/Or paste raw QRPH text/i), {
      target: { value: "PASTED-BEFORE-THE-PHOTO" },
    });
    fireEvent.change(document.querySelector("input[type=file]")!, {
      target: { files: [new File(["x"], "qr.png", { type: "image/png" })] },
    });
    await screen.findByText(/Detected: NEW SHOP/);
    expect(screen.getByLabelText(/Or paste raw QRPH text/i)).toHaveValue("");
  });
});

it("saves the shop location with the name, and previews it as customers see it", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ merchant: { id: "m1" } }), { status: 200 })),
  );
  render(<OnboardingWizard initial={initial} testMode />);
  expect(screen.getByText("MANILA, PH")).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText(/Shop location/i), {
    target: { value: "Barangay San Isidro" },
  });
  expect(screen.getByText("Barangay San Isidro, PH")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Continue/i }));
  await screen.findByRole("heading", { name: "Settlement account" });

  expect(fetch).toHaveBeenCalledWith(
    "/api/merchant/me",
    expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ businessName: "Bean Co", location: "Barangay San Isidro" }),
    }),
  );
});
