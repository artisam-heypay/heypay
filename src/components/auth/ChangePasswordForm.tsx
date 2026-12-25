"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { GoogleButton } from "@/components/auth/GoogleButton";
import { Card, Icon } from "@/components/ui";
import type { PasswordProof } from "@/server/auth/password-proof";

const MIN_LEN = 8;

/**
 * Changes the password, or sets the first one of an account made with Google.
 * `proof` is what the server still wants to see first.
 */
export function ChangePasswordForm({
  proof,
  notice = null,
  className,
}: {
  proof: PasswordProof;
  /** Why a trip to Google to confirm did not work out. */
  notice?: string | null;
  className?: string;
}) {
  const router = useRouter();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(notice);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hasPassword = proof === "password";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (next.length < MIN_LEN) {
      setError(`New password must be at least ${MIN_LEN} characters.`);
      return;
    }
    if (next !== confirm) {
      setError("New password and confirmation do not match.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "content-type": "application/json", origin: window.location.origin },
        body: JSON.stringify({
          ...(hasPassword && { currentPassword: current }),
          newPassword: next,
        }),
      });
      if (res.status === 204) {
        setSuccess(
          hasPassword
            ? "Password updated."
            : "Password set. You can now also sign in with your email or username.",
        );
        setCurrent("");
        setNext("");
        setConfirm("");
        if (!hasPassword) router.refresh(); // from now on the page asks for this one
        return;
      }
      const body = (await res.json().catch(() => null)) as {
        error?: { code?: string; message?: string };
      } | null;
      setError(body?.error?.message ?? "Could not update password.");
      if (body?.error?.code === "CONFIRM_WITH_GOOGLE") router.refresh();
    } catch {
      setError("Network error.");
    } finally {
      setBusy(false);
    }
  }

  const messages = (
    <>
      {error && (
        <p role="alert" aria-live="polite" className="text-body-sm text-error">
          {error}
        </p>
      )}
      {success && (
        <p aria-live="polite" className="text-body-sm text-primary">
          {success}
        </p>
      )}
    </>
  );

  return (
    <Card as="section" className={className}>
      <h2 id="password" className="scroll-mt-24 font-display text-headline-md">
        {hasPassword ? "Change Password" : "Set a password"}
      </h2>
      {!hasPassword && (
        <p className="mt-stack-sm text-body-sm text-on-surface-variant">
          You sign in with Google, so this account has no password yet. Set one to also sign in with
          your email or username.
        </p>
      )}
      {proof === "google" ? (
        <div className="mt-stack-md flex flex-col gap-stack-md">
          <p className="text-body-md">First, confirm it&apos;s you.</p>
          {messages}
          <GoogleButton confirm />
        </div>
      ) : (
        <form onSubmit={submit} className="mt-stack-md flex flex-col gap-stack-md">
          {hasPassword && (
            <Field
              id="current-password"
              label="Current password"
              autoComplete="current-password"
              value={current}
              onChange={setCurrent}
            />
          )}
          <Field
            id="new-password"
            label="New password"
            autoComplete="new-password"
            value={next}
            onChange={setNext}
          />
          <Field
            id="confirm-password"
            label="Confirm new password"
            autoComplete="new-password"
            value={confirm}
            onChange={setConfirm}
          />
          <p className="text-body-sm text-on-surface-variant">At least {MIN_LEN} characters.</p>
          {messages}
          <button
            type="submit"
            aria-busy={busy || undefined}
            disabled={busy}
            className="inline-flex min-h-11 items-center justify-center gap-stack-sm rounded-full bg-primary px-stack-lg py-4 font-display font-bold text-on-primary disabled:opacity-60"
          >
            {hasPassword ? "Update password" : "Set password"}
            <Icon name="lock" />
          </button>
        </form>
      )}
    </Card>
  );
}

function Field({
  id,
  label,
  value,
  onChange,
  autoComplete,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
}) {
  return (
    <div className="flex flex-col gap-stack-sm">
      <label htmlFor={id} className="text-body-sm text-on-surface-variant">
        {label}
      </label>
      <input
        id={id}
        type="password"
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-11 rounded-lg border border-outline-variant bg-surface-container-lowest px-stack-md py-3"
      />
    </div>
  );
}
