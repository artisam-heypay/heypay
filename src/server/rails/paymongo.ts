// src/server/rails/paymongo.ts
//
// Pays a QR Ph code from HeyPay's PayMongo Wallet, for recipients no HeyPay
// merchant record exists for. PayMongo reads the code itself, so HeyPay needs
// neither the recipient's mobile number nor their bank details.
//
// A transfer PayMongo accepts is only `pending`: nothing here treats it as paid.
// The settle job follows it until PayMongo reports `succeeded` or `failed`.
// Server-side only; the secret key never reaches a client.
import "server-only";
import { z } from "zod";
import { dec, type Decimal } from "@/lib/money";
import { withRetry } from "@/lib/retry";
import type { PayoutStatus, QrPayoutRail, RailPayload } from "@/server/rails/provider";

const API_BASE = "https://api.paymongo.com";

const executedSchema = z.object({
  data: z.looseObject({ transfer_id: z.string().min(1) }),
});

const transferEnvelopeSchema = z.object({
  data: z.record(z.string(), z.unknown()),
});

const transferSchema = z.looseObject({
  status: z.string(),
  amount: z.coerce.number().nullish(),
  fee: z.coerce.number().nullish(),
  provider_error_code: z.string().nullish(),
  provider_error: z.string().nullish(),
  failure_code: z.string().nullish(),
});

/** PayMongo refused the request itself (4xx). */
export class PaymongoRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "PaymongoRequestError";
  }
}

/**
 * Whether trying the same call again can help. A 409 may be a replay of a
 * request that already went through, so it is never read as a refusal; a 429
 * clears by itself.
 */
const isRetryable = (err: unknown): boolean =>
  !(err instanceof PaymongoRequestError) || err.status === 409 || err.status === 429;

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

const centavos = (php: Decimal): number => Number(php.times(100).toFixed(0));
const pesos = (amount: number): Decimal => dec(amount).dividedBy(100);

/** PayMongo status → rail state. Anything not yet final is PENDING. */
function toPayoutStatus(t: z.infer<typeof transferSchema>): PayoutStatus {
  const common = { railStatus: t.status, raw: t as RailPayload };
  switch (t.status.toLowerCase()) {
    case "succeeded":
      return {
        ...common,
        state: "SETTLED",
        ...(t.amount != null && { netPhp: pesos(t.amount) }),
        ...(t.fee != null && { feePhp: pesos(t.fee) }),
      };
    case "failed":
      return {
        ...common,
        state: "FAILED",
        failureCode: t.provider_error_code ?? t.failure_code ?? t.provider_error ?? t.status,
      };
    default:
      return { ...common, state: "PENDING" };
  }
}

export function createPaymongoQrRail(
  opts: { secretKey?: string; fetchImpl?: FetchImpl; retries?: number } = {},
): QrPayoutRail {
  const secretKey = () => opts.secretKey ?? process.env.PAYMONGO_SECRET_KEY?.trim() ?? "";
  const fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
  const retries = opts.retries ?? 3;

  async function call(path: string, init: RequestInit = {}): Promise<unknown> {
    const key = secretKey();
    if (!key) throw new Error("PAYMONGO_SECRET_KEY is not set");
    const res = await fetchImpl(`${API_BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`,
        "Content-Type": "application/json",
        ...init.headers,
      },
    });
    const text = await res.text();
    if (res.status >= 400 && res.status < 500) {
      throw new PaymongoRequestError(
        res.status,
        `PayMongo ${path} rejected (${res.status}): ${text.slice(0, 500)}`,
      );
    }
    if (!res.ok) throw new Error(`PayMongo ${path} failed (${res.status})`);
    return JSON.parse(text);
  }

  async function getPayoutStatus(payoutRef: string): Promise<PayoutStatus> {
    const body = await withRetry(
      async () =>
        transferEnvelopeSchema.parse(await call(`/v2/transfers/${encodeURIComponent(payoutRef)}`)),
      { label: "paymongo.getPayoutStatus", retries, isRetryable },
    );
    return toPayoutStatus(transferSchema.parse(body.data.attributes ?? body.data));
  }

  return {
    async createQrPayout({ ref, phpAmount, qrString }) {
      const created = await withRetry(
        async () =>
          executedSchema.parse(
            await call("/v3/qr/mpm/execute", {
              method: "POST",
              // Same key on every retry, so a retried request cannot pay twice.
              headers: { "Idempotency-Key": ref },
              body: JSON.stringify({
                qr_string: qrString,
                amount: centavos(phpAmount),
                metadata: { heypay_reference: ref },
              }),
            }),
          ),
        { label: "paymongo.createQrPayout", retries, isRetryable },
      );
      return { payoutRef: created.data.transfer_id, raw: created.data as RailPayload };
    },

    getPayoutStatus,

    // PayMongo documents no way to stop a transfer, so its own status is the
    // answer: a pending one is settled or refunded by how it ends.
    cancelPayout: getPayoutStatus,
  };
}

export const paymongoQrRail: QrPayoutRail = createPaymongoQrRail();
