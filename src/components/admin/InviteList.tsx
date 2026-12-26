"use client";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { InviteItem } from "@/server/admin/invites";
import { SIGN_IN_AGAIN } from "@/lib/auth-notices";
import { formatDay } from "@/lib/dates";
import { MAX_INVITES, type InviteStatus } from "@/lib/invites";
import { readEmails } from "@/lib/schemas/email";
import { ConfirmDialog } from "./ConfirmDialog";
import { SignInAgainDialog } from "./SignInAgainDialog";
import { StatBadge } from "./StatBadge";

type Change =
  /** The note is there when this was typed in the form, and not when it came from a row. */
  | { kind: "invite"; emails: string[]; note?: string }
  | { kind: "remove"; invite: InviteItem }
  | { kind: "delete"; invite: InviteItem };

const BADGE: Record<
  InviteStatus,
  { tone: "settled" | "pending" | "error" | "neutral"; label: string }
> = {
  JOINED: { tone: "settled", label: "Joined" },
  WAITING: { tone: "pending", label: "Waiting" },
  EXPIRED: { tone: "neutral", label: "Expired" },
  REMOVED: { tone: "error", label: "Removed" },
};

/** What removing this person does, for the question asked before it. */
function afterRemoving({ account }: InviteItem): string {
  if (account?.role === "PAYER") {
    return "They are signed out on their next click. A payment already under way still finishes. Money left in their HeyPay wallet stays there, and they cannot reach it until you invite them again.";
  }
  if (account?.role === "MERCHANT") {
    return "They are signed out on their next click and their API keys stop working. Payers can still pay the shop until you suspend it on the Merchants page.";
  }
  return "They can no longer sign up with this address.";
}

function question(change: Change) {
  if (change.kind === "invite") {
    const { length } = change.emails;
    return {
      title: length === 1 ? "Invite this person?" : `Invite ${length} people?`,
      body: "Check every letter. A typo lets a stranger in.",
      confirmLabel: "Invite",
      emails: change.emails,
    };
  }
  const { email } = change.invite;
  return change.kind === "remove"
    ? {
        title: "Remove this person?",
        body: afterRemoving(change.invite),
        confirmLabel: "Remove",
        tone: "error" as const,
        emails: [email],
      }
    : {
        title: "Delete this invite?",
        body: "It ended without being used. The address is erased, and you can still invite it again.",
        confirmLabel: "Delete",
        tone: "error" as const,
        emails: [email],
      };
}

function send(change: Change): Promise<Response> {
  if (change.kind === "invite") {
    return fetch("/api/admin/invites", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ emails: change.emails, note: change.note }),
    });
  }
  const path = `/api/admin/invites/${change.invite.id}`;
  return change.kind === "remove"
    ? fetch(`${path}/remove`, { method: "POST", credentials: "same-origin" })
    : fetch(path, { method: "DELETE", credentials: "same-origin" });
}

/** What the change did, once the server has made it. */
async function outcome(change: Change, res: Response): Promise<string> {
  if (change.kind === "remove") return `${change.invite.email} is removed.`;
  if (change.kind === "delete") return `${change.invite.email} is deleted.`;
  const { invited, already } = (await res.json()) as { invited: string[]; already: string[] };
  return [
    invited.length > 0 && `Invited ${invited.join(", ")}. They can use HeyPay now.`,
    already.length > 0 && `Already on the list: ${already.join(", ")}.`,
  ]
    .filter(Boolean)
    .join(" ");
}

