import { redirect } from "next/navigation";
import { pendingSignup } from "@/server/auth/signup";
import { VerifyCodeForm } from "@/components/auth/VerifyCodeForm";

// Step two of email sign-up. Only reachable with a sign-up in progress in this
// browser; anyone else is sent back to step one.
export default async function VerifySignupPage() {
  const pending = await pendingSignup();
  if (!pending) redirect("/signup");
  return <VerifyCodeForm email={pending.email} role={pending.role} />;
}
