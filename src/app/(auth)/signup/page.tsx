import type { Metadata } from "next";
import { authNotice } from "@/lib/auth-notices";
import { pilotInviteOnly } from "@/server/auth/pilot";
import { googleEnabled } from "@/server/auth/google";
import { emailEnabled } from "@/server/email/send";
import { inLanternFrame } from "@/server/wallet/lantern-frame";
import { SignupForm } from "@/components/auth/SignupForm";

export const metadata: Metadata = { title: "Create account" };

type Props = { searchParams: Promise<{ error?: string | string[] }> };

export default async function SignupPage({ searchParams }: Props) {
  const { error } = await searchParams;
  // Google won't show its sign-in inside another site's frame, so not in Lantern's.
  const google = googleEnabled() && !(await inLanternFrame());
  return (
    <SignupForm
      googleEnabled={google}
      inviteOnly={pilotInviteOnly()}
      emailEnabled={emailEnabled()}
      notice={authNotice(error)}
    />
  );
}
