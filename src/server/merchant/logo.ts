// src/server/merchant/logo.ts
//
// A shop's logo, shown to payers beside the shop's name. The uploaded file is
// never kept or served: HeyPay draws its own small picture from it, so a file
// that only claims to be a picture, or a photo that says where it was taken,
// never reaches a payer.
import "server-only";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import type { Merchant } from "@/generated/prisma/client";
import { badRequest } from "@/lib/errors";
import { LOGO_FORMATS } from "@/lib/shop-logo";
import { prisma } from "@/server/db";

export const LOGO_CONTENT_TYPE = "image/webp";

/** The longer side of a stored logo; sharp on a phone at the size it is shown. */
const LOGO_PX = 256;
/** Above any phone photo; a small file can unpack to far more than this. */
const MAX_PIXELS = 60_000_000;

async function drawLogo(file: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const picture = sharp(file, { limitInputPixels: MAX_PIXELS });
    const { format } = await picture.metadata();
    if (!LOGO_FORMATS.some((f) => f === format)) throw new Error(`${format} is not accepted`);
    const logo = await picture
      .autoOrient()
      .resize(LOGO_PX, LOGO_PX, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 90, smartSubsample: true })
      .toBuffer();
    return new Uint8Array(logo);
  } catch {
    throw badRequest("HeyPay could not read that picture. Choose a PNG, JPG or WebP.");
  }
}

/** Puts `file` in place of the shop's logo, under an address no logo had before. */
export async function saveLogo(merchantId: string, file: Uint8Array): Promise<Merchant> {
  const logo = { key: randomUUID(), image: await drawLogo(file) };
  const [, merchant] = await prisma.$transaction([
    prisma.merchantLogo.upsert({
      where: { merchantId },
      create: { merchantId, ...logo },
      update: logo,
    }),
    prisma.merchant.update({ where: { id: merchantId }, data: { logoKey: logo.key } }),
  ]);
  return merchant;
}
