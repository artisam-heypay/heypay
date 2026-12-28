"use client";
import { useActionState } from "react";
import { resendSignupCodeAction, verifySignupAction, type AuthState } from "@/app/(auth)/actions";
import { AuthShell } from "@/components/auth/AuthShell";
import { Button, FloatingInput, Notice } from "@/components/ui";

export function VerifyCodeForm({ email, role }: { email: string; role: "PAYER" | "MERCHANT" }) {
  const [state, verifyAction, verifying] = useActionState<AuthState, FormData>(
    verifySignupAction,
    {},
  );
  const [resent, resendAction, resending] = useActionState<AuthState, FormData>(
    resendSignupCodeAction,
    {},
  );
  return (
    <AuthShell title="Check your email">
      <p className="text-body-md text-on-surface">
        We sent a 6-digit code to <strong className="break-all">{email}</strong>. Enter it to finish
        creating your <strong>{role === "PAYER" ? "Payer" : "Merchant"}</strong> account. The code
        works for 10 minutes.
      </p>
      <form action={verifyAction} className="flex flex-col gap-gutter">
        <FloatingInput
          id="code"
          name="code"
          label="6-digit code"
          autoComplete="one-time-code"
          inputMode="numeric"
          maxLength={6}
          pattern="[0-9]{6}"
          required
        />
        {state.error ? <Notice tone="error">{state.error}</Notice> : null}
        <Button type="submit" longLabel loading={verifying}>
          {verifying ? "Checking…" : "Confirm and create account"}
        </Button>
      </form>
      <form action={resendAction} className="flex flex-col items-center gap-stack-sm">
        <button
          type="submit"
          disabled={resending}
          className="inline-flex min-h-11 items-center rounded-lg px-stack-sm text-body-md font-medium text-primary-ink underline disabled:opacity-60"
        >
          {resending ? "Sending…" : "Send a new code"}
        </button>
        {resent.error ? <Notice tone="error">{resent.error}</Notice> : null}
        {resent.notice ? <Notice tone="ok">{resent.notice}</Notice> : null}
      </form>
      <a
        href="/signup"
        className="inline-flex min-h-11 items-center justify-center rounded-lg text-body-md font-medium text-primary-ink"
      >
        Change my details
      </a>
    </AuthShell>
  );
}
