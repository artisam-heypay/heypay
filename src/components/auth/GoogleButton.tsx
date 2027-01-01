// "Continue with Google". A plain link, not a form or next/link: the CSP's
// `form-action 'self'` would block a form that ends at accounts.google.com, and
// a prefetched link would start a sign-in nobody asked for.
export function GoogleButton({
  role,
  confirm,
  returnTo,
}: {
  role?: "PAYER" | "MERCHANT";
  /** Already signed in, and showing it's them again. */
  confirm?: boolean;
  /** Fixed page to return to after confirming; omit for the settings password section. */
  returnTo?: "/payer/send";
}) {
  const query = confirm
    ? `?confirm=1${returnTo ? `&returnTo=${encodeURIComponent(returnTo)}` : ""}`
    : role
      ? `?role=${role}`
      : "";
  const href = `/api/auth/google/start${query}`;
  return (
    <a
      href={href}
      className="inline-flex min-h-11 items-center justify-center gap-stack-sm rounded-full border-2 border-primary px-stack-lg py-3 font-display font-bold text-primary-ink hover:bg-primary/5"
    >
      <svg aria-hidden="true" viewBox="0 0 18 18" className="h-5 w-5">
        <path
          fill="#4285F4"
          d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"
        />
        <path
          fill="#34A853"
          d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.33-1.58-5.04-3.71H.96v2.33A9 9 0 0 0 9 18z"
        />
        <path
          fill="#FBBC05"
          d="M3.96 10.71a5.41 5.41 0 0 1 0-3.42V4.96H.96a9 9 0 0 0 0 8.08l3-2.33z"
        />
        <path
          fill="#EA4335"
          d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.96l3 2.33C4.67 5.16 6.66 3.58 9 3.58z"
        />
      </svg>
      Continue with Google
    </a>
  );
}

export function OrDivider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-stack-sm text-label-md text-on-surface-variant">
      <span className="h-px flex-1 bg-outline-variant" />
      {label}
      <span className="h-px flex-1 bg-outline-variant" />
    </div>
  );
}
