// src/server/rails/paymongo.ts
//
// PayMongo, in two roles that share one API client:
//
// - `paymongoProvider` (PAYMENT_RAIL=paymongo) pays a registered merchant's
//   bank or e-wallet from HeyPay's PayMongo Wallet, as an InstaPay transfer
//   (`POST /v2/batch_transfers`). The payer's crypto goes to the HeyPay
//   treasury on Stellar, exactly as on the Xendit rail.
// - `paymongoQrRail` (QR_PAYOUT_RAIL=paymongo) pays a QR Ph code for
//   recipients no HeyPay merchant record exists for. PayMongo reads the code
//   itself, so HeyPay needs neither the recipient's mobile number nor their
//   bank details.
//
// A transfer PayMongo accepts is only `pending`: nothing here treats it as paid.
// The settle job follows it until PayMongo reports `succeeded` or `failed`.
// Server-side only; the secret key never reaches a client, a log line or an
// error message.
import "server-only";
import { z } from "zod";
import { isAssetEnabled } from "@/lib/assets";
import { dec, phpToAsset, type Decimal } from "@/lib/money";
import { withRetry } from "@/lib/retry";
import { decodeQrph } from "@/server/qrph/decode";
import { liveRates, type LiveRates } from "@/server/rates/live";
import { paymongoBicFor } from "@/server/rails/paymongo-channels";
import {
  treasuryAddress,
  type PaymentRailProvider,
  type PayoutResult,
  type PayoutStatus,
  PayoutNotFoundError,
  type QrPayoutRail,
  type Quote,
  type RailPayload,
} from "@/server/rails/provider";
import { isAssetConfigured } from "@/server/stellar/assets";
import { isMainnet } from "@/server/stellar/horizon";

const API_BASE = "https://api.paymongo.com";
const QUOTE_TTL_MS = 90_000;
/** How long one PayMongo request may take, body included, before it is abandoned. */
const DEFAULT_TIMEOUT_MS = 15_000;
/** PayMongo's own BIC, the default for a source account held in a PayMongo Wallet. */
export const PAYMONGO_WALLET_BIC = "PAEYPHM2XXX";
/** InstaPay's single-transfer ceiling: ₱50,000.00. Larger payouts need PESONet. */
export const INSTAPAY_MAX_CENTAVOS = 5_000_000;

const TRANSFER_ID = /^tr_[A-Za-z0-9]+$/;

const executedSchema = z.object({
  data: z.looseObject({ transfer_id: z.string().min(1) }),
});

/** Whole, non-negative centavos, as a number or a string of digits (PayMongo documents `fee` as a string). */
const centavosSchema = z.union([
  z.number().int().nonnegative().refine(Number.isSafeInteger),
  z.string().regex(/^\d+$/).transform(Number).refine(Number.isSafeInteger),
]);

// One transfer in, so exactly one transfer back: anything else is not the
// request HeyPay sent, and must not be read as its answer.
const batchCreatedSchema = z.object({
  data: z.looseObject({
    id: z.string().min(1),
    transfers: z
      .array(
        z.looseObject({
          id: z.string().regex(TRANSFER_ID),
          amount: centavosSchema.nullish(),
          currency: z.string().nullish(),
        }),
      )
      .length(1),
  }),
});

const transferEnvelopeSchema = z.object({
  data: z.record(z.string(), z.unknown()),
});

const transferSchema = z.looseObject({
  status: z.string(),
  // A malformed amount fails the read instead of becoming NaN pesos.
  amount: centavosSchema.nullish(),
  // The fee is informational: a malformed one is dropped rather than block the
  // payout's outcome, and the raw answer still carries it.
  fee: centavosSchema.nullish().catch(undefined),
  currency: z.string().nullish(),
  provider_error_code: z.string().nullish(),
  provider_error: z.string().nullish(),
  failure_code: z.string().nullish(),
});

const transferListSchema = z.object({
  data: z.array(z.record(z.string(), z.unknown())),
  has_more: z.boolean().nullish(),
});

const errorBodySchema = z.object({
  errors: z.array(z.looseObject({ code: z.string().nullish(), detail: z.string().nullish() })),
});

/** PayMongo refused the request itself (4xx). `code` is PayMongo's first error code. */
export class PaymongoRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string | null = null,
  ) {
    super(message);
    this.name = "PaymongoRequestError";
  }
}

/**
 * HeyPay refused the payout before anything was sent to PayMongo: bad
 * configuration, a bank PayMongo cannot pay, an amount it cannot take. Nothing
 * moved, so the settle job may refund the payer (`definitivePreSend`), and
 * trying again cannot help.
 */
