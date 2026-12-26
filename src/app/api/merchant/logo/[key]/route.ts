import { NextResponse } from "next/server";
import { route } from "@/lib/http";
import { notFound } from "@/lib/errors";
import { prisma } from "@/server/db";
import { LOGO_CONTENT_TYPE } from "@/server/merchant/logo";

/** A shop's logo. It is on the shop's payment screens, so it needs no sign-in. */
export const GET = route(async (_req, { params }) => {
  const logo = await prisma.merchantLogo.findUnique({
    where: { key: params.key },
    select: { image: true },
  });
  if (!logo) throw notFound("Logo not found.");
  return new NextResponse(logo.image, {
    headers: {
      "content-type": LOGO_CONTENT_TYPE,
      // A new logo gets a new address, so what one address shows never changes.
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
});
