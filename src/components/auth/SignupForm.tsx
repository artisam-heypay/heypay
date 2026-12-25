"use client";
import { useActionState, useState } from "react";
import { signupAction, type AuthState } from "@/app/(auth)/actions";
import { FloatingInput } from "@/components/auth/FloatingInput";
import { PilotNotice } from "@/components/auth/PilotNotice";
import { GoogleButton, OrDivider } from "@/components/auth/GoogleButton";

type Role = "PAYER" | "MERCHANT";
const ROLES: { value: Role; label: string; hint: string }[] = [
  { value: "PAYER", label: "Payer", hint: "I want to pay shops" },
  { value: "MERCHANT", label: "Merchant", hint: "I own a shop" },
];

type Props = {
  googleEnabled: boolean;
  /** True while only invited people can use HeyPay. */
  inviteOnly?: boolean;
  /** False when no sign-up code could be emailed; the email fields are then left out. */
  emailEnabled: boolean;
  /** Why a Google sign-in sent the person back here, if it did. */
  notice: string | null;
};

export function SignupForm({ googleEnabled, inviteOnly, emailEnabled, notice }: Props) {
  const [state, formAction, pending] = useActionState<AuthState, FormData>(signupAction, {});
  // The page never picks one: an account with the wrong role is of no use to its
  // owner, and a role somebody else picked is easy to miss. The rest waits for it.
  const [role, setRole] = useState<Role | null>(null);
  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col gap-stack-lg p-margin-mobile">
      <h1 className="text-headline-lg font-display text-primary">Create your HeyPay account</h1>
      {inviteOnly ? <PilotNotice /> : null}
      {googleEnabled || emailEnabled ? (
        // Kept out of the form, which clears itself after a refused sign-up and
        // would take the choice with it. Held still while one is being sent.
        <fieldset disabled={pending} className="grid grid-cols-2 gap-stack-sm">
          <legend className="mb-stack-sm text-label-md uppercase text-on-surface-variant">
            I am a
          </legend>
          {/* radio-card role chooser: has-[:checked] highlights the selected card */}
          {ROLES.map((r) => (
            <label
              key={r.value}
              className="flex cursor-pointer flex-col gap-1 rounded-lg border border-outline-variant p-gutter text-center has-[:checked]:border-primary has-[:checked]:bg-primary-container has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary"
            >
              <input
                type="radio"
                name="role"
                value={r.value}
                checked={role === r.value}
                onChange={() => setRole(r.value)}
                // Tapped before this code had loaded, or put back by the browser's
                // Back button: the card is picked and no change is ever reported.
                ref={(input) => {
                  if (input?.checked && !role) setRole(r.value);
                }}
                className="sr-only"
              />
              <span className="text-body-md font-display">{r.label}</span>
              <span className="text-body-sm text-on-surface-variant">{r.hint}</span>
            </label>
          ))}
          {role ? null : (
            <p className="col-span-2 text-center text-body-sm text-on-surface-variant">
              Choose one to continue.
            </p>
          )}
        </fieldset>
      ) : (
        <p role="alert" className="text-body-sm text-error">
          Sign-up is not available right now. Please try again later.
        </p>
      )}
      {notice && !state.error ? (
        <p role="alert" className="text-body-sm text-error">
          {notice}
        </p>
      ) : null}
      {role ? (
        <form action={formAction} className="flex flex-col gap-gutter">
          <input type="hidden" name="role" value={role} />
          {googleEnabled ? <GoogleButton role={role} /> : null}
          {googleEnabled && emailEnabled ? <OrDivider label="or use your email" /> : null}
          {emailEnabled ? (
            <>
              <FloatingInput
                id="email"
                name="email"
                label="Email"
                type="email"
                autoComplete="email"
                defaultValue={state.typed?.email}
                required
              />
              <div className="flex flex-col gap-stack-sm">
                <FloatingInput
                  id="username"
                  name="username"
                  label="Username"
                  autoComplete="username"
                  defaultValue={state.typed?.username}
                  maxLength={32}
                  pattern="[a-zA-Z0-9_.]{3,32}"
                  required
                />
                <p className="text-body-sm text-on-surface-variant">
                  3 to 32 letters, numbers, dots or underscores. This is the name HeyPay shows.
                </p>
              </div>
              <FloatingInput
                id="password"
                name="password"
                label="Password (at least 8 characters)"
                type="password"
                autoComplete="new-password"
                required
              />
              <p className="text-body-sm text-on-surface-variant">
                We will email you a 6-digit code to confirm the address.
              </p>
            </>
          ) : null}
          {state.error ? (
            <p role="alert" className="text-body-sm text-error">
              {state.error}
              {state.emailFailed && googleEnabled ? " Or continue with Google, above." : null}
            </p>
          ) : null}
          {emailEnabled ? (
            <button
              type="submit"
              disabled={pending}
              className="rounded-full bg-primary py-4 text-headline-md font-display text-on-primary shadow-lg shadow-primary/20 transition hover:brightness-110 active:scale-95 disabled:opacity-60"
            >
              {pending ? "Sending code…" : "Create account"}
            </button>
          ) : null}
        </form>
      ) : null}
      <a
        href="/login"
        className="inline-flex min-h-11 items-center justify-center text-center text-body-sm text-primary"
      >
        I already have an account
      </a>
    </main>
  );
}
