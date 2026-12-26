// src/server/merchant/api-keys.ts
//
// The keys a merchant's own website or POS calls the /v1 API with. A key is
// returned once, when it is made; the database keeps only its hash. A key is 192
// random bits, so a plain sha256 is enough: there is nothing to guess.
import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { ApiMode, Merchant, MerchantApiKey } from "@/generated/prisma/client";
import { conflict, forbidden, notFound, unauthorized } from "@/lib/errors";
import { db } from "@/server/db";
import { pilotAdmits } from "@/server/auth/pilot";
import { rateLimit } from "@/server/auth/rate-limit";

const KEY = /^hp_(?:test|live)_[0-9a-f]{48}$/;
const MAX_ACTIVE_PER_MODE = 5;
/** Requests one key may make in a minute. */
const RATE = { limit: 120, windowSec: 60 };
const LAST_USED_EVERY_MS = 60_000;

const hashKey = (key: string): string => createHash("sha256").update(key).digest("hex");
const prefixOf = (mode: ApiMode): string => (mode === "LIVE" ? "hp_live_" : "hp_test_");

export type ApiKeyDto = {
  id: string;
  mode: ApiMode;
  /** The key as it can be shown again: its prefix and last four characters. */
  masked: string;
  createdAt: string;
  lastUsedAt: string | null;
};
/** A key just made, with the only copy of its secret. */
export type NewApiKey = ApiKeyDto & { key: string };

const toDto = (k: MerchantApiKey): ApiKeyDto => ({
  id: k.id,
  mode: k.mode,
  masked: `${prefixOf(k.mode)}••••${k.last4}`,
  createdAt: k.createdAt.toISOString(),
  lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
});

function newKey(mode: ApiMode) {
  const key = prefixOf(mode) + randomBytes(24).toString("hex");
  return { key, data: { mode, keyHash: hashKey(key), last4: key.slice(-4) } };
}

/** The merchant's keys that still work, newest first. */
export async function listApiKeys(merchantId: string): Promise<ApiKeyDto[]> {
  const keys = await db.merchantApiKey.findMany({
    where: { merchantId, revokedAt: null },
    orderBy: { createdAt: "desc" },
  });
  return keys.map(toDto);
}

export async function createApiKey(merchantId: string, mode: ApiMode): Promise<NewApiKey> {
  const active = await db.merchantApiKey.count({ where: { merchantId, mode, revokedAt: null } });
  if (active >= MAX_ACTIVE_PER_MODE) {
    throw conflict(
      `You can have ${MAX_ACTIVE_PER_MODE} ${mode.toLowerCase()} keys. Revoke one you no longer use first.`,
    );
  }
  const { key, data } = newKey(mode);
  const saved = await db.merchantApiKey.create({ data: { merchantId, ...data } });
  return { ...toDto(saved), key };
}

/** Ends a key for good. Another merchant's key, or one already ended, reads as missing. */
export async function revokeApiKey(merchantId: string, id: string): Promise<void> {
  const { count } = await db.merchantApiKey.updateMany({
    where: { id, merchantId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (count === 0) throw notFound("API key not found.");
}

/** Replaces a key with a new one of the same mode. The old one stops working at once. */
export async function rotateApiKey(merchantId: string, id: string): Promise<NewApiKey> {
  return db.$transaction(async (tx) => {
    const { count } = await tx.merchantApiKey.updateMany({
      where: { id, merchantId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count === 0) throw notFound("API key not found.");
    const { mode } = await tx.merchantApiKey.findUniqueOrThrow({ where: { id } });
    const { key, data } = newKey(mode);
    const saved = await tx.merchantApiKey.create({ data: { merchantId, ...data } });
    return { ...toDto(saved), key };
  });
}

export type ApiCaller = { merchant: Merchant; mode: ApiMode };

/** Who is calling the /v1 API: the merchant whose key is in `Authorization: Bearer`. */
export async function requireApiKey(req: Request): Promise<ApiCaller> {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization")?.trim() ?? "")?.[1];
  if (!bearer) throw unauthorized("Send your API key as: Authorization: Bearer <key>");
  const found = KEY.test(bearer)
    ? await db.merchantApiKey.findUnique({
        where: { keyHash: hashKey(bearer) },
        include: { merchant: { include: { user: true } } },
      })
    : null;
  if (!found || found.revokedAt) throw unauthorized("This API key is not valid.");
  await rateLimit(`api-key:${found.id}`, RATE);

  const { user, ...merchant } = found.merchant;
  // The same people who could sign in: a key does not outlast its owner's access.
  if (!user.isActive || !(await pilotAdmits(user))) {
    throw forbidden("This merchant account cannot use the API.");
  }

  const now = new Date();
  await db.merchantApiKey.updateMany({
    where: {
      id: found.id,
      OR: [
        { lastUsedAt: null },
        { lastUsedAt: { lt: new Date(now.getTime() - LAST_USED_EVERY_MS) } },
      ],
    },
    data: { lastUsedAt: now },
  });
  return { merchant, mode: found.mode };
}
