/**
 * @vitest-environment jsdom
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InviteItem } from "@/server/admin/invites";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { InviteList } from "@/components/admin/InviteList";

const item = (over: Partial<InviteItem>): InviteItem => ({
  id: over.email ?? "i1",
  email: "ana@example.com",
  note: null,
  status: "WAITING",
  invitedBy: "root",
  invitedAt: new Date("2026-12-27T04:00:00Z"),
  expiresAt: new Date("2027-01-26T04:00:00Z"),
  removedBy: null,
  removedAt: null,
  account: null,
  ...over,
});
const show = (...invites: InviteItem[]) => render(<InviteList invites={invites} admin="root" />);
const press = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }));
const confirm = (name: string) =>
  userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name }));
/** What the page says happened. It has the focus, which puts it on screen and has it read out. */
const said = () => document.activeElement?.textContent;
/** What was asked of the server: method, path and body. */
const asked = () =>
  vi
    .mocked(fetch)
    .mock.calls.map(([url, init]) => [
      init?.method,
      url,
      init?.body ? JSON.parse(String(init.body)) : undefined,
    ]);
const answers = (...responses: Response[]) => {
  for (const res of responses) vi.mocked(fetch).mockResolvedValueOnce(res);
};
const refusal = (status: number, code: string, message: string) =>
  Response.json({ error: { code, message } }, { status });
const signInAgain = () => refusal(403, "SIGN_IN_AGAIN", "Sign in again.");

beforeEach(() => {
  refresh.mockClear();
  vi.stubGlobal("fetch", vi.fn());
});

describe("inviting", () => {
  it("shows the addresses again as they will be saved, and sends them only then", async () => {
    show();
    await userEvent.type(
      screen.getByLabelText("Email addresses"),
      "Ana@Example.com, ben@example.com{enter}ana@example.com",
    );
    await userEvent.type(screen.getByLabelText("Note (optional)"), "Week 2");
    await press("Invite");
    const dialog = screen.getByRole("dialog", { name: "Invite 2 people?" });
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["ana@example.com", "ben@example.com"]);
    expect(fetch).not.toHaveBeenCalled();

    answers(Response.json({ invited: ["ana@example.com"], already: ["ben@example.com"] }));
    await confirm("Invite");
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(asked()).toEqual([
      [
        "POST",
        "/api/admin/invites",
        { emails: ["ana@example.com", "ben@example.com"], note: "Week 2" },
      ],
    ]);
    expect(said()).toBe(
      "Invited ana@example.com. They can use HeyPay now. Already on the list: ben@example.com.",
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Email addresses")).toHaveValue("");
  });

  it("names an entry that is not an address, keeps what was typed and sends nothing", async () => {
    show();
    const box = screen.getByLabelText("Email addresses");
    await userEvent.type(box, "ana@example.com ben@");
    await press("Invite");
    expect(box).toHaveAccessibleDescription(/Not an email address: ben@/);
    expect(box).toHaveFocus();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await userEvent.type(box, "example.com");
    expect(box).not.toHaveAccessibleDescription(/Not an email/);
  });

  it("asks for an address when there is none", async () => {
    show();
    await press("Invite");
    expect(screen.getByLabelText("Email addresses")).toHaveAccessibleDescription(
      /Enter at least one/,
    );
  });
});

