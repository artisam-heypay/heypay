import { it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { resetDb, prisma } from "../../helpers/db";
import { mockSession, seedMerchantUser } from "../../helpers/merchant";
import { decryptSecret } from "@/server/crypto/envelope";

const USER = { id: "", username: "biz", role: "MERCHANT" as const, isActive: true };
mockSession(USER);
const req = (body: unknown) =>
  new NextRequest("http://localhost:3000/api/merchant/settlement", {
    method: "POST",
    headers: { origin: "http://localhost:3000", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const ctx = { params: Promise.resolve({}) };

beforeEach(async () => {
  await resetDb();
});

it("stores encrypted account + last4 + resolved bank name", async () => {
  const { merchant, user } = await seedMerchantUser({
    settlementBankCode: "",
    accountNumberLast4: "",
    accountNumber: "",
    accountName: "",
  });
  USER.id = user.id;
  const { POST } = await import("@/app/api/merchant/settlement/route");
  const res = await POST(
    req({
      bankCode: "BPI",
      accountName: "Maria Cruz",
      accountNumber: "1234567890",
      payoutEmail: " Maria@Example.com ",
    }),
    ctx,
  );
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.merchant.settlementBankName).toBe("Bank of the Philippine Islands");
  expect(body.merchant.payoutEmail).toBe("maria@example.com"); // trimmed + lower-cased
  expect(body.merchant.accountNumberLast4).toBe("7890");
  expect(body.merchant).not.toHaveProperty("accountNumber");

  const row = await prisma.merchant.findUnique({ where: { id: merchant.id } });
  expect(row!.accountNumber).not.toContain("1234567890"); // encrypted at rest
  expect(decryptSecret(row!.accountNumber)).toBe("1234567890"); // round-trips
});

it("sends a live merchant back to review for a new account, not for the same one", async () => {
  vi.stubEnv("MERCHANT_REVIEW_GATE", "true");
  const { merchant, user } = await seedMerchantUser({ status: "ACTIVE" });
  USER.id = user.id;
  const { POST } = await import("@/app/api/merchant/settlement/route");
  const save = async (accountNumber: string) => {
    const same = { bankCode: "BPI", accountName: "Maria Cruz", payoutEmail: "new@example.com" };
    expect((await POST(req({ ...same, accountNumber }), ctx)).status).toBe(200);
    return (await prisma.merchant.findUniqueOrThrow({ where: { id: merchant.id } })).status;
  };
  expect(await save("1234567890")).toBe("ACTIVE");
  // Same last four digits, so the shown number alone would not tell them apart.
  expect(await save("9999997890")).toBe("PENDING_REVIEW");
  vi.unstubAllEnvs();
});

it("refuses a suspended merchant, and keeps the account it had", async () => {
  const { merchant, user } = await seedMerchantUser({ status: "SUSPENDED" });
  USER.id = user.id;
  const { POST } = await import("@/app/api/merchant/settlement/route");
  const account = { bankCode: "BDO", accountName: "Maria Cruz", accountNumber: "5555666677" };
  const res = await POST(req({ ...account, payoutEmail: "new@example.com" }), ctx);
  expect(res.status).toBe(403);
  const row = await prisma.merchant.findUniqueOrThrow({ where: { id: merchant.id } });
  expect(row.settlementBankCode).toBe(merchant.settlementBankCode);
});

it("rejects an unsupported bank code with 400", async () => {
  const { user } = await seedMerchantUser({});
  USER.id = user.id;
  const { POST } = await import("@/app/api/merchant/settlement/route");
  const res = await POST(
    req({
      bankCode: "FAKEBANK",
      accountName: "X Y",
      accountNumber: "12345678",
      payoutEmail: "x@example.com",
    }),
    ctx,
  );
  expect(res.status).toBe(400);
});

it("requires a valid payout receipt email", async () => {
  const { user } = await seedMerchantUser({});
  USER.id = user.id;
  const { POST } = await import("@/app/api/merchant/settlement/route");
  for (const payoutEmail of [undefined, "", "not-an-email"]) {
    const res = await POST(
      req({ bankCode: "GCASH", accountName: "X Y", accountNumber: "09171234567", payoutEmail }),
      ctx,
    );
    expect(res.status).toBe(400);
  }
});
