// src/server/auth/pilot.ts
//
// The mainnet pilot is open to invited people only. This says who is invited.
// It is asked when an account is created, when someone signs in, and each time a
// session is read, so taking an email off the list also ends that person's
// access to an account they are already signed in to.
import "server-only";
import type { Role } from "@/generated/prisma/client";
import { forbidden } from "@/lib/errors";
import { isMainnet } from "@/server/stellar/horizon";
import { PILOT_NOT_INVITED } from "@/lib/auth-notices";

const clean = (value: string | undefined): string =>
  (value ?? "").trim().replace(/^["']+|["']+$/g, "");

/**
 * Whether only invited people get in. Unset, it is on for Stellar mainnet and
 * off elsewhere. Only an exact "false" turns it off once it is set, so a typo
 * keeps the public out rather than letting them in.
 */
export function pilotInviteOnly(): boolean {
  const flag = clean(process.env.PILOT_INVITE_ONLY).toLowerCase();
  return flag === "" ? isMainnet() : flag !== "false";
}

function invitedEmails(): Set<string> {
  return new Set(
    clean(process.env.PILOT_ALLOWED_EMAILS)
      .split(/[\s,;]+/)
      .map((email) => email.toLowerCase())
      .filter(Boolean),
  );
}

/**
 * Whether this person may use HeyPay. Admins always may: they are seeded, never
 * signed up. Anyone else needs an email on the list, so an account without one
 * is refused while the pilot is invite-only.
 */
export function pilotAdmits(person: { email: string | null; role?: Role }): boolean {
  if (!pilotInviteOnly() || person.role === "ADMIN") return true;
  return person.email !== null && invitedEmails().has(person.email.trim().toLowerCase());
}

export function assertPilotAdmits(person: { email: string | null; role?: Role }): void {
  if (!pilotAdmits(person)) throw forbidden(PILOT_NOT_INVITED);
}
