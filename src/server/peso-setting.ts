import "server-only";
import { dec, type Decimal } from "@/lib/money";

/**
 * A peso amount from an environment variable, or null when it is not set. Deploy
 * dashboards can wrap the value in quotes. Throws on anything else than an amount,
 * so that a typing mistake never means no limit.
 */
export function pesoSetting(name: string): Decimal | null {
  const raw = (process.env[name] ?? "").trim().replace(/^["']+|["']+$/g, "");
  if (!raw) return null;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(raw) || dec(raw).isZero()) {
    throw new Error(`${name} must be a positive peso amount, such as 250 or 250.00`);
  }
  return dec(raw);
}
