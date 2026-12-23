import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiKeysCard } from "@/components/merchant/ApiKeysCard";

const dto = (id: string, last4: string) => ({
  id,
  mode: "TEST" as const,
  masked: `hp_test_••••${last4}`,
  createdAt: "2026-12-23T00:00:00.000Z",
  lastUsedAt: null,
});
const fetchMock = vi.fn();
const reply = (body: unknown, ok = true) =>
  fetchMock.mockResolvedValue({ ok, json: async () => body });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ApiKeysCard", () => {
  it("shows a new key once, then only its masked form", async () => {
    render(<ApiKeysCard initial={[]} />);
    reply({ key: { ...dto("k1", "beef"), key: "secret-key-beef" } });
    fireEvent.click(screen.getByRole("button", { name: "Create test key" }));
    expect(await screen.findByText("secret-key-beef")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "I saved it" }));
    expect(screen.queryByText("secret-key-beef")).toBeNull();
    expect(screen.getByText("hp_test_••••beef")).toBeInTheDocument();
  });

  it("asks before it revokes a key", async () => {
    render(<ApiKeysCard initial={[dto("k1", "beef")]} />);
    reply({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: /^Revoke hp_test/ }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Revoke key" }));
    await waitFor(() => expect(screen.getByText("No keys yet.")).toBeInTheDocument());
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/merchant/api-keys/k1");
  });

  it("puts the new key in place of the rotated one", async () => {
    render(<ApiKeysCard initial={[dto("k1", "beef")]} />);
    reply({ key: { ...dto("k2", "cafe"), key: "secret-key-cafe" } });
    fireEvent.click(screen.getByRole("button", { name: /^Rotate/ }));
    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    expect(await screen.findByText("hp_test_••••cafe")).toBeInTheDocument();
    expect(screen.queryByText("hp_test_••••beef")).toBeNull();
  });
});
