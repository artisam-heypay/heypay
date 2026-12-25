/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { UserRoleControl } from "@/components/admin/UserRoleControl";

const press = (name: string) => userEvent.click(screen.getByRole("button", { name }));

describe("UserRoleControl", () => {
  beforeEach(() => {
    refresh.mockClear();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ role: "MERCHANT" })),
    );
  });

  it("changes a payer only after the admin confirms, having read when not to", async () => {
    render(<UserRoleControl id="u1" role="PAYER" username="alice" />);
    await press("Make merchant: alice");
    expect(screen.getByRole("dialog")).toHaveTextContent(/Cancel if they sent money/);
    expect(fetch).not.toHaveBeenCalled();

    await press("Make merchant");
    expect(fetch).toHaveBeenCalledWith(
      "/api/admin/users/u1",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ role: "MERCHANT" }) }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("changes nothing when the admin cancels", async () => {
    render(<UserRoleControl id="u1" role="MERCHANT" username="bob" />);
    await press("Make payer: bob");
    expect(screen.getByRole("dialog")).not.toHaveTextContent(/Cancel if they sent money/);
    await press("Cancel");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("says so when the server cannot be reached", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<UserRoleControl id="u1" role="PAYER" username="alice" />);
    await press("Make merchant: alice");
    await press("Make merchant");
    expect(await screen.findByRole("alert")).toHaveTextContent("Update failed");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("says why the server refused", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({ error: { message: "This account has been used." } }, { status: 409 }),
    );
    render(<UserRoleControl id="u1" role="PAYER" username="alice" />);
    await press("Make merchant: alice");
    await press("Make merchant");
    expect(await screen.findByRole("alert")).toHaveTextContent("This account has been used.");
    expect(refresh).not.toHaveBeenCalled();
  });
});
