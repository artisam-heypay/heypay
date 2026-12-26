// src/lib/invites.ts
//
// What an invite to the pilot is worth. The check that lets people in
// (server/auth/pilot.ts) and the admin's Invites page both ask here, so the page
// cannot call someone invited whom the check refuses.

/** How long an invite waits for the person to make an account. */
export const INVITE_DAYS = 30;

/** How many people can be invited at once. */
export const MAX_INVITES = 50;

export function inviteExpiry(invitedAt: Date): Date {
  return new Date(invitedAt.getTime() + INVITE_DAYS * 24 * 60 * 60 * 1000);
}

/** Only WAITING and JOINED let the person in. */
export type InviteStatus = "WAITING" | "JOINED" | "EXPIRED" | "REMOVED";

/** Worked out each time and never stored, so nothing has to run for an invite to end. */
export function inviteStatus(
  invite: { removedAt: Date | null; expiresAt: Date },
  hasAccount: boolean,
): InviteStatus {
  if (invite.removedAt) return "REMOVED";
  if (hasAccount) return "JOINED";
  return invite.expiresAt > new Date() ? "WAITING" : "EXPIRED";
}
