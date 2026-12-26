import { InviteList } from "@/components/admin/InviteList";
import { INVITE_DAYS } from "@/lib/invites";
import { requireAdmin } from "@/server/admin/gate";
import { listInvites } from "@/server/admin/invites";
import { pilotInviteOnly } from "@/server/auth/pilot";

export const dynamic = "force-dynamic";

export default async function AdminInvitesPage() {
  const admin = await requireAdmin();
  return (
    // ph-no-capture: PostHog would otherwise send the text of whatever is clicked,
    // and here that is somebody's address.
    <section aria-labelledby="admin-invites-heading" className="ph-no-capture">
      <h1
        id="admin-invites-heading"
        className="font-display text-headline-lg-mobile text-on-surface lg:text-headline-lg"
      >
        Invites
      </h1>
      <p className="mt-stack-sm text-body-md text-on-surface-variant">
        {pilotInviteOnly()
          ? "Only admins and the people on this list can use HeyPay."
          : "HeyPay is open to everyone right now, so this list is not used. PILOT_INVITE_ONLY in the server settings turns it on."}{" "}
        An invite ends after {INVITE_DAYS} days if no account is made with it.
      </p>
      <InviteList invites={await listInvites()} admin={admin.username} />
    </section>
  );
}
