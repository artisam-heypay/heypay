import "server-only";
import { prisma } from "@/server/db";
import { MerchantStatus } from "@/generated/prisma/client";
import { audit } from "@/server/auth/audit";
import { badRequest, notFound } from "@/lib/errors";
import { unlessChanged } from "@/server/merchant/review";
import { encodeCursor, decodeCursor, type Page } from "./pagination";

export type AdminMerchantRow = {
  id: string;
  businessName: string;
  status: MerchantStatus;
  username: string;
  accountNumberLast4: string;
  settlementBankName: string;
  accountName: string;
  /** Who the linked QR Ph code says it pays. */
  qrphMerchantName: string | null;
  qrphMerchantCity: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function toRow(m: {
  id: string;
  businessName: string;
  status: MerchantStatus;
  accountNumberLast4: string;
  settlementBankName: string;
  accountName: string;
  qrphMerchantName: string | null;
  qrphMerchantCity: string | null;
  createdAt: Date;
  updatedAt: Date;
  user: { username: string };
}): AdminMerchantRow {
  return {
    id: m.id,
    businessName: m.businessName,
    status: m.status,
    username: m.user.username,
    accountNumberLast4: m.accountNumberLast4,
    settlementBankName: m.settlementBankName,
    accountName: m.accountName,
    qrphMerchantName: m.qrphMerchantName,
    qrphMerchantCity: m.qrphMerchantCity,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
}

const INCLUDE = { user: { select: { username: true } } } as const;

export async function listAdminMerchants(input: {
  cursor?: string;
  limit: number;
  q?: string;
  status?: MerchantStatus;
}): Promise<Page<AdminMerchantRow>> {
  const filters: Record<string, unknown>[] = [];
  if (input.q) filters.push({ businessName: { contains: input.q, mode: "insensitive" } });
  if (input.status) filters.push({ status: input.status });
  const cur = input.cursor ? decodeCursor(input.cursor) : null;
  if (cur)
    filters.push({
      OR: [{ createdAt: { lt: cur.createdAt } }, { createdAt: cur.createdAt, id: { lt: cur.id } }],
    });
  const rows = await prisma.merchant.findMany({
    where: filters.length ? { AND: filters } : {},
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: input.limit + 1,
    include: INCLUDE,
  });
  const sliced = rows.slice(0, input.limit);
  const items = sliced.map(toRow);
  const nextCursor = rows.length > input.limit ? encodeCursor(sliced[sliced.length - 1]!) : null;
  return { items, nextCursor };
}

export async function setMerchantStatus(input: {
  id: string;
  status: MerchantStatus;
  actorId: string;
  /** `updatedAt` of the merchant the admin was looking at, so an approval covers only that. */
  seenAt?: Date;
  ip?: string;
}): Promise<AdminMerchantRow> {
  const existing = await prisma.merchant.findUnique({ where: { id: input.id } });
  if (!existing) throw notFound("Merchant not found");
  // Payers can pay an active merchant, so it needs an account to be paid into.
  if (input.status === "ACTIVE" && !(existing.accountNumberLast4 && existing.qrphRaw)) {
    throw badRequest("This merchant has not finished setting up: no bank account or QR code yet.");
  }
  const merchant = await unlessChanged(
    prisma.merchant.update({
      where: {
        id: input.id,
        // Any other change, a suspension above all, must land however often the
        // merchant saves something in the meantime.
        updatedAt: input.status === "ACTIVE" ? input.seenAt : undefined,
      },
      data: { status: input.status },
      include: INCLUDE,
    }),
  );
  await audit({
    actorId: input.actorId,
    action: "admin.merchant.status",
    target: input.id,
    metadata: { status: input.status },
    ip: input.ip,
  });
  return toRow(merchant);
}
