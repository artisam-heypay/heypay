import "server-only";
import { prisma } from "@/server/db";
import { Role, type Prisma } from "@/generated/prisma/client";
import { createWalletFor, type SignupRole } from "@/server/auth/accounts";
import { audit } from "@/server/auth/audit";
import { walletService } from "@/server/stellar/wallet";
import { requestWalletActivation } from "@/server/wallet/activation";
import { ALL_ASSETS } from "@/lib/assets";
import { badRequest, conflict, notFound } from "@/lib/errors";
import { encodeCursor, decodeCursor, type Page } from "./pagination";

export type AdminUserRow = {
  id: string;
  username: string;
  role: Role;
  isActive: boolean;
  createdAt: Date;
};

/** `canChangeRole`: nobody has used the account yet, as far as HeyPay's books say. */
export type AdminUserListItem = AdminUserRow & { canChangeRole: boolean };

const SELECT = { id: true, username: true, role: true, isActive: true, createdAt: true } as const;

/** Accounts that are still as they were on the day of signing up. */
const UNUSED: Prisma.UserWhereInput = {
  OR: [
    {
      role: "PAYER",
      externalPublicKey: null,
      faucetClaim: null,
      paymentsMade: { none: {} },
      OR: [{ wallet: null }, { wallet: { walletTxs: { none: {} } } }],
    },
    { role: "MERCHANT", merchant: null },
  ],
};

export async function listUsers(input: {
  cursor?: string;
  limit: number;
  q?: string;
}): Promise<Page<AdminUserListItem>> {
  const where = input.q ? { username: { contains: input.q, mode: "insensitive" as const } } : {};
  const cur = input.cursor ? decodeCursor(input.cursor) : null;
  const rows = await prisma.user.findMany({
    where: cur
      ? {
          AND: [
            where,
            {
              OR: [
                { createdAt: { lt: cur.createdAt } },
                { createdAt: cur.createdAt, id: { lt: cur.id } },
              ],
            },
          ],
        }
      : where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: input.limit + 1,
    select: SELECT,
  });
  const items = rows.slice(0, input.limit);
  const nextCursor = rows.length > input.limit ? encodeCursor(items[items.length - 1]!) : null;
  const unused = await prisma.user.findMany({
    where: { id: { in: items.map((u) => u.id) }, ...UNUSED },
    select: { id: true },
  });
  const unusedIds = new Set(unused.map((u) => u.id));
  return { items: items.map((u) => ({ ...u, canChangeRole: unusedIds.has(u.id) })), nextCursor };
}

export async function setUserActive(input: {
  id: string;
  isActive: boolean;
  actorId: string;
  ip?: string;
}): Promise<AdminUserRow> {
  const existing = await prisma.user.findUnique({ where: { id: input.id }, select: { id: true } });
  if (!existing) throw notFound("User not found");
  // It would sign them out at once, with nobody left to turn it back on.
  if (!input.isActive && input.id === input.actorId) {
    throw badRequest("You cannot deactivate your own account.");
  }
  const user = await prisma.user.update({
    where: { id: input.id },
    data: { isActive: input.isActive },
    select: SELECT,
  });
  await audit({
    actorId: input.actorId,
    action: input.isActive ? "admin.user.activate" : "admin.user.deactivate",
    target: input.id,
    metadata: { isActive: input.isActive },
    ip: input.ip,
  });
  return user;
}

/**
 * Puts right an account whose owner signed up as the wrong kind. Only an admin
 * can, and only while nobody has used it: payments, money and a shop stay with
 * the kind of account they were made on. A payer's wallet is kept, so the same
 * one is back if the account is changed back.
 */
export async function setUserRole(input: {
  id: string;
  role: SignupRole;
  actorId: string;
  ip?: string;
}): Promise<AdminUserRow> {
  const existing = await prisma.user.findUnique({
    where: { id: input.id },
    select: { ...SELECT, wallet: { select: { stellarPublicKey: true } } },
  });
  if (!existing) throw notFound("User not found");
  const { wallet, ...before } = existing;
  if (before.role === "ADMIN") throw badRequest("An admin account cannot be changed.");
  if (before.role === input.role) return before;

  const inUse = () => conflict("This account has been used, so it has to stay what it is.");
  if (wallet && before.role === "PAYER") {
    // Asked of the network: a deposit is there before HeyPay has noticed it.
    const held = await walletService.getBalances(wallet.stellarPublicKey, ALL_ASSETS);
    if (held.some((b) => b.balance.greaterThan(0))) throw inUse();
  }
  const user = await prisma.$transaction(async (tx) => {
    const [changed] = await tx.user.updateManyAndReturn({
      where: { id: before.id, role: before.role, ...UNUSED },
      data: { role: input.role },
      select: SELECT,
    });
    if (!changed) throw inUse();
    if (!wallet) await createWalletFor(tx, changed);
    return changed;
  });
  await requestWalletActivation(user);
  await audit({
    actorId: input.actorId,
    action: "admin.user.role",
    target: user.id,
    metadata: { from: before.role, to: user.role },
    ip: input.ip,
  });
  return user;
}
