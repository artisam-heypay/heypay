import { asAdmin, asPayer, makeRequest, seedMerchant, seedUser, resetDb } from "./helpers";
import { describe, it, expect, beforeEach, vi } from "vitest";

/** What the network says every wallet holds; null when it cannot be asked. */
const network = vi.hoisted(() => ({ held: {} as Record<string, string> | null, made: 0 }));
vi.mock("@/server/stellar/wallet", async () => {
  const { dec } = await import("@/lib/money");
  return {
    walletService: {
      generate: () => ({
        publicKey: `GNEW${++network.made}`,
        encryptedSecret: "v1:enc",
        secretKeyVersion: 1,
      }),
      getBalances: async (_key: string, assets: readonly string[] = ["XLM"]) => {
        const { held } = network;
        if (!held) throw new Error("horizon is down");
        return assets.map((asset) => ({
          asset,
          balance: dec(held[asset] ?? "0"),
          trustline: true,
        }));
      },
    },
  };
});

import { GET } from "@/app/api/admin/users/route";
import { PATCH } from "@/app/api/admin/users/[id]/route";
import { GET as WALLET } from "@/app/api/wallet/route";
import { GET as DEPOSIT_ADDRESS } from "@/app/api/wallet/deposit-address/route";
import { GET as TRANSACTIONS } from "@/app/api/wallet/transactions/route";
import { POST as SYNC } from "@/app/api/wallet/sync/route";
import { SESSION_COOKIE } from "@/server/auth/sessions";
import { prisma } from "@/server/db";
import { cookieJar } from "../../helpers/mock-cookies";

