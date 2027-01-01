import { describe, it, expect, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { resetDb } from "../../../tests/helpers/db";
import { db } from "@/server/db";
import { conflict } from "@/lib/errors";
import { oneAtATime, withIdempotencyKey } from "./idempotency";
import { AppError } from "@/lib/errors";

describe("withIdempotencyKey", () => {
  beforeEach(resetDb);

  it("runs fn once and replays the cached response", async () => {
    const key = randomUUID();
    const fn = vi.fn().mockResolvedValue({ ok: true, n: 1 });
    const a = await withIdempotencyKey(key, "test.scope", fn);
    const b = await withIdempotencyKey(key, "test.scope", fn);
    expect(a).toEqual({ ok: true, n: 1 });
    expect(b).toEqual({ ok: true, n: 1 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("scopes keys: same key under a different scope runs again", async () => {
    const key = randomUUID();
    const fn = vi.fn().mockResolvedValue({ v: 1 });
    await withIdempotencyKey(key, "scope.a", fn);
    await withIdempotencyKey(key, "scope.b", fn);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("rejects a concurrent in-flight call for the same key with conflict (409)", async () => {
    const key = randomUUID();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = withIdempotencyKey(key, "test.scope", async () => {
      await gate;
      return { done: true };
    });
    await expect(
      withIdempotencyKey(key, "test.scope", async () => ({ done: false })),
    ).rejects.toMatchObject({ status: 409 });
    release();
    await expect(slow).resolves.toEqual({ done: true });
  });

  it("lets the same key be tried again when the answer could not be saved", async () => {
    const key = randomUUID();
    const fn = vi.fn().mockResolvedValue({ ok: true });
    const update = vi
      .spyOn(db.idempotencyKey, "update")
      .mockRejectedValueOnce(new Error("connection lost"));
    await expect(withIdempotencyKey(key, "test.scope", fn)).rejects.toThrow("connection lost");
    update.mockRestore();
    await expect(withIdempotencyKey(key, "test.scope", fn)).resolves.toEqual({ ok: true });
  });

  it("frees a key whose holder never came back, once it has expired", async () => {
    const claim = (key: string, ageMs: number) =>
      db.idempotencyKey.create({
        data: { key: `s:${key}`, scope: "s", expiresAt: new Date(Date.now() - ageMs) },
      });
    await claim("old", 1_000);
    await claim("fresh", -60_000);
    await expect(withIdempotencyKey("old", "s", async () => 1)).resolves.toBe(1);
    await expect(withIdempotencyKey("fresh", "s", async () => 1)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("throws badRequest (400) when the key is missing", async () => {
    await expect(withIdempotencyKey("", "test.scope", async () => 1)).rejects.toBeInstanceOf(
      AppError,
    );
    await expect(withIdempotencyKey(undefined, "test.scope", async () => 1)).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe("oneAtATime", () => {
  const run = <T>(key: string, fn: () => Promise<T>) =>
    oneAtATime(key, "one", () => conflict("busy"), fn);

  it("turns a second caller away while the first is at it, and lets it in afterwards", async () => {
    const key = randomUUID();
    let release!: () => void;
    const first = run(key, () => new Promise<void>((resolve) => (release = resolve)));
    await vi.waitFor(() => expect(release).toBeDefined());
    await expect(run(key, async () => 2)).rejects.toThrow("busy");
    release();
    await first;
    await expect(run(key, async () => 2)).resolves.toBe(2);
  });

  it("lets go after an error, and of a claim whose holder never came back", async () => {
    const key = randomUUID();
    await expect(run(key, () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    await expect(run(key, async () => 1)).resolves.toBe(1);
    await db.idempotencyKey.create({
      data: { key: `one:${key}`, scope: "one", expiresAt: new Date(Date.now() - 1) },
    });
    await expect(run(key, async () => 3)).resolves.toBe(3);
  });
});