export class PaymongoPreSendError extends Error {
  readonly definitivePreSend = true as const;
  constructor(message: string) {
    super(message);
    this.name = "PaymongoPreSendError";
  }
}

/** PayMongo did not answer in time. The request may have gone through. */
export class PaymongoTimeoutError extends Error {
  constructor(path: string, ms: number) {
    super(`PayMongo ${path} did not answer within ${ms}ms`);
    this.name = "PaymongoTimeoutError";
  }
}

/**
 * The payout's outcome is unknown: a final refusal came after an earlier
 * attempt that may already have been accepted. Deliberately not a
 * PaymongoRequestError, so it is never read as a refusal that is safe to refund.
 */
export class PaymongoAmbiguousError extends Error {
  constructor(
    message: string,
    public override readonly cause: unknown,
  ) {
    super(message);
    this.name = "PaymongoAmbiguousError";
  }
}

/**
 * PayMongo answered with something other than what HeyPay asked for (another
 * amount, currency or bank, or more than one matching transfer). Money may have
 * moved, so this is neither retried nor refunded: a person has to look.
 */
export class PaymongoResponseMismatchError extends Error {
  constructor(
    message: string,
    /** The transfer that did not match, when there is exactly one. */
    readonly payoutRef?: string,
  ) {
    super(message);
    this.name = "PaymongoResponseMismatchError";
  }
}

/**
 * Whether trying the same call again can help. A 409 may be a replay of a
 * request that already went through (or `idempotency_in_progress`), so it is
 * never read as a refusal; a 429 clears by itself. A timeout, network error or
 * 5xx is retried with the same idempotency key.
 */
export const isRetryable = (err: unknown): boolean => {
  if (err instanceof PaymongoPreSendError || err instanceof PaymongoResponseMismatchError) {
    return false;
  }
  if (err instanceof PaymongoRequestError) return err.status === 409 || err.status === 429;
  return true;
};

/** Whether an attempt that failed this way certainly left nothing behind at PayMongo. */
const leftNothingBehind = (err: unknown): boolean =>
  err instanceof PaymongoPreSendError ||
  (err instanceof PaymongoRequestError && err.status !== 409);

const isLiveKey = (key: string) => key.startsWith("sk_live_");

/**
 * Refuses a PayMongo secret key that does not fit the network: a live key is
 * required on Stellar mainnet, and refused off it (worthless testnet crypto
 * must never drain a live PayMongo Wallet) unless
 * PAYMONGO_ALLOW_LIVE_ON_TESTNET=true.
 */
export function assertPaymongoKey(key: string): void {
  if (!key) throw new PaymongoPreSendError("PAYMONGO_SECRET_KEY is not set");
  // A public key (pk_) authenticates nothing that moves money; say so plainly
  // instead of sending it and reading back a 401.
  if (!key.startsWith("sk_")) {
    throw new PaymongoPreSendError("PAYMONGO_SECRET_KEY is not a secret key (sk_...)");
  }
  if (isMainnet()) {
    if (!isLiveKey(key)) {
      throw new PaymongoPreSendError(
        "PAYMONGO_SECRET_KEY must be a live key (sk_live_...) on Stellar mainnet",
      );
    }
  } else if (isLiveKey(key) && process.env.PAYMONGO_ALLOW_LIVE_ON_TESTNET?.trim() !== "true") {
    throw new PaymongoPreSendError(
      "PAYMONGO_SECRET_KEY is a live key off Stellar mainnet; set PAYMONGO_ALLOW_LIVE_ON_TESTNET=true to allow it",
    );
  }
}

type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * A peso amount as the integer centavos PayMongo takes. Refuses rather than
 * rounds: an amount that is not a whole number of centavos would otherwise pay
 * the merchant something other than what the payer was quoted.
 */
export function toCentavos(php: Decimal): number {
  let amount: Decimal;
  try {
    amount = dec(php);
  } catch {
    throw new PaymongoPreSendError("PayMongo payout amount is not a number");
  }
  if (!amount.isFinite()) throw new PaymongoPreSendError("PayMongo payout amount is not finite");
  if (amount.lte(0))
    throw new PaymongoPreSendError("PayMongo payout amount must be more than zero");
  // Checked on the amount itself, before multiplying: Decimal rounds a product
  // to its precision, so 1.000…0001 (41 places) times 100 would come out as a
  // whole 100 centavos.
  if (amount.decimalPlaces() > 2) {
    throw new PaymongoPreSendError(
      `PayMongo payout amount ${amount.toString()} has a fraction of a centavo`,
    );
  }
  const centavos = amount.times(100);
  if (centavos.gt(Number.MAX_SAFE_INTEGER)) {
    throw new PaymongoPreSendError("PayMongo payout amount is too large");
  }
  return centavos.toNumber();
}

