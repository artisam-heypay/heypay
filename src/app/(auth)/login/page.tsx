import type { Metadata } from "next";
import { authNotice } from "@/lib/auth-notices";
import { pilotInviteOnly } from "@/server/auth/pilot";
import { googleEnabled } from "@/server/auth/google";
import { inLanternFrame } from "@/server/wallet/lantern-frame";
import { LoginForm } from "@/components/auth/LoginForm";

export const metadata: Metadata = { title: "Sign in" };

type Props = { searchParams: Promise<{ error?: string | string[] }> };

export default async function LoginPage({ searchParams }: Props) {
  const { error } = await searchParams;
  // Google won't show its sign-in inside another site's frame, so not in Lantern's.
  const google = googleEnabled() && !(await inLanternFrame());
  return (
    <LoginForm googleEnabled={google} inviteOnly={pilotInviteOnly()} notice={authNotice(error)} />
  );
}
