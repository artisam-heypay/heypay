// src/server/observability/payment-trail.ts
//
// The on-chain and rail identifiers that let a payment be traced in PostHog end
// to end: which wallet paid, which asset contract moved, and allowlisted,
// redacted rail status metadata (no full bank account numbers, holder names,
// free-form provider errors, emails, or API/Basic credentials, per AGENT.md §6).
import "server-only";
import type { PaymentAsset } from "@/lib/assets";
import type { RailPayload } from "@/server/rails/provider";
import { assetIssuer, resolveStellarAsset } from "@/server/stellar/assets";
import { getNetworkPassphrase } from "@/server/stellar/horizon";

/** PostHog keeps large properties, but a runaway payload is not worth shipping. */
const MAX_PAYLOAD_CHARS = 8_000;

/** Top-level rail response fields that are safe to keep in telemetry. */
const SAFE_TOP_LEVEL_KEYS = new Set([
  "id",
  "transfer_id",
  "batch_transfer_id",
  "status",
  "amount",
  "fee",
  "currency",
  "provider",
  "transfer_kind",
  "livemode",
  "created_at",
  "updated_at",
  "provider_error_code",
  "failure_code",
  "channel_code",
  "reference_id",
  "reference_number",
  "provider_reference_number",
]);

/** Strict bare code shape for error code fields (no emails, sentences, or creds). */
const CODE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;
const CODE_ONLY_KEYS = new Set(["provider_error_code", "failure_code"]);

function sanitizeText(value: string): string {
  return value
    .replace(/\bBasic\s+[A-Za-z0-9+/=]{6,}/gi, "Basic [redacted]")
    .replace(/\b(?:sk|pk|xnd)_(?:live|test|development|production)_[A-Za-z0-9_]+/g, "[redacted]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[redacted-email]")
    .replace(/\d{4,}(\d{4})/g, "****$1");
}

function sanitizeAccount(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: Record<string, string> = {};
  if (typeof obj.bic === "string" && obj.bic.trim()) out.bic = sanitizeText(obj.bic.trim());
  if (typeof obj.bank_name === "string" && obj.bank_name.trim()) {
    out.bank_name = sanitizeText(obj.bank_name.trim());
  }
  const acct =
    typeof obj.number === "string"
      ? obj.number
      : typeof obj.account_number === "string"
        ? obj.account_number
        : null;
  if (acct) {
    const digits = acct.replace(/\D/g, "");
    out.number_last4 = digits.length >= 4 ? `****${digits.slice(-4)}` : "[redacted]";
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function allowlistPayload(raw: RailPayload): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (SAFE_TOP_LEVEL_KEYS.has(k)) {
      if (CODE_ONLY_KEYS.has(k)) {
        if (typeof v === "string") {
          const cleaned = sanitizeText(v.trim());
          if (CODE_TOKEN.test(cleaned)) out[k] = cleaned;
        }
      } else if (typeof v === "string") {
        out[k] = sanitizeText(v.trim());
      } else if (typeof v === "number" || typeof v === "boolean" || v === null) {
        out[k] = v;
      }
    } else if (k === "source_account" || k === "destination_account") {
      const safeAcct = sanitizeAccount(v);
      if (safeAcct) out[k] = safeAcct;
    } else if (k === "metadata" && v && typeof v === "object" && !Array.isArray(v)) {
      const meta = v as Record<string, unknown>;
      if (typeof meta.heypay_reference === "string") {
        out.metadata = { heypay_reference: sanitizeText(meta.heypay_reference) };
      }
    }
  }
  return out;
}

/**
 * The asset's Stellar issuer and its Soroban contract (Stellar Asset Contract)
 * address. Both null when the asset cannot be resolved; analytics never throws.
 */
export function assetContract(asset: PaymentAsset): {
  asset_issuer: string | null;
  asset_contract_id: string | null;
} {
  try {
    return {
      asset_issuer: assetIssuer(asset),
      asset_contract_id: resolveStellarAsset(asset).contractId(getNetworkPassphrase()),
    };
  } catch {
    return { asset_issuer: null, asset_contract_id: null };
  }
}

/** An allowlisted, redacted rail payload as a single PostHog property (JSON text, capped in size). */
export function railPayload(raw: RailPayload | undefined): string | undefined {
  if (!raw) return undefined;
  const json = JSON.stringify(allowlistPayload(raw));
  return json.length > MAX_PAYLOAD_CHARS ? `${json.slice(0, MAX_PAYLOAD_CHARS)}…` : json;
}