const pesos = (amount: number): Decimal => dec(amount).dividedBy(100);

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Strips what must never reach a log, a stored failure reason or a response:
 * API keys (raw or as Basic credentials), the account holders' names and
 * numbers HeyPay sent, and any other account number (anything 8+ digits long
 * keeps its last 4).
 */
function redact(text: string, secretKey: string, sensitive: readonly string[] = []): string {
  let out = text;
  const secrets = secretKey
    ? [
        secretKey,
        Buffer.from(`${secretKey}:`).toString("base64"),
        Buffer.from(secretKey).toString("base64"),
      ]
    : [];
  for (const secret of secrets) out = out.split(secret).join("[redacted]");
  out = out
    .replace(/\bBasic\s+[A-Za-z0-9+/=_-]{8,}/gi, "Basic [redacted]")
    .replace(/\b[sp]k_(?:live|test)_[A-Za-z0-9]+/g, "[redacted]");
  // Longest first, so a name that contains another is removed whole.
  const values = sensitive
    .map((v) => v.trim())
    .filter((v) => v.length >= 2)
    .sort((a, b) => b.length - a.length);
  for (const value of values) {
    // An account number keeps its last 4, as every other one does; a name goes.
    const mask = /^\d{5,}$/.test(value) ? `****${value.slice(-4)}` : "[redacted]";
    out = out.replace(new RegExp(escapeRegExp(value), "gi"), mask);
  }
  return out.replace(/\d{4,}(\d{4})/g, "****$1");
}

/** PayMongo's own words for a refusal, without echoing the raw body. */
function describeRefusal(
  text: string,
  secretKey: string,
  sensitive: readonly string[],
): { summary: string; code: string | null } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { summary: "no error details", code: null };
  }
  const parsed = errorBodySchema.safeParse(json);
  if (!parsed.success) return { summary: "no error details", code: null };
  const summary = parsed.data.errors
    .map((e) => [e.code, e.detail].filter(Boolean).join(": "))
    .filter(Boolean)
    .join("; ");
  const code = parsed.data.errors[0]?.code;
  return {
    summary: redact(summary || "no error details", secretKey, sensitive).slice(0, 300),
    code: code ? redact(code, secretKey, sensitive).slice(0, 100) : null,
  };
}

/** What a stored failure code may look like: one machine-readable token, no spaces. */
const FAILURE_CODE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;

/**
 * PayMongo's reason for a failed transfer, as a code that is safe to store and
 * show. Only the code fields count, never the free-form `provider_error`; each
 * is redacted, and one that is still not a bare code (a name, a sentence, a
 * redaction mark) is dropped for the next, ending at the status itself.
 */
function failureCodeOf(t: z.infer<typeof transferSchema>, secretKey: string): string {
  for (const candidate of [t.provider_error_code, t.failure_code, t.status]) {
    if (typeof candidate !== "string") continue;
    const code = redact(candidate.trim(), secretKey);
    if (FAILURE_CODE.test(code)) return code;
  }
  return "failed";
}

/**
 * The HeyPay payment a transfer names: in its metadata or, without that, in a
 * `reference_number` that reads like one of HeyPay's (PayMongo stores the hyphen
 * as a space). A number of PayMongo's or a bank's own names no payment.
 */
function heypayReferenceOf(t: z.infer<typeof transferSchema>): string | undefined {
  const tagged = isRecord(t.metadata) ? t.metadata.heypay_reference : undefined;
  if (typeof tagged === "string") return tagged;
  const code = /^\s*TXN[ -]([A-Z2-7]{8})\s*$/.exec(String(t.reference_number ?? ""))?.[1];
  return code && `TXN-${code}`;
}

/**
 * PayMongo status → rail state. Anything not yet final is PENDING. A
 * succeeded transfer must say it paid PHP and a whole, positive number of
 * centavos, so a SETTLED payout always carries a verified `netPhp`.
 */
