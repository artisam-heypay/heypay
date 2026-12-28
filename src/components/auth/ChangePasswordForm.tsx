"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { GoogleButton } from "@/components/auth/GoogleButton";
import { Button, Card, Notice, PasswordInput } from "@/components/ui";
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
      {error && <Notice tone="error">{error}</Notice>}
      {success && <Notice tone="ok">{success}</Notice>}
    </>
  );

  return (
    <Card as="section" className={className}>
      <h2 id="password" className="scroll-mt-24 font-display text-headline-md">
        {hasPassword ? "Change password" : "Set a password"}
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
            <PasswordInput
              id="current-password"
              label="Current password"
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          )}
          <div className="flex flex-col gap-stack-sm">
            <PasswordInput
              id="new-password"
              label="New password"
              autoComplete="new-password"
              aria-describedby="new-password-hint"
              value={next}
              onChange={(e) => setNext(e.target.value)}
            />
            <p id="new-password-hint" className="text-body-sm text-on-surface-variant">
              At least {MIN_LEN} characters.
            </p>
          </div>
          <PasswordInput
            id="confirm-password"
            label="Confirm new password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
          {messages}
          <Button type="submit" size="md" loading={busy} trailingIcon="lock">
            {hasPassword ? "Update password" : "Set password"}
          </Button>
        </form>
      )}
    </Card>
  );
}
