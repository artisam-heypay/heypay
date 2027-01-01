"use client";
import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { logoutAction } from "@/app/(auth)/actions";
import { resetAnalytics } from "@/components/analytics/PostHogProvider";

type Props = { className?: string; children: ReactNode };

function LogoutSubmit({ className, children }: Props) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={pending} aria-busy={pending}>
      {pending ? "Logging out…" : children}
    </button>
  );
}

// Logout must be a POST: anchors to a GET /logout get prefetched by browsers and
// extensions (cookies included), silently destroying the session. The form uses
// display:contents so the button styles exactly like the anchor it replaces.
export function LogoutButton(props: Props) {
  return (
    <form action={logoutAction} onSubmit={resetAnalytics} className="contents">
      <LogoutSubmit {...props} />
    </form>
  );
}