describe("admin users", () => {
  beforeEach(async () => {
    network.held = {};
    await resetDb();
  });

  it("lists users (cursor paginated) and filters by q", async () => {
    await asAdmin();
    await seedUser({ username: "alice", role: "PAYER" });
    await seedUser({ username: "bob", role: "MERCHANT" });
    const res = await GET(makeRequest("GET", "/api/admin/users?q=ali&limit=10"), {
      params: Promise.resolve({}),
    });
    const body = (await res.json()) as { items: { username: string; passwordHash?: string }[] };
    expect(body.items.map((u) => u.username)).toContain("alice");
    expect(body.items.every((u) => u.passwordHash === undefined)).toBe(true);
  });

  it("deactivates a user and writes an audit log", async () => {
    const admin = await asAdmin();
    const u = await seedUser({ username: "carol", role: "PAYER" });
    const res = await PATCH(makeRequest("PATCH", `/api/admin/users/${u.id}`, { isActive: false }), {
      params: Promise.resolve({ id: u.id }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).isActive).toBe(false);
    expect((await prisma.user.findUnique({ where: { id: u.id } }))!.isActive).toBe(false);
    const log = await prisma.auditLog.findFirst({
      where: { action: "admin.user.deactivate", target: u.id },
    });
    expect(log?.actorId).toBe(admin.id);
  });

  it("rejects PATCH from non-admin", async () => {
    await asPayer();
    const u = await seedUser({ username: "dave", role: "PAYER" });
    const res = await PATCH(makeRequest("PATCH", `/api/admin/users/${u.id}`, { isActive: false }), {
      params: Promise.resolve({ id: u.id }),
    });
    expect(res.status).toBe(403);
  });

  it("does not let an admin lock themselves out", async () => {
    const admin = await asAdmin();
    const res = await PATCH(
      makeRequest("PATCH", `/api/admin/users/${admin.id}`, { isActive: false }),
      { params: Promise.resolve({ id: admin.id }) },
    );
    expect(res.status).toBe(400);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: admin.id } })).isActive).toBe(true);
  });

  describe("changing what an account is", () => {
    const make = async (id: string, role: string) => {
      const res = await PATCH(makeRequest("PATCH", `/api/admin/users/${id}`, { role }), {
        params: Promise.resolve({ id }),
      });
      return { status: res.status, body: await res.json() };
    };
    const roleOf = async (id: string) =>
      (await prisma.user.findUniqueOrThrow({ where: { id } })).role;
    /** The accounts the Users page offers to change. */
    const offered = async () => {
      const res = await GET(makeRequest("GET", "/api/admin/users?limit=10"), {
        params: Promise.resolve({}),
      });
      const { items } = (await res.json()) as { items: { id: string; canChangeRole: boolean }[] };
      return items.filter((u) => u.canChangeRole).map((u) => u.id);
    };
    async function unusedPayer() {
      const user = await seedUser({ role: "PAYER" });
      await prisma.custodialWallet.create({
        data: { userId: user.id, stellarPublicKey: "GOLD", encryptedSecret: "v1:enc" },
      });
      return user;
    }

    it("makes a payer nobody has used a merchant, keeps the wallet and records who did it", async () => {
      const admin = await asAdmin();
      const { id } = await unusedPayer();
      expect(await offered()).toEqual([id]);

      expect(await make(id, "MERCHANT")).toMatchObject({ status: 200, body: { role: "MERCHANT" } });
      expect(await roleOf(id)).toBe("MERCHANT");
      expect(await prisma.custodialWallet.findMany()).toMatchObject([
        { userId: id, stellarPublicKey: "GOLD" },
      ]);
      expect(
        await prisma.auditLog.findMany({ where: { action: "admin.user.role" } }),
      ).toMatchObject([
        { actorId: admin.id, target: id, metadata: { from: "PAYER", to: "MERCHANT" } },
      ]);
    });

    it("closes the kept wallet to them, so nobody is handed its address any more", async () => {
      const { id } = await asPayer();
      const session = cookieJar.get(SESSION_COOKIE)!.value;
      await prisma.custodialWallet.create({
        data: { userId: id, stellarPublicKey: "GOLD", encryptedSecret: "v1:enc" },
      });
      await asAdmin();
      expect((await make(id, "MERCHANT")).status).toBe(200);

      cookieJar.set(SESSION_COOKIE, session);
      const ctx = { params: Promise.resolve({}) };
      const answers = await Promise.all([
        WALLET(makeRequest("GET", "/api/wallet"), ctx),
        DEPOSIT_ADDRESS(makeRequest("GET", "/api/wallet/deposit-address"), ctx),
        TRANSACTIONS(makeRequest("GET", "/api/wallet/transactions"), ctx),
        SYNC(makeRequest("POST", "/api/wallet/sync", {}), ctx),
      ]);
      expect(answers.map((res) => res.status)).toEqual([403, 403, 403, 403]);
    });

    it("gives a merchant with no shop a payer's wallet, the same one every time", async () => {
      await asAdmin();
      const { id } = await seedUser({ role: "MERCHANT" });
      expect(await offered()).toEqual([id]);
      expect(await make(id, "PAYER")).toMatchObject({ status: 200, body: { role: "PAYER" } });
      const wallets = await prisma.custodialWallet.findMany();
      expect(wallets).toMatchObject([{ userId: id }]);
      for (const role of ["PAYER", "MERCHANT", "PAYER"]) {
        expect(await make(id, role)).toMatchObject({ status: 200, body: { role } });
        expect(await roleOf(id)).toBe(role);
      }
      expect(await prisma.custodialWallet.findMany()).toEqual(wallets);
    });

    it.each<[string, (userId: string) => Promise<unknown>]>([
      [
        "made a payment",
        (payerId) =>
          prisma.payment.create({
            data: {
              reference: "TXN-1",
              payerId,
              amountPhp: "1.00",
              quotedRate: "7.50",
              amountAsset: "0.1333334",
            },
          }),
      ],
      [
        "put money in the wallet",
        async (userId) => {
          const wallet = await prisma.custodialWallet.findUniqueOrThrow({ where: { userId } });
          await prisma.walletTransaction.create({
            data: {
              walletId: wallet.id,
              type: "PREFUND_DEPOSIT",
              amount: "5",
              balanceAfter: "5",
            },
          });
        },
      ],
      [
        "connected a wallet of their own",
        (id) => prisma.user.update({ where: { id }, data: { externalPublicKey: "GOWN" } }),
      ],
      [
        "claimed test money",
        (userId) => prisma.faucetClaim.create({ data: { userId, amountXlm: "20" } }),
      ],
    ])("will not change a payer who has %s", async (_name, use) => {
      await asAdmin();
      const { id } = await unusedPayer();
      await use(id);
      expect(await offered()).toEqual([]);
      const refused = await make(id, "MERCHANT");
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toMatch(/has been used/);
      expect(await roleOf(id)).toBe("PAYER");
    });

    it.each([
      ["a deposit HeyPay has not noticed yet", { XLM: "0.0000001" }],
      ["a coin HeyPay does not take at the moment", { USDT: "5" }],
    ])("will not change a payer holding %s", async (_name, held) => {
      await asAdmin();
      const { id } = await unusedPayer();
      network.held = held;
      expect((await make(id, "MERCHANT")).status).toBe(409);
      expect(await roleOf(id)).toBe("PAYER");
    });

    it("will not change a payer while the network cannot say what the wallet holds", async () => {
      await asAdmin();
      const { id } = await unusedPayer();
      network.held = null;
      expect((await make(id, "MERCHANT")).status).toBe(500);
      expect(await roleOf(id)).toBe("PAYER");
    });

    it("will not change a merchant who has begun a shop", async () => {
      await asAdmin();
      const { userId } = await seedMerchant({ status: "DRAFT" });
      expect(await offered()).toEqual([]);
      expect((await make(userId, "PAYER")).status).toBe(409);
      expect(await roleOf(userId)).toBe("MERCHANT");
    });

    it("makes nobody an admin, and an admin nothing else", async () => {
      const admin = await asAdmin();
      const { id } = await unusedPayer();
      expect((await make(id, "ADMIN")).status).toBe(400);
      expect(await roleOf(id)).toBe("PAYER");
      expect((await make(admin.id, "PAYER")).status).toBe(400);
      expect(await roleOf(admin.id)).toBe("ADMIN");
    });

    it("is not for the account's own holder, nor for another site", async () => {
      const payer = await asPayer();
      expect((await make(payer.id, "MERCHANT")).status).toBe(403);
      expect(await roleOf(payer.id)).toBe("PAYER");

      await asAdmin();
      const res = await PATCH(
        makeRequest(
          "PATCH",
          `/api/admin/users/${payer.id}`,
          { role: "MERCHANT" },
          { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
        ),
        { params: Promise.resolve({ id: payer.id }) },
      );
      expect(res.status).toBe(403);
      expect(await roleOf(payer.id)).toBe("PAYER");
    });

    it("answers 404 for an account that does not exist", async () => {
      await asAdmin();
      expect((await make("nobody", "MERCHANT")).status).toBe(404);
    });
  });
});