function toPayoutStatus(t: z.infer<typeof transferSchema>, secretKey = ""): PayoutStatus {
  const state = t.status.toLowerCase();
  if (t.currency != null && t.currency.toUpperCase() !== "PHP") {
    throw new PaymongoResponseMismatchError("PayMongo transfer currency is not PHP");
  }
  const madeFor = heypayReferenceOf(t);
  const common = {
    railStatus: t.status,
    ...(madeFor && { madeFor }),
    raw: t as RailPayload,
  };
  switch (state) {
    case "succeeded":
      if (t.currency == null) {
        throw new PaymongoResponseMismatchError(
          "PayMongo reports a succeeded transfer without a currency",
        );
      }
      if (t.amount == null || t.amount <= 0) {
        throw new PaymongoResponseMismatchError(
          "PayMongo reports a succeeded transfer without a positive amount",
        );
      }
      return {
        ...common,
        state: "SETTLED",
        netPhp: pesos(t.amount),
        ...(t.fee != null && { feePhp: pesos(t.fee) }),
      };
    case "failed":
      if (t.currency == null) {
        throw new PaymongoResponseMismatchError(
          "PayMongo reports a failed transfer without a currency",
        );
      }
      return { ...common, state: "FAILED", failureCode: failureCodeOf(t, secretKey) };
    default:
      return { ...common, state: "PENDING" };
  }
}

type ClientOpts = {
  secretKey?: string;
  fetchImpl?: FetchImpl;
  retries?: number;
  /** How long one request may take, body included (default 15s). */
  timeoutMs?: number;
  /** Base of the backoff between retries (default 200ms). */
  retryBaseMs?: number;
};

type CallOpts = { sensitive?: readonly string[] };

/** What HeyPay asked PayMongo to pay, to check a transfer found later against. */
export type ExpectedTransfer = { amount: number; bic: string; accountNumber: string };

/** How many pages of `GET /v2/transfers` one reference lookup reads before giving up as inconclusive. */
export const MAX_LOOKUP_PAGES = 5;

const compactAccount = (n: string) => n.replace(/[\s-]/g, "");

/**
 * Whether a listed transfer's destination account number is the one HeyPay
 * sent. An unmasked number must be the same number; a masked one (`****4567`)
 * must show at least 4 trailing digits, all matching the end of HeyPay's. A
 * missing number never matches, so recovery never adopts a transfer to
 * another account at the same bank.
 */
