import { asAdmin, makeRequest, seedMerchant, resetDb } from "./helpers";
import { describe, it, expect, beforeEach } from "vitest";
import { GET } from "@/app/api/admin/merchants/route";
import { PATCH } from "@/app/api/admin/merchants/[id]/route";
import { prisma } from "@/server/db";

describe("admin merchants", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("lists merchants, never leaking full account numbers", async () => {
    await asAdmin();
    await seedMerchant({
      businessName: "Sari Store",
      status: "PENDING_REVIEW",
      accountNumberLast4: "4321",
    });
    const res = await GET(makeRequest("GET", "/api/admin/merchants?status=PENDING_REVIEW"), {
      params: Promise.resolve({}),
    });
    const body = await res.json();
    expect(body.items[0].businessName).toBe("Sari Store");
    expect(body.items[0].accountNumberLast4).toBe("4321");
    expect(body.items[0].accountNumber).toBeUndefined();
  });

  it("activates a PENDING_REVIEW merchant and audits the override", async () => {
    const admin = await asAdmin();
    const m = await seedMerchant({ status: "PENDING_REVIEW" });
    const res = await PATCH(
      makeRequest("PATCH", `/api/admin/merchants/${m.id}`, {
        status: "ACTIVE",
        seenAt: m.updatedAt,
      }),
      { params: Promise.resolve({ id: m.id }) },
    );
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe("ACTIVE");
    const log = await prisma.auditLog.findFirst({
      where: { action: "admin.merchant.status", target: m.id },
    });
    expect(log?.actorId).toBe(admin.id);
    expect((log?.metadata as { status: string }).status).toBe("ACTIVE");
  });

  it("does not approve what the merchant changed after the admin loaded the page", async () => {
    await asAdmin();
    const m = await seedMerchant({ status: "PENDING_REVIEW" });
    await prisma.merchant.update({
      where: { id: m.id },
      data: { qrphRaw: "NOT SEEN", updatedAt: new Date(m.updatedAt.getTime() + 1000) },
    });
    const approve = async (seenAt?: Date) =>
      PATCH(makeRequest("PATCH", `/api/admin/merchants/${m.id}`, { status: "ACTIVE", seenAt }), {
        params: Promise.resolve({ id: m.id }),
      });
    expect((await approve(m.updatedAt)).status).toBe(409);
    expect((await approve()).status).toBe(400);
    const now = await prisma.merchant.findUniqueOrThrow({ where: { id: m.id } });
    expect(now.status).toBe("PENDING_REVIEW");
    expect((await approve(now.updatedAt)).status).toBe(200);
  });

  it("suspends a merchant whatever they saved since the page was loaded", async () => {
    await asAdmin();
    const m = await seedMerchant({ status: "ACTIVE" });
    const seenAt = new Date(m.updatedAt.getTime() - 1000);
    const res = await PATCH(
      makeRequest("PATCH", `/api/admin/merchants/${m.id}`, { status: "SUSPENDED", seenAt }),
      { params: Promise.resolve({ id: m.id }) },
    );
    expect(res.status).toBe(200);
  });

  it("rejects an invalid status value", async () => {
    await asAdmin();
    const m = await seedMerchant({ status: "PENDING_REVIEW" });
    const res = await PATCH(
      makeRequest("PATCH", `/api/admin/merchants/${m.id}`, { status: "BOGUS" }),
      { params: Promise.resolve({ id: m.id }) },
    );
    expect(res.status).toBe(400);
  });

  it("does not approve a merchant with no bank account or QR code", async () => {
    await asAdmin();
    const { id } = await seedMerchant({ status: "DRAFT" });
    const m = await prisma.merchant.update({
      where: { id },
      data: { qrphRaw: "", settlementBankCode: "", accountNumberLast4: "" },
    });
    const res = await PATCH(
      makeRequest("PATCH", `/api/admin/merchants/${id}`, { status: "ACTIVE", seenAt: m.updatedAt }),
      { params: Promise.resolve({ id }) },
    );
    expect(res.status).toBe(400);
    expect((await prisma.merchant.findUniqueOrThrow({ where: { id } })).status).toBe("DRAFT");
  });
});
