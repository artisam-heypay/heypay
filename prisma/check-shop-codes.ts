/**
 * Stops a deploy when this version can no longer read an open shop's saved QR Ph code,
 * which would turn that shop's customers away. The version that is live then stays live.
 *
 * Personal codes (M2-D3) brought a stricter reader, and shops linked their codes with the
 * older one. Runs before every deploy (deploy:prepare in package.json). It only reads,
 * and prints counts and shop ids, never a code, a name or an account.
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { decodeQrph } from "@/server/qrph/decode";

// Not the app's client, which logs what the database says: that can hold a code.
const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  log: [],
});

function readable(raw: string): boolean {
  try {
    decodeQrph(raw);
    return true;
  } catch {
    return false;
  }
}

async function checkShopCodes(): Promise<void> {
  const shops = await db.merchant.findMany({
    where: { qrphRaw: { not: "" } },
    select: { id: true, status: true, qrphRaw: true },
  });
  const unreadable = shops.filter((shop) => !readable(shop.qrphRaw));
  console.log(`[shop codes] ${shops.length - unreadable.length} of ${shops.length} can be read`);
  for (const { id, status } of unreadable) {
    console.error(`[shop codes] cannot read the code of shop ${id} (${status})`);
  }
  // Only an open shop has customers to turn away.
  if (unreadable.some((shop) => shop.status === "ACTIVE")) process.exitCode = 1;
}

checkShopCodes()
  .catch((err: { name?: string; code?: string }) => {
    // Its name only: its message is what the database said.
    console.error("[shop codes] failed:", err.name, err.code ?? "");
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
