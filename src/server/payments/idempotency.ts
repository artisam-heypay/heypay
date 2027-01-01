// src/server/payments/idempotency.ts
import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import { badRequest, conflict, type AppError } from "@/lib/errors";

const DEFAULT_TTL_SEC = 60 * 60 * 24; // 24h

/** Takes `storedKey` for the caller alone; false when someone else has it. */
async function claimKey(storedKey: string, scope: string, expiresAt: Date): Promise<boolean> {
  // A claim whose holder stopped before it could answer or let go must not last forever.
  await db.idempotencyKey.deleteMany({
    where: { key: storedKey, response: { equals: Prisma.DbNull }, expiresAt: { lt: new Date() } },
  });
  // Atomic: a unique-constraint violation means the key already exists.
  try {
    await db.idempotencyKey.create({ data: { key: storedKey, scope, expiresAt } });
    return true;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return false;
    throw err;
  }
}

// Longer than any request works: a Stellar transaction can land for 3 minutes.
const ONE_AT_A_TIME_MS = 5 * 60_000;

/**
 * Runs `fn` while nobody else runs it under the same key, and throws `busy()` when
 * someone does. Keeps no answer: `fn` has to look for what an earlier run did.
 */
export async function oneAtATime<T>(
  key: string,
  scope: string,
  busy: () => AppError,
  fn: () => Promise<T>,
): Promise<T> {
  const storedKey = `${scope}:${key}`;
  const expiresAt = new Date(Date.now() + ONE_AT_A_TIME_MS);
  if (!(await claimKey(storedKey, scope, expiresAt))) throw busy();
  try {
    return await fn();
  } finally {
    // Only this run's own claim; one that could not be let go runs out by itself.
    await db.idempotencyKey.deleteMany({ where: { key: storedKey, expiresAt } }).catch(() => {});
  }
}

export async function withIdempotencyKey<T>(
  key: string | null | undefined,
  scope: string,
  fn: () => Promise<T>,
  opts?: { ttlSec?: number },
): Promise<T> {
  if (!key) throw badRequest("Idempotency-Key is required");
  const storedKey = `${scope}:${key}`;
  const expiresAt = new Date(Date.now() + (opts?.ttlSec ?? DEFAULT_TTL_SEC) * 1000);

  if (!(await claimKey(storedKey, scope, expiresAt))) {
    const existing = await db.idempotencyKey.findUnique({ where: { key: storedKey } });
    if (existing?.response != null) return existing.response as T;
    // Row exists but no response yet → another call is in flight.
    throw conflict("A request with this Idempotency-Key is already in progress");
  }

  try {
    const result = await fn();
    await db.idempotencyKey.update({
      where: { key: storedKey },
      data: { response: result as unknown as Prisma.InputJsonValue },
    });
    return result;
  } catch (err) {
    // Nothing was answered, so the same key may be tried again. `fn` may have done
    // its work before the answer could not be saved, so it has to be safe to repeat.
    await db.idempotencyKey.delete({ where: { key: storedKey } }).catch(() => {});
    throw err;
  }
}