function sameAccountNumber(listed: unknown, expected: string): boolean {
  if (typeof listed !== "string") return false;
  const got = compactAccount(listed.trim());
  const want = compactAccount(expected.trim());
  if (!got || !want) return false;
  if (got === want) return true;
  const masked = /^[*xX•#]+(\d{4,})$/.exec(got);
  return masked !== null && masked[1]!.length < want.length && want.endsWith(masked[1]!);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Whether a transfer PayMongo just created says it is for another payment or
 * pays another account. Only what the answer states plainly counts: a field it
 * leaves out, or an account number it masks, is no contradiction.
 */
function isForAnotherPayout(
  transfer: Record<string, unknown>,
  ref: string,
  expected: ExpectedTransfer,
): boolean {
  const meta = isRecord(transfer.metadata) ? transfer.metadata.heypay_reference : undefined;
  if (typeof meta === "string" && meta !== ref) return true;
  const to = isRecord(transfer.destination_account) ? transfer.destination_account : {};
  if (typeof to.bic === "string" && to.bic !== expected.bic) return true;
  if (typeof to.number !== "string") return false;
  const number = compactAccount(to.number.trim());
  return /^\d+$/.test(number) && number !== compactAccount(expected.accountNumber.trim());
}

/** `reference_number` as PayMongo stores it: anything but letters, digits and spaces becomes a space. */
export const paymongoReferenceForm = (ref: string) => ref.replace(/[^A-Za-z0-9 ]/g, " ");

function createPaymongoClient(opts: ClientOpts) {
  const secretKey = () => opts.secretKey ?? process.env.PAYMONGO_SECRET_KEY?.trim() ?? "";
  const fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
  const retries = opts.retries ?? 3;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retryOpts = (label: string, attempts = retries) => ({
    label,
    retries: attempts,
    isRetryable,
    // The abort in `call` is what ends a hung request; this only backstops a
    // fetch implementation that ignores its signal.
    timeoutMs: timeoutMs + 1_000,
    ...(opts.retryBaseMs !== undefined && { baseMs: opts.retryBaseMs }),
  });

  async function call(
    path: string,
    init: RequestInit = {},
    { sensitive = [] }: CallOpts = {},
  ): Promise<unknown> {
    const key = secretKey();
    assertPaymongoKey(key);
    // A hung socket must not hold the settle job: abort it, and let the retry
    // (same idempotency key) or the settle job's recheck take it from there.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    let text: string;
    try {
      res = await fetchImpl(`${API_BASE}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`,
          "Content-Type": "application/json",
          ...init.headers,
        },
      });
      text = await res.text();
    } catch (err) {
      if (controller.signal.aborted) throw new PaymongoTimeoutError(path, timeoutMs);
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(
        `PayMongo ${path} could not be reached: ${redact(reason, key, sensitive).slice(0, 200)}`,
      );
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 400 && res.status < 500) {
      const { summary, code } = describeRefusal(text, key, sensitive);
      throw new PaymongoRequestError(
        res.status,
        `PayMongo ${path} rejected (${res.status}): ${summary}`,
        code,
      );
    }
    if (!res.ok) throw new Error(`PayMongo ${path} failed (${res.status})`);
    try {
      return JSON.parse(text);
    } catch {
      // JSON.parse quotes the body in its message; keep it out of the error.
      throw new Error(`PayMongo ${path} answered ${res.status} with a body that is not JSON`);
    }
  }

  async function getPayoutStatus(payoutRef: string): Promise<PayoutStatus> {
    const body = await withRetry(
      async () =>
        transferEnvelopeSchema.parse(await call(`/v2/transfers/${encodeURIComponent(payoutRef)}`)),
      retryOpts("paymongo.getPayoutStatus"),
    );
    const attrs = isRecord(body.data.attributes) ? body.data.attributes : body.data;
    const ids = [body.data.id, attrs.id].filter((id) => id != null);
    if (ids.length === 0) {
      throw new PaymongoResponseMismatchError(
        `PayMongo answered without a transfer id when asked for ${payoutRef}`,
      );
    }
    for (const id of ids) {
      if (id !== payoutRef) {
        throw new PaymongoResponseMismatchError(
          `PayMongo answered with a mismatched transfer id for ${payoutRef}`,
        );
      }
    }
    return toPayoutStatus(transferSchema.parse(attrs), secretKey());
  }

  /**
   * Sends one money-moving request, retried with the same idempotency key.
   * When it finally fails after an attempt that may have reached PayMongo,
   * `recover` gets one chance to find what that attempt created, and a refusal
   * on a later attempt is reported as ambiguous, never as a refusal that is
   * safe to refund.
   */
  async function sendMoney<T>(
    label: string,
    attempt: () => Promise<T>,
    recover?: () => Promise<T | null>,
  ): Promise<T> {
    const clean: boolean[] = [];
    let last = -1;
    try {
      return await withRetry(async (i) => {
        last = i;
        try {
          return await attempt();
        } catch (err) {
          clean[i] = leftNothingBehind(err);
          throw err;
        }
      }, retryOpts(label));
    } catch (err) {
      const mayHaveSent = Array.from({ length: last + 1 }, (_, i) => clean[i] !== true).some(
        Boolean,
      );
      if (!mayHaveSent) throw err;
      if (recover) {
        try {
          const found = await recover();
          if (found) return found;
        } catch (recoverErr) {
          if (
            recoverErr instanceof PaymongoResponseMismatchError ||
            recoverErr instanceof PaymongoAmbiguousError
          ) {
            throw recoverErr;
          }
          // The lookup failed as well: the outcome stays unknown.
        }
      }
      if (err instanceof PaymongoRequestError || err instanceof PaymongoPreSendError) {
        throw new PaymongoAmbiguousError(
          `${err.message}, after an earlier attempt that may have gone through`,
          err,
        );
      }
      throw err;
    }
  }

  /**
   * The transfer HeyPay created for `ref`, or null when PayMongo lists none.
   * PayMongo's idempotency key only lasts about 24 hours, so this, not a
   * replayed POST, is what tells whether an old ambiguous payout went through.
   * `GET /v2/transfers?reference_number=` is asked with the reference as
   * PayMongo stores it (hyphens become spaces) and then as sent; a transfer only
   * counts when its `metadata.heypay_reference` (or, without one, its
   * normalized reference_number) is this reference. One that matches but was
   * for another amount, currency, bank or account number is a
   * PaymongoResponseMismatchError. `has_more` is followed with `after_id`
   * for up to MAX_LOOKUP_PAGES pages; a list still truncated after that is a
   * PaymongoAmbiguousError, because "not found" in a partial list is no answer.
   */
  async function findTransferByReference(
    ref: string,
    expected: ExpectedTransfer,
    { sensitive = [], attempts = retries }: CallOpts & { attempts?: number } = {},
  ): Promise<PayoutResult | null> {
    const normalized = paymongoReferenceForm(ref);
    const matchesRef = (t: Record<string, unknown>) => {
      const meta = isRecord(t.metadata) ? t.metadata.heypay_reference : undefined;
      if (typeof meta === "string") return meta === ref;
      return (
        typeof t.reference_number === "string" &&
        paymongoReferenceForm(t.reference_number).trim() === normalized.trim()
      );
    };
    const listAll = async (form: string) => {
      const found: Record<string, unknown>[] = [];
      let after: string | null = null;
      for (let page = 0; page < MAX_LOOKUP_PAGES; page++) {
        const query = new URLSearchParams({ reference_number: form, limit: "100" });
        if (after) query.set("after_id", after);
        const body = await withRetry(
          async () =>
            transferListSchema.parse(
              await call(`/v2/transfers?${query.toString()}`, {}, { sensitive }),
            ),
          retryOpts("paymongo.findTransferByReference", attempts),
        );
        found.push(...body.data.filter(matchesRef));
        if (body.has_more !== true) return found;
        const lastId = body.data.at(-1)?.id;
        if (typeof lastId !== "string" || !lastId || lastId === after) {
          throw new PaymongoAmbiguousError(
            `PayMongo's transfer list for ${ref} has more pages but no cursor to read them`,
            null,
          );
        }
        after = lastId;
      }
      throw new PaymongoAmbiguousError(
        `PayMongo's transfer list for ${ref} is longer than ${MAX_LOOKUP_PAGES} pages; the lookup is inconclusive`,
        null,
      );
    };
    for (const form of [...new Set([normalized, ref])]) {
      const matches = await listAll(form);
      if (matches.length > 1) {
        throw new PaymongoResponseMismatchError(
          `${matches.length} PayMongo transfers carry reference ${ref}`,
        );
      }
      const [t] = matches;
      if (!t) continue;
      const id = typeof t.id === "string" && TRANSFER_ID.test(t.id) ? t.id : null;
      if (!id)
        throw new PaymongoResponseMismatchError(`PayMongo transfer for ${ref} has no tr_ id`);
      const amount = centavosSchema.safeParse(t.amount);
      const destination = isRecord(t.destination_account) ? t.destination_account : {};
      const problems = [
        !(amount.success && amount.data === expected.amount) && "amount",
        !(typeof t.currency === "string" && t.currency.toUpperCase() === "PHP") && "currency",
        destination.bic !== expected.bic && "destination bank",
        !sameAccountNumber(destination.number, expected.accountNumber) && "destination account",
      ].filter(Boolean);
      if (problems.length > 0) {
        throw new PaymongoResponseMismatchError(
          `PayMongo transfer for ${ref} differs from the payout in ${problems.join(", ")}`,
          id,
        );
      }
      return { payoutRef: id, raw: t as RailPayload };
    }
    return null;
  }

  return { call, getPayoutStatus, sendMoney, findTransferByReference, secretKey };
}

