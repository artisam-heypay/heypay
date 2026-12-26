// src/server/auth/pilot.ts
//
// The mainnet pilot is open to invited people only. This says who is invited.
// It is asked when an account is created, when someone signs in, and each time a
// session is read, so removing an invite also ends that person's access to an
// account they are already signed in to. The exception is a payer with a payment
// still under way: they keep access until it is settled or refunded, because
// taking the crypto back from the escrow is theirs to do. They cannot start
// another payment (payments/pilot-limits.ts).
//
// The list is the PilotInvite table, which an admin changes on the Invites page
// (admin/invites.ts). It is read every time and nothing stands in for it: a
// request that cannot read it fails.
import "server-only";
import { PaymentStatus, type Prisma, type Role } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { forbidden } from "@/lib/errors";
import { isMainnet } from "@/server/stellar/horizon";
import { PILOT_NOT_INVITED } from "@/lib/auth-notices";
import { inviteStatus } from "@/lib/invites";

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

/** Confirmed, and not over yet: the payer's crypto is on its way or in the escrow. */
const UNDER_WAY: PaymentStatus[] = [
  PaymentStatus.AUTHORIZED,
  PaymentStatus.STELLAR_SUBMITTED,
  PaymentStatus.STELLAR_CONFIRMED,
  PaymentStatus.PAYOUT_SUBMITTED,
  PaymentStatus.REFUND_PENDING,
];

/**
 * Whether this person is invited. Admins always may: they are seeded, never
 * signed up. Anyone else needs an email with an invite, so an account without
 * one is refused while the pilot is invite-only.
 */
export async function pilotAdmits(
  person: { email: string | null; role?: Role },
  client: Prisma.TransactionClient = db,
): Promise<boolean> {
  if (!pilotInviteOnly() || person.role === "ADMIN") return true;
  const email = person.email?.trim().toLowerCase();
  if (!email) return false;
  const invite = await client.pilotInvite.findUnique({ where: { email } });
  if (!invite) return false;
  const account = await client.user.findUnique({ where: { email }, select: { id: true } });
  const status = inviteStatus(invite, account !== null);
  return status === "WAITING" || status === "JOINED";
}

export async function assertPilotAdmits(
  person: { email: string | null; role?: Role },
  client: Prisma.TransactionClient = db,
): Promise<void> {
  if (!(await pilotAdmits(person, client))) throw forbidden(PILOT_NOT_INVITED);
}

/** Whether this account may sign in and stay signed in: invited, or with a payment under way. */
export async function pilotLetsIn(user: {
  id: string;
  email: string | null;
  role: Role;
}): Promise<boolean> {
  if (await pilotAdmits(user)) return true;
  const payment = await db.payment.findFirst({
    where: { payerId: user.id, status: { in: UNDER_WAY } },
    select: { id: true },
  });
  return payment !== null;
}
