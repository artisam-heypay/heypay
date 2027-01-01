/**
 * Moves the pilot's invite list from PILOT_ALLOWED_EMAILS into the PilotInvite
 * table, which is all the app reads. Runs before every deploy (deploy:prepare in
 * package.json), on both services, and does its work once: a second copy would
 * bring back someone an admin has removed.
 *
 * If it fails the deploy stops, and the version that is live stays live. It says
 * how many addresses there were and never prints one.
 *
 * The variable stays for a few days, for going back to a version from before the
 * Invites page. That version reads only the variable, so anyone added or removed
 * since has to be put right in it first. Once Railway no longer has it, this file
 * goes too, with its step in deploy:prepare.
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { inviteExpiry } from "@/lib/invites";
import { readEmails } from "@/lib/schemas/email";

// Not the app's client, which logs what the database says: that can hold an address.
const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  log: [],
});

const COPIED = "admin.invite.copy";

async function copyInvites(list: string): Promise<{ ok: boolean; says: string }> {
  return db.$transaction(async (tx) => {
    // The two services do this at the same moment, against one database.
    await tx.$executeRaw`LOCK TABLE "PilotInvite" IN EXCLUSIVE MODE`;
    const before = await tx.auditLog.findFirst({ where: { action: COPIED } });
    if (before || (await tx.pilotInvite.count()) > 0) {
      return { ok: true, says: "the list is already in the database" };
    }
    const { emails, invalid } = readEmails(list);
    if (invalid.length > 0) {
      const of = `${invalid.length} of ${invalid.length + emails.length}`;
      return { ok: false, says: `${of} entries are not email addresses, so none were copied` };
    }
    // Not recorded as done, so the service that does have the list still copies it.
    if (emails.length === 0) return { ok: true, says: "there is no list to copy" };

    const invitedAt = new Date();
    const expiresAt = inviteExpiry(invitedAt);
    await tx.pilotInvite.createMany({
      data: emails.map((email) => ({ email, invitedAt, expiresAt })),
    });
    await tx.auditLog.create({ data: { action: COPIED, metadata: { count: emails.length } } });
    return { ok: true, says: `copied ${emails.length} from PILOT_ALLOWED_EMAILS` };
  });
}

copyInvites((process.env.PILOT_ALLOWED_EMAILS ?? "").trim().replace(/^["']+|["']+$/g, ""))
  .then(({ ok, says }) => {
    console.log(`[invites] ${says}`);
    if (!ok) process.exitCode = 1;
  })
  .catch((err: { name?: string; code?: string }) => {
    // Its name only: its message is what the database said.
    console.error("[invites] failed, nothing was copied:", err.name, err.code ?? "");
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
