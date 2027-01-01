import { expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { logoutAction } from "@/app/(auth)/actions";
import { LogoutButton } from "@/components/auth/LogoutButton";

vi.mock("@/app/(auth)/actions", () => ({ logoutAction: vi.fn() }));
vi.mock("@/components/analytics/PostHogProvider", () => ({ resetAnalytics: vi.fn() }));

it("shows progress and prevents a second logout while the server responds", async () => {
  const user = userEvent.setup();
  let finishLogout!: () => void;
  vi.mocked(logoutAction).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finishLogout = resolve;
    }),
  );
  render(<LogoutButton>Log out</LogoutButton>);

  const button = screen.getByRole("button", { name: "Log out" });
  await user.click(button);
  expect(button).toBeDisabled();
  expect(button).toHaveAccessibleName("Logging out…");
  await user.click(button);
  expect(logoutAction).toHaveBeenCalledTimes(1);

  await act(async () => finishLogout());
  expect(button).toBeEnabled();
});