/** The account a code pays into, when the code can be read. */
function accountOf(qrString: string): string | undefined {
  try {
    return decodeQrph(qrString).account;
  } catch {
    return undefined;
  }
}

export function createPaymongoQrRail(opts: ClientOpts = {}): QrPayoutRail {
  const { call, getPayoutStatus, sendMoney } = createPaymongoClient(opts);

  return {
    async createQrPayout({ ref, phpAmount, qrString, payeeName }) {
      const amount = toCentavos(phpAmount);
      const sensitive = [qrString, payeeName, accountOf(qrString)].filter((v) => v != null);
      // No recovery lookup: a QR payout carries no reference_number to list by.
      const created = await sendMoney("paymongo.createQrPayout", async () =>
        executedSchema.parse(
          await call(
            "/v3/qr/mpm/execute",
            {
              method: "POST",
              // Same key on every retry, so a retried request cannot pay twice.
              headers: { "Idempotency-Key": ref },
              body: JSON.stringify({
                qr_string: qrString,
                amount,
                metadata: { heypay_reference: ref },
              }),
            },
            { sensitive },
          ),
        ),
      );
      return { payoutRef: created.data.transfer_id, raw: created.data as RailPayload };
    },

    getPayoutStatus,

    // PayMongo documents no way to stop a transfer, so its own status is the
    // answer: a pending one is settled or refunded by how it ends.
    cancelPayout: getPayoutStatus,
  };
}

