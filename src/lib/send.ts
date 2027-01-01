// What the send API accepts and returns, shared by the routes and the send screen.
import { z } from "zod";
import { swapAmountSchema, swapAssetSchema } from "./swap";

export const sendAssetSchema = swapAssetSchema;
export type SendAsset = z.infer<typeof sendAssetSchema>;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** First byte of an account address, the one that makes it start with G. */
const ACCOUNT_VERSION = 6 << 3;

/**
 * Whether 56 base32 characters are an account address: the version byte, 32 bytes
 * of key and a CRC-16 of both, which catches a mistyped character. Done here
 * because the Stellar SDK's own check would bring the whole SDK to the browser.
 */
function isAccountAddress(address: string): boolean {
  const bytes: number[] = [];
  let bits = 0;
  let pending = 0;
  for (const char of address) {
    pending = (pending << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits < 8) continue;
    bits -= 8;
    bytes.push(pending >> bits);
    pending &= (1 << bits) - 1;
  }
  let crc = 0;
  for (const byte of bytes.slice(0, -2)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  const [low, high] = bytes.slice(-2);
  return bytes[0] === ACCOUNT_VERSION && low === (crc & 0xff) && high === crc >> 8;
}

/** What is wrong with an address, in words for the person who typed it; null when nothing is. */
function addressProblem(address: string): string | null {
  if (/^S[A-Z2-7]{55}$/.test(address)) {
    return "That is a secret key. Never share it with anyone. Use the address that starts with G.";
  }
  if (/^M[A-Z2-7]{68}$/.test(address)) {
    return "HeyPay cannot send to an address that starts with M. Use the address that starts with G.";
  }
  if (/^C[A-Z2-7]{55}$/.test(address)) {
    return "That is a contract, not a wallet. Use the address that starts with G.";
  }
  if (!/^G[A-Z2-7]{55}$/.test(address)) {
    return "That is not a Stellar address. It starts with G and has 56 characters.";
  }
  return isAccountAddress(address) ? null : "This address has a mistake in it. Copy it again.";
}

export const sendDestinationSchema = z
  .string()
  .trim()
  .superRefine((address, ctx) => {
    const message = addressProblem(address);
    if (message) ctx.addIssue({ code: "custom", message });
  });

const MAX_MEMO_ID = BigInt("18446744073709551615"); // 64 bits, unsigned

/** The note a payment carries. Exchanges use it to tell whose deposit it is. */
export const sendMemoSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"),
    value: z
      .string()
      .trim()
      .min(1)
      .refine(
        (v) => new TextEncoder().encode(v).length <= 28,
        "That memo is too long. It can have up to 28 characters.",
      ),
  }),
  z.object({
    type: z.literal("id"),
    value: z
      .string()
      .trim()
      // No zeros in front: the network keeps the number, so they would be lost.
      .regex(/^(0|[1-9]\d{0,19})$/, { error: "A number memo can only have digits.", abort: true })
      .refine((v) => BigInt(v) <= MAX_MEMO_ID, "That number is too big for a memo."),
  }),
]);
export type SendMemo = z.infer<typeof sendMemoSchema>;

/** One send, as the payer typed it. */
export const sendDetailsSchema = z.object({
  asset: sendAssetSchema,
  amount: swapAmountSchema,
  destination: sendDestinationSchema,
  memo: sendMemoSchema.nullable(),
});
export type SendDetails = z.infer<typeof sendDetailsSchema>;

export const sendRequestSchema = sendDetailsSchema.extend({
  /** Names one confirmed review, so that asking twice sends once. */
  requestId: z.uuid(),
  /** Left out by an account made with Google, which has none. */
  password: z.string().max(200).optional(),
});

/** A send that would go through right now, as the review shows it. */
export type SendCheckResponse = SendDetails & {
  feeXlm: string;
  /** The address has no account yet, and this send opens it. */
  opensAccount: boolean;
};

export type SendResponse = {
  txHash: string;
  txUrl: string;
  asset: SendAsset;
  amount: string;
  destination: string;
};

/** Why a send was refused, in the error's details for the screen to act on. */
export type SendRefusal =
  | "own_address"
  | "asset_issuer"
  | "account_missing"
  | "destination_no_trustline"
  | "memo_required"
  | "insufficient_balance"
  | "insufficient_fee"
  | "request_reused"
  | "failed"
  /** The same request is being worked on right now. */
  | "in_progress"
  | "unconfirmed";
