// src/server/rails/paymongo-webhook.ts
//
// PayMongo signs each webhook with the secret it gave when the webhook was
// registered. The `Paymongo-Signature` header reads `t=<unix seconds>,te=<hex>,li=<hex>`,
// where the signature is HMAC-SHA256 over `<t>.<raw body>`: `te` for a test-mode
// webhook, `li` for a live one, the other left empty.
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/** How far a signature's time may be from now, so a captured event cannot be replayed later. */
const TOLERANCE_SEC = 5 * 60;

function matches(signature: string | undefined, expected: Buffer): boolean {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  return timingSafeEqual(Buffer.from(signature, "hex"), expected);
}

/** Whether PayMongo signed this body recently. False when no secret is set: nothing can be checked. */
export function paymongoSignatureValid(
  rawBody: string,
  header: string | null,
  now: number = Date.now(),
): boolean {
  const secret = process.env.PAYMONGO_WEBHOOK_SECRET?.trim();
  if (!secret || !header) return false;

  const fields = new Map(
    header.split(",").map((part) => {
      const at = part.indexOf("=");
      return [part.slice(0, at).trim(), part.slice(at + 1).trim()] as const;
    }),
  );
  const t = fields.get("t") ?? "";
  if (!/^\d{1,12}$/.test(t) || Math.abs(now / 1000 - Number(t)) > TOLERANCE_SEC) return false;

  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  // A webhook has one mode and one secret, so either field is proof enough.
  return matches(fields.get("te"), expected) || matches(fields.get("li"), expected);
}
