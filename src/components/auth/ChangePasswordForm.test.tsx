import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChangePasswordForm } from "./ChangePasswordForm";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const answer = (status: number, body?: unknown) =>
  vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(body ? JSON.stringify(body) : null, { status }));
const sent = (spy: ReturnType<typeof answer>) => JSON.parse(String(spy.mock.calls[0]?.[1]?.body));

describe("ChangePasswordForm", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    router.refresh.mockReset();
  });

  describe("on an account with a password", () => {
    it("blocks submit when new and confirm mismatch", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      render(<ChangePasswordForm proof="password" />);
      await userEvent.type(screen.getByLabelText("Current password"), "oldpassword");
      await userEvent.type(screen.getByLabelText("New password"), "newpassword1");
      await userEvent.type(screen.getByLabelText("Confirm new password"), "different123");
      await userEvent.click(screen.getByRole("button", { name: /Update password/ }));
      expect(screen.getByRole("alert")).toHaveTextContent(/do not match/i);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("clears fields and shows success on 204", async () => {
      const spy = answer(204);
      render(<ChangePasswordForm proof="password" />);
      await userEvent.type(screen.getByLabelText("Current password"), "oldpassword");
      await userEvent.type(screen.getByLabelText("New password"), "newpassword1");
      await userEvent.type(screen.getByLabelText("Confirm new password"), "newpassword1");
      await userEvent.click(screen.getByRole("button", { name: /Update password/ }));
      expect(await screen.findByText("Password updated.")).toBeInTheDocument();
      expect(screen.getByLabelText("New password")).toHaveValue("");
      expect(sent(spy)).toEqual({ currentPassword: "oldpassword", newPassword: "newpassword1" });
    });
  });

  describe("on an account that signs in with Google and has no password", () => {
    it("sets one without asking for a current password that never existed", async () => {
      const spy = answer(204);
      render(<ChangePasswordForm proof="none" />);
      expect(screen.getByRole("heading", { name: "Set a password" })).toBeInTheDocument();
      expect(screen.queryByLabelText("Current password")).not.toBeInTheDocument();
      await userEvent.type(screen.getByLabelText("New password"), "newpassword1");
      await userEvent.type(screen.getByLabelText("Confirm new password"), "newpassword1");
      await userEvent.click(screen.getByRole("button", { name: /Set password/ }));
      expect(await screen.findByText(/You can now also sign in with your email/)).toBeVisible();
      expect(sent(spy)).toEqual({ newPassword: "newpassword1" });
      // The account has a password now, so the page has to ask for it next time.
      expect(router.refresh).toHaveBeenCalled();
    });

    it("sends someone who signed in a while ago to Google first", () => {
      render(<ChangePasswordForm proof="google" notice="Google sign-in was cancelled." />);
      expect(screen.getByRole("link", { name: "Continue with Google" })).toHaveAttribute(
        "href",
        "/api/auth/google/start?confirm=1",
      );
      expect(screen.queryByLabelText("New password")).not.toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent("Google sign-in was cancelled.");
    });

    it("asks the page again when the sign-in went stale while the form was open", async () => {
      const message = "For your safety, confirm it's you with Google first.";
      answer(403, { error: { code: "CONFIRM_WITH_GOOGLE", message } });
      render(<ChangePasswordForm proof="none" />);
      await userEvent.type(screen.getByLabelText("New password"), "newpassword1");
      await userEvent.type(screen.getByLabelText("Confirm new password"), "newpassword1");
      await userEvent.click(screen.getByRole("button", { name: /Set password/ }));
      expect(await screen.findByRole("alert")).toHaveTextContent(message);
      expect(router.refresh).toHaveBeenCalled();
    });
  });
});
