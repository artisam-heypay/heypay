// src/server/admin/invites.ts
//
// The pilot's invite list as an admin sees and changes it. The check that reads
// it is auth/pilot.ts.
//
// A change and the record of who made it are saved together, so a change that
// cannot be recorded does not happen. The audit log names the invite and never
// its address: deleting an invite has to erase the address.
import "server-only";
import type { Prisma, Role } from "@/generated/prisma/client";
import { conflict, notFound } from "@/lib/errors";
import { inviteExpiry, inviteStatus, type InviteStatus } from "@/lib/invites";
import { db } from "@/server/db";

export type InviteItem = {
  id: string;
  email: string;
  note: string | null;
  status: InviteStatus;
  /** Null for someone who was on the list before it had a page. */
  invitedBy: string | null;
  invitedAt: Date;
  expiresAt: Date;
  removedBy: string | null;
  removedAt: Date | null;
  account: { username: string; role: Role } | null;
};

type By = { actorId: string; ip: string };

/**
 * Makes a change to the list. They happen one after the other, so none is
 * decided on rows that another admin is changing. Reading the list never waits.
 */
function change<T>(make: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`LOCK TABLE "PilotInvite" IN EXCLUSIVE MODE`;
    return make(tx);
  });
}

/** Everyone ever invited, the latest first. People add these by hand, so there are few. */
export async function listInvites(): Promise<InviteItem[]> {
  const invites = await db.pilotInvite.findMany({
    orderBy: [{ invitedAt: "desc" }, { email: "asc" }],
    include: {
      invitedBy: { select: { username: true } },
      removedBy: { select: { username: true } },
    },
  });
  const users = await db.user.findMany({
    where: { email: { in: invites.map((i) => i.email) } },
    select: { email: true, username: true, role: true },
  });
  const accounts = new Map(users.map(({ email, ...account }) => [email, account]));
  return invites.map((invite) => {
    const account = accounts.get(invite.email) ?? null;
    return {
      id: invite.id,
      email: invite.email,
      note: invite.note,
      status: inviteStatus(invite, account !== null),
      invitedBy: invite.invitedBy?.username ?? null,
      invitedAt: invite.invitedAt,
      expiresAt: invite.expiresAt,
      removedBy: invite.removedBy?.username ?? null,
      removedAt: invite.removedAt,
      account,
    };
  });
}

/**
 * Invites people, or invites them again once their invite was removed or ended.
 * Someone still on the list is left as they are. Expects addresses that
 * emailSchema has read.
 */
export async function inviteEmails({
  emails: addresses,
  note,
  ...by
}: By & { emails: string[]; note?: string }): Promise<{ invited: string[]; already: string[] }> {
  const emails = [...new Set(addresses)];
  const now = new Date();
  const invite = {
    invitedById: by.actorId,
    invitedAt: now,
    expiresAt: inviteExpiry(now),
    removedById: null,
    removedAt: null,
    ...(note ? { note } : {}),
  };
  const select = { id: true, email: true } as const;

  const invited = await change(async (tx) => {
    const added = await tx.pilotInvite.createManyAndReturn({
      data: emails.map((email) => ({ email, ...invite })),
      skipDuplicates: true,
      select,
    });
    const joined = await tx.user.findMany({
      where: { email: { in: emails } },
      select: { email: true },
    });
    const again = await tx.pilotInvite.updateManyAndReturn({
      where: {
        email: { in: emails },
        OR: [
          { removedAt: { not: null } },
          { expiresAt: { lte: now }, email: { notIn: joined.map((user) => user.email!) } },
        ],
      },
      data: invite,
      select,
    });
    const changed = [...added, ...again];
    await tx.auditLog.createMany({ data: changed.map(({ id }) => record("add", id, by)) });
    return new Set(changed.map(({ email }) => email));
  });
  return {
    invited: emails.filter((email) => invited.has(email)),
    already: emails.filter((email) => !invited.has(email)),
  };
}

/** Takes someone off the list. The row stays, to say who did it. Removing them twice changes nothing. */
export async function removeInvite({ id, ...by }: By & { id: string }): Promise<void> {
  await change(async (tx) => {
    const { count } = await tx.pilotInvite.updateMany({
      where: { id, removedAt: null },
      data: { removedAt: new Date(), removedById: by.actorId },
    });
    if (count > 0) await tx.auditLog.create({ data: record("remove", id, by) });
    else if (!(await tx.pilotInvite.findUnique({ where: { id } }))) throw gone();
  });
}

/**
 * Erases an invite that ended without being used, address and all. Any other
 * says who let someone in or put them out, so it stays.
 */
export async function deleteInvite({ id, ...by }: By & { id: string }): Promise<void> {
  await change(async (tx) => {
    const invite = await tx.pilotInvite.findUnique({ where: { id } });
    if (!invite) throw gone();
    const account = await tx.user.findUnique({
      where: { email: invite.email },
      select: { id: true },
    });
    if (inviteStatus(invite, account !== null) !== "EXPIRED") {
      throw conflict("Only an invite that ended unused can be deleted.");
    }
    await tx.pilotInvite.delete({ where: { id } });
    await tx.auditLog.create({ data: record("delete", id, by) });
  });
}

const gone = () => notFound("That invite is no longer on the list.");

function record(
  what: "add" | "remove" | "delete",
  inviteId: string,
  { actorId, ip }: By,
): Prisma.AuditLogCreateManyInput {
  return { actorId, action: `admin.invite.${what}`, target: inviteId, ip };
}