export function InviteList({ invites, admin }: { invites: InviteItem[]; admin: string }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const addresses = useRef<HTMLTextAreaElement>(null);
  const result = useRef<HTMLParagraphElement>(null);
  const [asking, setAsking] = useState<Change | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ failed: boolean; text: string } | null>(null);
  const [search, setSearch] = useState("");
  const [pending, start] = useTransition();

  // The list can be long and the row is then far from the result. This brings the
  // result on screen, and has a screen reader read it.
  useEffect(() => {
    if (notice) result.current?.focus();
  }, [notice]);

  function review(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const { emails, invalid } = readEmails(String(data.get("emails")));
    const problem =
      invalid.length > 0
        ? `Not an email address: ${invalid.join(", ")}`
        : emails.length === 0
          ? "Enter at least one email address."
          : emails.length > MAX_INVITES
            ? `That is ${emails.length} people. Invite up to ${MAX_INVITES} at once.`
            : null;
    setUnreadable(problem);
    if (problem) return addresses.current?.focus();
    setAsking({ kind: "invite", emails, note: String(data.get("note")) });
  }

  function make(change: Change) {
    setNotice(null);
    setSigningIn(false);
    start(async () => {
      const res = await send(change).catch(() => null);
      if (res?.ok) {
        setNotice({ failed: false, text: await outcome(change, res) });
        if (change.kind === "invite" && change.note !== undefined) form.current?.reset();
      } else {
        const refused = (await res?.json().catch(() => null)) as {
          error?: { code?: string; message?: string };
        } | null;
        // The change is kept, and made once they have signed in.
        if (res?.status === 401 || refused?.error?.code === SIGN_IN_AGAIN) {
          return setSigningIn(true);
        }
        const text = refused?.error?.message ?? "That did not work. Please try again.";
        setNotice({ failed: true, text });
      }
      // After a refusal too: another admin may have changed the list in the meantime.
      if (res) router.refresh();
      setAsking(null);
    });
  }

  const wanted = search.trim().toLowerCase();
  const shown = invites.filter(({ email, note, account }) =>
    [email, note, account?.username].some((text) => text?.toLowerCase().includes(wanted)),
  );
  const asked = asking && question(asking);

  return (
    <>
      <form
        ref={form}
        onSubmit={review}
        noValidate
        aria-labelledby="invite-heading"
        className="tonal-card mt-stack-lg rounded-lg p-stack-lg"
      >
        <h2 id="invite-heading" className="font-display text-headline-md text-on-surface">
          Invite people
        </h2>
        <label htmlFor="invite-emails" className="mt-stack-md block text-body-md text-on-surface">
          Email addresses
        </label>
        <p id="invite-emails-hint" className="text-body-sm text-on-surface-variant">
          One, or several with a comma or a new line between them.
        </p>
        <textarea
          ref={addresses}
          id="invite-emails"
          name="emails"
          rows={3}
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={unreadable ? true : undefined}
          aria-describedby={`invite-emails-hint${unreadable ? " invite-emails-error" : ""}`}
          onChange={() => setUnreadable(null)}
          className="mt-stack-sm w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-stack-md py-2 text-body-md text-on-surface focus:border-focus focus:outline-none focus:ring-2 focus:ring-focus"
        />
        {unreadable ? (
          <p id="invite-emails-error" className="break-words text-body-sm text-error">
            {unreadable}
          </p>
        ) : null}
        <label htmlFor="invite-note" className="mt-stack-md block text-body-md text-on-surface">
          Note (optional)
        </label>
        <p id="invite-note-hint" className="text-body-sm text-on-surface-variant">
          For the team only, such as Week 2 tester.
        </p>
        <input
          id="invite-note"
          name="note"
          maxLength={100}
          autoComplete="off"
          aria-describedby="invite-note-hint"
          className="mt-stack-sm w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-stack-md py-2 text-body-md text-on-surface focus:border-focus focus:outline-none focus:ring-2 focus:ring-focus"
        />
        <button
          type="submit"
          className="mt-stack-md min-h-11 rounded-lg bg-primary px-stack-lg py-2 text-body-md text-on-primary"
        >
          Invite
        </button>
      </form>

      <p
        ref={result}
        tabIndex={-1}
        className={`mt-stack-md break-words text-body-md focus:outline-none ${notice?.failed ? "text-error" : "text-on-surface"}`}
      >
        {notice?.text}
      </p>

      <search>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search email, note or username"
          aria-label="Search invites"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="mt-stack-md w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-stack-md py-2 text-body-md"
        />
      </search>

      <ul aria-label="Invites" className="tonal-card mt-stack-md rounded-lg">
        {shown.map((invite) => (
          <InviteRow key={invite.id} invite={invite} ask={setAsking} />
        ))}
        {shown.length === 0 ? (
          <li className="px-stack-md py-stack-lg text-center text-body-md text-on-surface-variant">
            {invites.length === 0 ? "Nobody is invited yet." : "No invite matches that."}
          </li>
        ) : null}
      </ul>

      {asking && asked && !signingIn ? (
        <ConfirmDialog
          open
          title={asked.title}
          body={asked.body}
          confirmLabel={asked.confirmLabel}
          tone={asked.tone}
          pending={pending}
          onCancel={() => setAsking(null)}
          onConfirm={() => make(asking)}
        >
          <ul className="mt-stack-md max-h-48 overflow-y-auto rounded-lg bg-surface-container-low px-stack-md py-stack-sm">
            {asked.emails.map((email) => (
              <li key={email} className="break-all font-mono text-mono-data text-on-surface">
                {email}
              </li>
            ))}
          </ul>
        </ConfirmDialog>
      ) : null}
      {asking && signingIn ? (
        <SignInAgainDialog
          username={admin}
          onSignedIn={() => make(asking)}
          onCancel={() => {
            setSigningIn(false);
            setAsking(null);
          }}
        />
      ) : null}
    </>
  );
}

