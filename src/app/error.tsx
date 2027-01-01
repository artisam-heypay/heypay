"use client";
import { useEffect } from "react";
import Link from "next/link";
import { captureClientException } from "@/components/analytics/PostHogProvider";
import { BrandLockup, Button, Icon } from "@/components/ui";
import { SUPPORT_HREF } from "@/lib/support";

// Any page that throws while rendering lands here. The error goes to PostHog
// error tracking; the user sees a retry, a way home, and a real support link.
export default function ErrorPage({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  useEffect(() => {
    captureClientException(error);
  }, [error]);

  return (
    <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center gap-stack-lg p-margin-mobile">
      <Link href="/" className="inline-flex min-h-11 items-center self-start rounded-lg">
        <BrandLockup />
      </Link>
      <div className="tonal-card flex flex-col gap-stack-md rounded-xl p-margin-mobile lg:p-margin-desktop">
        <Icon name="error" className="text-5xl text-error" />
        <h1 className="font-display text-headline-lg-mobile lg:text-headline-lg">
          Something went wrong
        </h1>
        <p className="text-body-md text-on-surface-variant">
          This page hit an error and we have been notified. Try again, or go back home.
        </p>
        <div className="mt-stack-sm flex flex-wrap items-center gap-stack-md">
          <Button type="button" size="md" onClick={() => retry()}>
            Try again
          </Button>
          <Link
            href="/"
            className="inline-flex min-h-11 items-center rounded-full border-2 border-primary px-stack-md py-2 font-display text-body-md font-bold text-primary-ink hover:bg-primary/5"
          >
            Go to home
          </Link>
        </div>
        <a
          href={SUPPORT_HREF}
          className="inline-flex min-h-11 items-center gap-stack-sm self-start rounded-lg text-body-sm font-medium text-primary-ink underline"
        >
          <Icon name="support_agent" className="text-xl" />
          Contact support
        </a>
      </div>
    </main>
  );
}
