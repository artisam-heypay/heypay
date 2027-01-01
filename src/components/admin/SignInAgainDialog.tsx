"use client";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { FloatingInput } from "@/components/ui";
import { ConfirmDialog } from "./ConfirmDialog";

/**
 * Asks an admin for their password before a change that wants a recent sign-in
 * (server/admin/gate.ts). It is an ordinary sign-in, with the same limits.
 */
export function SignInAgainDialog({
  username,
  onSignedIn,
  onCancel,
}: {
  username: string;
  onSignedIn: () => void;
  onCancel: () => void;
}) {
  const password = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  // The dialog puts the focus on its button; here there is something to type first.
  useEffect(() => password.current?.focus(), []);

  function signIn(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    start(async () => {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password: password.current?.value }),
      }).catch(() => null);
      if (res?.ok) return onSignedIn();
      const refused = (await res?.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      // Said for this form: only the password was typed here.
      setError(
        res?.status === 401
          ? "That password is not right."
          : (refused?.error?.message ?? "Could not sign you in. Please try again."),
      );
      password.current?.focus();
      password.current?.select();
    });
  }

  return (
    <form onSubmit={signIn}>
      <ConfirmDialog
        open
        title="Sign in again"
        body="You signed in more than 10 minutes ago. Enter your password to make this change."
        confirmLabel="Sign in"
        pending={pending}
        onCancel={onCancel}
      >
        <div className="mt-stack-md">
          {/* Tells a password manager whose password to fill in. */}
          <input
            type="text"
            name="username"
            autoComplete="username"
            value={username}
            readOnly
            hidden
          />
          <FloatingInput
            ref={password}
            id="sign-in-again-password"
            name="password"
            label="Password"
            type="password"
            autoComplete="current-password"
            required
            error={error}
          />
        </div>
      </ConfirmDialog>
    </form>
  );
}