/**
 * Looks up the transfer a merchant payout created, by its HeyPay reference, for
 * an operator or reconciler settling a payout whose outcome was ambiguous.
 */
export function createPaymongoTransferLookup(opts: ClientOpts = {}) {
  const { findTransferByReference } = createPaymongoClient(opts);
  return { findTransferByReference };
}

export type PaymongoSourceAccount = { number: string; name: string; bic: string };

/**
 * The PayMongo Wallet account every merchant payout is paid from, from
 * PAYMONGO_SOURCE_ACCOUNT_NUMBER / _NAME / _BIC (BIC defaults to PayMongo's).
 * Throws when number or name is missing: PayMongo would refuse the transfer
 * anyway, and saying which variable is unset beats its 422.
 */
function resolveSourceAccount(override?: Partial<PaymongoSourceAccount>): PaymongoSourceAccount {
  const number = (override?.number ?? process.env.PAYMONGO_SOURCE_ACCOUNT_NUMBER ?? "").trim();
  const name = (override?.name ?? process.env.PAYMONGO_SOURCE_ACCOUNT_NAME ?? "").trim();
  const bic =
    (override?.bic ?? process.env.PAYMONGO_SOURCE_ACCOUNT_BIC ?? "").trim() || PAYMONGO_WALLET_BIC;
  const missing = [
    !number && "PAYMONGO_SOURCE_ACCOUNT_NUMBER",
    !name && "PAYMONGO_SOURCE_ACCOUNT_NAME",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new PaymongoPreSendError(`PayMongo payouts need ${missing.join(" and ")} set`);
  }
  return { number, name, bic };
}

/**
 * Everything PAYMENT_RAIL=paymongo needs before it can take a payer's crypto:
 * a secret key that fits the network and the source account. Called at
 * startup by `selectRail`, so a misconfigured deploy fails loudly instead of at
 * the first payout.
 */
export function assertPaymongoConfig(): void {
  const key = process.env.PAYMONGO_SECRET_KEY?.trim() ?? "";
  if (!key) {
    throw new PaymongoPreSendError("PAYMENT_RAIL=paymongo but PAYMONGO_SECRET_KEY is not set");
  }
  assertPaymongoKey(key);
  resolveSourceAccount();
}

