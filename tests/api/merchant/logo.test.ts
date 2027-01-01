import { beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { LOGO_MAX_BYTES } from "@/lib/shop-logo";
import { prisma, resetDb } from "../../helpers/db";
import { mockSession, seedMerchantUser } from "../../helpers/merchant";

const USER = { id: "", username: "biz", role: "MERCHANT" as const, isActive: true };
mockSession(USER);

/** A picture as a phone saves it: turned on its side, with where it was taken. */
const photo = () =>
  sharp({ create: { width: 800, height: 400, channels: 3, background: "#ff9800" } })
    .withExif({ IFD0: { Make: "TestPhone" }, IFD3: { GPSLatitude: "10/1 18/1 0/1" } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();

async function upload(file: Uint8Array | string | null, site = "same-origin") {
  const { POST } = await import("@/app/api/merchant/logo/route");
  const form = new FormData();
  if (file !== null) form.append("logo", new File([file as BlobPart], "logo.png"));
  const res = await POST(
    new NextRequest("http://localhost:3000/api/merchant/logo", {
      method: "POST",
      headers: { origin: "http://localhost:3000", "sec-fetch-site": site },
      body: form,
    }),
    { params: Promise.resolve({}) },
  );
  return { status: res.status, body: await res.json() };
}

async function view(key: string) {
  const { GET } = await import("@/app/api/merchant/logo/[key]/route");
  return GET(new NextRequest(`http://localhost:3000/api/merchant/logo/${key}`), {
    params: Promise.resolve({ key }),
  });
}

let merchantId = "";
const logoKey = async () =>
  (await prisma.merchant.findUniqueOrThrow({ where: { id: merchantId } })).logoKey;

beforeEach(async () => {
  await resetDb();
  const { user, merchant } = await seedMerchantUser();
  USER.id = user.id;
  merchantId = merchant.id;
});

describe("the shop's logo", () => {
  it("is kept as a small upright picture that says nothing about where it was taken", async () => {
    const { status, body } = await upload(await photo());
    expect(status).toBe(200);
    expect(body.merchant.logoKey).toBe(await logoKey());

    const res = await view(body.merchant.logoKey);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    const shown = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
    expect([shown.format, shown.width, shown.height]).toEqual(["webp", 128, 256]);
    expect(shown.exif).toBeUndefined();
  });

  it("is replaced by the next one, which gets an address of its own", async () => {
    const first = (await upload(await photo())).body.merchant.logoKey;
    const png = await sharp({
      create: { width: 64, height: 64, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const second = (await upload(png)).body.merchant.logoKey;
    expect(second).not.toBe(first);
    expect((await view(first)).status).toBe(404);
    const shown = await sharp(Buffer.from(await (await view(second)).arrayBuffer())).metadata();
    // A small logo is not blown up, and one drawn on nothing stays see-through.
    expect([shown.width, shown.hasAlpha]).toEqual([64, true]);
    expect(await prisma.merchantLogo.count()).toBe(1);
  });

  it.each([
    ["a file that is not a picture", "<script>alert(1)</script>", /PNG, JPG or WebP/],
    ["a drawing that can hold code", '<svg xmlns="http://www.w3.org/2000/svg"/>', /PNG, JPG/],
    ["a picture that is too big", new Uint8Array(LOGO_MAX_BYTES + 1), /under 8 MB/],
    ["an empty form", null, /Choose a picture/],
  ])("stays as it was after %s", async (_, file, message) => {
    const kept = (await upload(await photo())).body.merchant.logoKey;
    const { status, body } = await upload(file);
    expect(status).toBe(400);
    expect(body.error.message).toMatch(message);
    expect(await logoKey()).toBe(kept);
    expect((await view(kept)).status).toBe(200);
  });

  it("is refused from another website, and can only be set by uploading one", async () => {
    expect((await upload(await photo(), "cross-site")).status).toBe(403);
    const { PATCH } = await import("@/app/api/merchant/me/route");
    const res = await PATCH(
      new NextRequest("http://localhost:3000/api/merchant/me", {
        method: "PATCH",
        headers: { origin: "http://localhost:3000", "content-type": "application/json" },
        body: JSON.stringify({ logoKey: "someone-elses" }),
      }),
      { params: Promise.resolve({}) },
    );
    expect(res.status).toBe(400);
    expect(await logoKey()).toBeNull();
  });
});
