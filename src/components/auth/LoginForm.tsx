"use client";
import { useActionState } from "react";
import { loginAction, type AuthState } from "@/app/(auth)/actions";
import { AuthShell } from "@/components/auth/AuthShell";
import { GoogleButton, OrDivider } from "@/components/auth/GoogleButton";
import { PilotNotice } from "@/components/auth/PilotNotice";
import { Button, FloatingInput, Notice, PasswordInput } from "@/components/ui";
import { SUPPORT_HREF } from "@/lib/support";

type Props = {
  googleEnabled: boolean;
  /** True while only invited people can use HeyPay. */
  inviteOnly?: boolean;
  /** Why a Google sign-in sent the person back here, if it did. */
  notice: string | null;
};

export function LoginForm({ googleEnabled, inviteOnly, notice }: Props) {
  const [state, formAction, pending] = useActionState<AuthState, FormData>(loginAction, {});
  const error = state.error ?? notice;
  return (
    <AuthShell title="Sign in">
      <p className="-mt-stack-sm text-body-md text-on-surface-variant">
        Pay shops from your crypto wallet. The shop gets pesos.
      </p>
      {inviteOnly ? <PilotNotice /> : null}
      {googleEnabled ? (
        <>
          <GoogleButton />
          <OrDivider label="or" />
        </>
      ) : null}
      <form action={formAction} className="flex flex-col gap-gutter">
        <FloatingInput
          id="username"
          name="username"
          label="Email or username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          defaultValue={state.typed?.username}
          required
        />
        <PasswordInput
          id="password"
          name="password"
          label="Password"
          autoComplete="current-password"
          required
        />
        <p className="text-body-sm text-on-surface-variant">
          Forgot your password?{" "}
          {googleEnabled ? "Use Continue with Google with the same email, or " : ""}
          <a href={SUPPORT_HREF} className="font-medium text-primary-ink underline">
            message support
          </a>
          .
        </p>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <Button type="submit" loading={pending}>
          {pending ? "Signing in…" : "Sign in"}
        </Button>
      </form>
      <a
        href="/signup"
        className="inline-flex min-h-11 items-center justify-center rounded-lg text-body-md font-medium text-primary-ink"
      >
        Create an account
      </a>
    </AuthShell>
  );
}
