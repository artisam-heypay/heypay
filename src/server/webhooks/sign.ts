// src/server/webhooks/sign.ts
import "server-only";
import { createHmac } from "node:crypto";

/**
 * The X-HeyPay-Signature header for one attempt. The time is signed with the
 * body, so a shop can refuse an old message somebody recorded and sent again.
 */
export function signWebhook(secret: string, rawBody: string, at: Date = new Date()): string {
  const t = Math.floor(at.getTime() / 1000);
  const v1 = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  return `t=${t},v1=${v1}`;
}
