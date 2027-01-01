import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/server/auth/sessions";
import { adminMustChangePassword } from "@/server/admin/gate";
import { AdminSideNav } from "@/components/admin/AdminSideNav";
import { AdminMobileNav } from "@/components/admin/AdminMobileNav";
import { AnalyticsIdentify } from "@/components/analytics/PostHogProvider";
import { analyticsPerson } from "@/server/observability/analytics-person";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.role !== "ADMIN") redirect("/403");
  if (await adminMustChangePassword(user.id)) redirect("/admin/settings/password");
  const person = await analyticsPerson(user.id);

  return (
    <div className="min-h-screen bg-background">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-surface-container-lowest focus:px-stack-md focus:py-2 focus:font-display focus:font-bold focus:text-primary-ink focus:shadow-lg"
      >
        Skip to content
      </a>
      <AnalyticsIdentify userId={user.id} role={user.role} username={user.username} {...person} />
      <AdminSideNav />
      <AdminMobileNav />
      <main
        id="main-content"
        className="px-margin-mobile pb-24 pt-stack-lg lg:ml-64 lg:px-margin-desktop lg:pb-stack-lg"
      >
        <div className="mx-auto max-w-7xl">{children}</div>
      </main>
    </div>
  );
}
