import { redirect } from "next/navigation";
import { getSessionUser } from "@/server/auth/sessions";
import { ChangePasswordForm } from "@/components/admin/ChangePasswordForm";
import { AuthShell } from "@/components/auth/AuthShell";
import { LogoutButton } from "@/components/auth/LogoutButton";

// Deliberately outside the (admin) route group: that layout redirects here whenever the
// force-change gate is unsatisfied, so inheriting it would redirect this page to itself.
// Auth is re-checked here because the layout's checks do not apply.
export default async function AdminPasswordPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.role !== "ADMIN") redirect("/403");

  return (
    <AuthShell title="Change your password">
      <p className="text-body-md text-on-surface-variant">
        Set a new password for{" "}
        <span className="font-mono text-mono-data text-on-surface">{user.username}</span> before
        using the admin console.
      </p>
      <ChangePasswordForm />
      <LogoutButton className="min-h-11 rounded-lg text-center text-body-md text-error">
        Log out
      </LogoutButton>
    </AuthShell>
  );
}
