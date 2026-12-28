/**
 * @vitest-environment jsdom
 */
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { UserActiveToggle } from "@/components/admin/UserActiveToggle";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ isActive: false }), { status: 200 })),
  );
});

describe("UserActiveToggle", () => {
  it("PATCHes the user with same-origin credentials and flips the label", async () => {
    render(<UserActiveToggle id="u1" isActive={true} username="alice" />);
    fireEvent.click(screen.getByRole("button", { name: /deactivate/i }));
    fireEvent.click(screen.getByRole("button", { name: /deactivate user/i }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/admin/users/u1",
        expect.objectContaining({ method: "PATCH", credentials: "same-origin" }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /activate/i })).toBeInTheDocument(),
    );
  });

  it("says why the server refused", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { message: "You cannot deactivate your own account." } }),
        { status: 400 },
      ),
    );
    render(<UserActiveToggle id="u1" isActive={true} username="alice" />);
    fireEvent.click(screen.getByRole("button", { name: /deactivate/i }));
    fireEvent.click(screen.getByRole("button", { name: /deactivate user/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "You cannot deactivate your own account.",
    );
    expect(screen.getByRole("button", { name: "Deactivate alice" })).toBeInTheDocument();
  });
});
