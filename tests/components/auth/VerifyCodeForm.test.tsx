import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("@/app/(auth)/actions", () => ({
  verifySignupAction: vi.fn(async () => ({})),
  resendSignupCodeAction: vi.fn(async () => ({})),
}));

import { VerifyCodeForm } from "@/components/auth/VerifyCodeForm";

describe("VerifyCodeForm", () => {
  it.each([
    ["PAYER", "Payer"],
    ["MERCHANT", "Merchant"],
  ] as const)("says a %s account is about to be made, before it is", (role, name) => {
    render(<VerifyCodeForm email="ana@example.com" role={role} />);
    expect(screen.getByText(/6-digit code to/)).toHaveTextContent(
      `We sent a 6-digit code to ana@example.com. Enter it to finish creating your ${name} account.`,
    );
    expect(screen.getByRole("link", { name: "Change my details" })).toHaveAttribute(
      "href",
      "/signup",
    );
  });
});