function InviteRow({ invite, ask }: { invite: InviteItem; ask: (change: Change) => void }) {
  const { email, status, account } = invite;
  const { tone, label } = BADGE[status];
  const listed = status === "WAITING" || status === "JOINED";
  return (
    <li className="flex flex-col gap-stack-sm border-t border-outline-variant px-stack-md py-stack-md first:border-t-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-stack-sm">
          <span className="break-all text-body-md text-on-surface">{email}</span>
          <StatBadge tone={tone}>{label}</StatBadge>
        </p>
        <p className="mt-1 text-body-sm text-on-surface-variant">
          {account
            ? `${account.role === "MERCHANT" ? "Merchant" : account.role === "PAYER" ? "Payer" : "Admin"} account: ${account.username}`
            : "No account yet"}
          {status === "WAITING" ? `, invite ends ${formatDay(invite.expiresAt)}` : null}
          {status === "EXPIRED" ? `, invite ended ${formatDay(invite.expiresAt)}` : null}
        </p>
        <p className="break-words text-body-sm text-on-surface-variant">
          Invited {formatDay(invite.invitedAt)}
          {invite.invitedBy ? ` by ${invite.invitedBy}` : ", from the old list"}
          {invite.note ? ` · ${invite.note}` : null}
        </p>
        {invite.removedAt ? (
          <p className="text-body-sm text-on-surface-variant">
            Removed {formatDay(invite.removedAt)}
            {invite.removedBy ? ` by ${invite.removedBy}` : null}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 gap-stack-sm">
        {listed ? (
          <RowButton tone="error" about={email} onClick={() => ask({ kind: "remove", invite })}>
            Remove
          </RowButton>
        ) : (
          <RowButton about={email} onClick={() => ask({ kind: "invite", emails: [email] })}>
            {status === "EXPIRED" ? "Renew" : "Invite again"}
          </RowButton>
        )}
        {status === "EXPIRED" ? (
          <RowButton tone="error" about={email} onClick={() => ask({ kind: "delete", invite })}>
            Delete
          </RowButton>
        ) : null}
      </div>
    </li>
  );
}

function RowButton({
  tone = "primary",
  about,
  onClick,
  children,
}: {
  tone?: "primary" | "error";
  about: string;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${children} ${about}`}
      className={`min-h-11 rounded-lg px-stack-md py-2 text-label-md uppercase ${
        tone === "error"
          ? "bg-error/10 text-error hover:bg-error/20"
          : "bg-primary/10 text-primary hover:bg-primary/20"
      }`}
    >
      {children}
    </button>
  );
}