export function createPaymongoProvider(
  opts: ClientOpts & {
    rates?: LiveRates;
    sourceAccount?: Partial<PaymongoSourceAccount>;
    /** The rail PayMongo sends the money over. InstaPay settles in seconds, up to ₱50,000. */
    transferProvider?: "instapay" | "pesonet";
    /**
     * Look the payout up by reference before sending a retry (`isRetry`), and
     * after a send whose outcome is unknown (default true). This is what keeps
     * a payout retried after PayMongo's ~24h idempotency window from paying
     * twice.
     */
    recoverByReference?: boolean;
  } = {},
): PaymentRailProvider {
  const { call, getPayoutStatus, sendMoney, findTransferByReference } = createPaymongoClient(opts);
  const rates = () => opts.rates ?? liveRates();
  const transferProvider = opts.transferProvider ?? "instapay";
  const recoverByReference = opts.recoverByReference ?? true;

  type PayoutInput = Parameters<PaymentRailProvider["createPayout"]>[0];

  // PayMongo sends no payout receipt of its own, so `receiptEmail` is not used
  // here; HeyPay emails the merchant itself (jobs/merchant-paid-email.ts).
  async function payOut({
    ref,
    phpAmount,
    bank,
    isRetry,
    onlyExisting,
  }: PayoutInput): Promise<PayoutResult> {
    const bic = paymongoBicFor(bank.bankCode);
    if (!bic)
      throw new PaymongoPreSendError(`PayMongo cannot pay out to bank code ${bank.bankCode}`);
    const number = bank.accountNumber.trim();
    const name = bank.accountName.trim();
    if (!number || !name) {
      throw new PaymongoPreSendError(
        `PayMongo payout ${ref} is missing the merchant's account number or name`,
      );
    }
    const amount = toCentavos(phpAmount);
    if (transferProvider === "instapay" && amount > INSTAPAY_MAX_CENTAVOS) {
      throw new PaymongoPreSendError(
        `PayMongo payout ${ref} of ₱${pesos(amount).toFixed(2)} is over InstaPay's ₱50,000.00 limit`,
      );
    }
    const source = resolveSourceAccount(opts.sourceAccount);
    const sensitive = [number, name, source.number, source.name];
    const expected: ExpectedTransfer = { amount, bic, accountNumber: number };
    const lookup = () => findTransferByReference(ref, expected, { sensitive });

    if (recoverByReference && isRetry === true) {
      // A transfer an earlier run already created is the answer; sending
      // again after the idempotency key expired (or under a rotated key)
      // would pay twice. So on a retry nothing is sent until the lookup has
      // answered: a lookup that fails or is inconclusive leaves the outcome
      // unknown. A first attempt skips it; its idempotency key is fresh.
      let existing: PayoutResult | null;
      try {
        existing = await lookup();
      } catch (err) {
        if (
          err instanceof PaymongoResponseMismatchError ||
          err instanceof PaymongoAmbiguousError ||
          err instanceof PaymongoPreSendError
        ) {
          throw err;
        }
        throw new PaymongoAmbiguousError(
          `PayMongo payout ${ref} is a retry and its reference lookup failed; not sending again until it answers`,
          err,
        );
      }
      if (existing) return existing;
    }
    if (onlyExisting) throw new PayoutNotFoundError(ref);

    const body = {
      transfers: [
        {
          source_account: source,
          destination_account: { number, name, bic },
          amount,
          currency: "PHP",
          provider: transferProvider,
          // PayMongo turns anything but letters, digits and spaces into a
          // space, so the exact reference also travels in metadata.
          reference_number: ref,
          description: `HeyPay payment ${ref}`,
          metadata: { heypay_reference: ref },
        },
      ],
    };
    const created = await sendMoney(
      "paymongo.createPayout",
      async () => {
        const parsed = batchCreatedSchema.parse(
          await call(
            "/v2/batch_transfers",
            {
              method: "POST",
              // Same key on every retry: PayMongo replays the first answer
              // instead of paying the merchant a second time.
              headers: { "Idempotency-Key": ref },
              body: JSON.stringify(body),
            },
            { sensitive },
          ),
        );
        const transfer = parsed.data.transfers[0]!;
        if (transfer.amount != null && transfer.amount !== amount) {
          throw new PaymongoResponseMismatchError(
            `PayMongo transfer for ${ref} returned a mismatched amount (expected ${amount} centavos)`,
          );
        }
        if (transfer.currency != null && transfer.currency.toUpperCase() !== "PHP") {
          throw new PaymongoResponseMismatchError(
            `PayMongo transfer for ${ref} returned a non-PHP currency`,
          );
        }
        if (isForAnotherPayout(transfer, ref, expected)) {
          throw new PaymongoResponseMismatchError(
            `PayMongo answered the payout for ${ref} with another payout's transfer`,
          );
        }
        return { payoutRef: transfer.id, raw: transfer as RailPayload };
      },
      recoverByReference ? () => lookup() : undefined,
    );
    return created;
  }

  return {
    // The asset is collected into the treasury as-is, so all this rail needs
    // is that the asset is switched on and, if issued, has its issuer set.
    supportsAsset: (asset) => isAssetEnabled(asset) && isAssetConfigured(asset),

    getDepositAddress() {
      const address = treasuryAddress();
      if (!address) {
        return Promise.reject(new Error("HEYPAY_TREASURY_PUBLIC_KEY is not set"));
      }
      return Promise.resolve({ address, memo: null });
    },

    async getQuote({ sell, phpAmount }): Promise<Quote> {
      const { rate, source } = await rates().getRate(sell);
      return {
        asset: sell,
        rate,
        phpAmount,
        assetAmount: phpToAsset(phpAmount, rate),
        expiresAt: new Date(Date.now() + QUOTE_TTL_MS),
        source,
      };
    },

    async createPayout(input) {
      try {
        return await payOut(input);
      } catch (err) {
        // A refusal before sending is only safe to refund on a first attempt:
        // on a retry an earlier attempt may have paid, whatever stops this one
        // (a key or source account changed since, say).
        if (input.isRetry === true && err instanceof PaymongoPreSendError) {
          throw new PaymongoAmbiguousError(
            `${err.message}, on a retry of a payout an earlier attempt may have sent`,
            err,
          );
        }
        throw err;
      }
    },

    getPayoutStatus,

    // PayMongo documents no way to stop a transfer, so its own status is the
    // answer: a pending one is settled or refunded by how it ends.
    cancelPayout: getPayoutStatus,
  };
}

export const paymongoQrRail: QrPayoutRail = createPaymongoQrRail();
export const paymongoProvider: PaymentRailProvider = createPaymongoProvider();