describe("a change that wants a recent sign-in", () => {
  it.each([
    ["is over 10 minutes old", signInAgain()],
    ["has ended", refusal(401, "UNAUTHORIZED", "Authentication required.")],
  ])("asks for the password when it %s, then makes the change", async (_, refused) => {
    show(item({}));
    await press("Remove ana@example.com");
    answers(refused);
    await confirm("Remove");

    const password = await screen.findByLabelText("Password");
    expect(password).toHaveFocus();
    answers(refusal(401, "UNAUTHORIZED", "Invalid email, username or password"));
    await userEvent.type(password, "wrong{enter}");
    expect(await screen.findByText("That password is not right.")).toBeInTheDocument();

    answers(Response.json({ user: {} }), new Response(null, { status: 204 }));
    await userEvent.keyboard("right"); // over the wrong one, which is still selected
    await confirm("Sign in");
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const remove = ["POST", "/api/admin/invites/i1/remove", undefined];
    expect(asked()).toEqual([
      remove,
      ["POST", "/api/auth/login", { username: "root", password: "wrong" }],
      ["POST", "/api/auth/login", { username: "root", password: "right" }],
      remove,
    ]);
    expect(said()).toBe("ana@example.com is removed.");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("changes nothing when the admin cancels the sign-in", async () => {
    show(item({}));
    await press("Remove ana@example.com");
    answers(signInAgain());
    await confirm("Remove");
    await screen.findByLabelText("Password");
    await confirm("Cancel");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("the list", () => {
  it("says for each person where they stand, who did it and when", () => {
    show(
      item({ note: "Week 2 tester" }),
      item({
        email: "ben@example.com",
        status: "JOINED",
        invitedBy: null,
        account: { username: "ben_c", role: "MERCHANT" },
      }),
      item({ email: "cara@example.com", status: "EXPIRED" }),
      item({
        email: "dan@example.com",
        status: "REMOVED",
        removedBy: "root2",
        removedAt: new Date("2026-12-28T04:00:00Z"),
      }),
    );
    const rows = within(screen.getByRole("list", { name: "Invites" })).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent(/Waiting.*No account yet, invite ends Jan 26, 2027/);
    expect(rows[0]).toHaveTextContent("Invited Dec 27, 2026 by root · Week 2 tester");
    expect(rows[1]).toHaveTextContent(/Joined.*Merchant account: ben_c/);
    expect(rows[1]).toHaveTextContent("Invited Dec 27, 2026, from the old list");
    expect(rows[2]).toHaveTextContent(/Expired.*invite ended Jan 26, 2027/);
    expect(rows[3]).toHaveTextContent("Removed Dec 28, 2026 by root2");
    expect(
      rows.map((row) =>
        within(row)
          .getAllByRole("button")
          .map((b) => b.textContent),
      ),
    ).toEqual([["Remove"], ["Remove"], ["Renew", "Delete"], ["Invite again"]]);
  });

  it("finds people by email, note or username", async () => {
    show(
      item({ note: "Week 2 tester" }),
      item({ email: "ben@example.com", account: { username: "shopkeeper", role: "MERCHANT" } }),
    );
    const search = screen.getByRole("searchbox", { name: "Search invites" });
    const found = () =>
      screen.queryAllByRole("button", { name: /^Remove/ }).map((b) => b.getAttribute("aria-label"));
    for (const [text, expected] of [
      ["ANA@", ["Remove ana@example.com"]],
      ["week 2", ["Remove ana@example.com"]],
      ["shopkeeper", ["Remove ben@example.com"]],
      ["nobody", []],
    ] as const) {
      await userEvent.clear(search);
      await userEvent.type(search, text);
      expect(found()).toEqual(expected);
    }
    expect(screen.getByText("No invite matches that.")).toBeInTheDocument();
  });

  it.each([
    ["PAYER", /payment already under way still finishes.*Money left in their HeyPay wallet/],
    ["MERCHANT", /API keys stop working.*can still pay the shop until you suspend it/],
    [null, /no longer sign up with this address/],
  ] as const)("says before removing a %s what it does to them", async (role, text) => {
    show(item({ status: "JOINED", account: role && { username: "ana", role } }));
    await press("Remove ana@example.com");
    expect(screen.getByRole("dialog")).toHaveTextContent(text);
    expect(screen.getByRole("dialog")).toHaveTextContent("ana@example.com");
    await confirm("Cancel");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("renews an invite that ended, and keeps what is typed in the form", async () => {
    show(item({ status: "EXPIRED" }));
    await userEvent.type(screen.getByLabelText("Email addresses"), "ben@");
    await press("Renew ana@example.com");
    answers(Response.json({ invited: ["ana@example.com"], already: [] }));
    await confirm("Invite");
    await waitFor(() => expect(said()).toMatch(/^Invited ana@example\.com/));
    expect(asked()).toEqual([["POST", "/api/admin/invites", { emails: ["ana@example.com"] }]]);
    expect(screen.getByLabelText("Email addresses")).toHaveValue("ben@");
  });

  it("says why a change was refused, and loads the list again", async () => {
    show(item({ status: "EXPIRED" }));

    await press("Delete ana@example.com");
    answers(refusal(409, "CONFLICT", "Only an invite that ended…"));
    await confirm("Delete");
    await waitFor(() => expect(said()).toBe("Only an invite that ended…"));
    expect(asked()).toEqual([["DELETE", "/api/admin/invites/i1", undefined]]);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("says so when the server cannot be reached", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    show(item({}));
    await press("Remove ana@example.com");
    await confirm("Remove");
    await waitFor(() => expect(said()).toMatch(/^That did not work/));
    expect(refresh).not.toHaveBeenCalled();
  });
});

it("asks its questions inside the page, where PostHog is told not to look", async () => {
  const { container } = show(item({}));
  await press("Remove ana@example.com");
  expect(container).toContainElement(screen.getByRole("dialog"));
  answers(signInAgain());
  await confirm("Remove");
  await screen.findByLabelText("Password");
  expect(container).toContainElement(screen.getByRole("dialog"));
});
