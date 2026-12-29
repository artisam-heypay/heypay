import "server-only";
import jsQR from "jsqr";
import sharp from "sharp";
import { badRequest } from "@/lib/errors";
import { crcFits } from "./crc";
import { checkoutIdIn } from "./encode";
import { parseTemplate, parseTlv, toMap } from "./tlv";

export type QrphDecoded = {
  raw: string;
  payloadFormat: string;
  pointOfInit: "static" | "dynamic";
  merchantName?: string;
  merchantCity?: string;
  merchantId?: string;
  acquirerId?: string;
  /**
   * "personal" is a wallet or bank account's own receive code. Every other code is
   * "store", also one that lists more than one way to pay.
   */
  kind: "personal" | "store";
  /** Whether its format, its use (once or many times) and its country are filled in as the standard says. */
  wellFormed: boolean;
  /** The bank or e-wallet that holds the account, by its SWIFT code. */
  bic?: string;
  /** The account number the code pays into. */
  account?: string;
  country: string;
  currency: string;
  amountPhp?: string;
  /** The HeyPay checkout the code was made for. Not proof of one: look it up. */
  checkoutId?: string;
  crcValid: boolean;
};

const PHP_CURRENCY = "608";

/** The tag and the scheme name of a personal code. Store codes use tag 28 and "ph.ppmi.p2m". */
const PERSONAL_TAG = "27";
const PERSONAL_SCHEME = "com.p2pqrpay";

/** More than any QR Ph code holds: EMVCo stops at 512. */
const MAX_LENGTH = 1024;

// A payer and a shop owner both read these.
const NOT_QRPH = "This is not a QR Ph code. Check that you have the right code, then try again.";
const DAMAGED =
  "This QR Ph code is damaged or was not read in full. Scan it again, or ask for a new one.";

/** A SWIFT code of a Philippine institution, e.g. GXCHPHM2XXX. */
const PH_BIC = /^[A-Z0-9]{4}PH[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/;

/**
 * What tells this code's owner apart from every other code. National QR Ph codes
 * put the institution's BIC in subtag 01, the same on every code it issues, so
 * the owner is the account after it, kept with the BIC because two banks can
 * number accounts alike. Other layouts carry their identifier in the first
 * subtag present.
 */
function ownerIdOf(sub: Record<string, string>): string | undefined {
  const first = sub["01"];
  if (first && PH_BIC.test(first)) {
    const account = sub["04"] ?? sub["03"] ?? sub["02"];
    return account ? `${first}:${account}` : first;
  }
  return first ?? sub["02"] ?? sub["03"];
}

/** The code with its checksum as the standard writes it: some issuers print it in lowercase. */
export function withStandardCrc(raw: string): string {
  return raw.slice(0, -4) + raw.slice(-4).toUpperCase();
}

export function decodeQrph(raw: string): QrphDecoded {
  const trimmed = raw.trim();
  // Every EMVCo code starts with its payload format, tag 00.
  if (!trimmed.startsWith("0002") || trimmed.length > MAX_LENGTH) throw badRequest(NOT_QRPH);
  // The database cannot store this character.
  if (trimmed.includes("\0")) throw badRequest(DAMAGED);
  // CRC is always the final tag: "63" "04" + 4 hex chars (8 chars total).
  if (trimmed.slice(-8, -4) !== "6304") throw badRequest(DAMAGED);
  // The checked part includes "6304".
  if (!crcFits(trimmed.slice(0, -4), trimmed.slice(-4))) throw badRequest(DAMAGED);

  let map: Record<string, string>;
  let accounts: { tag: string; sub: Record<string, string> }[];
  try {
    const nodes = parseTlv(trimmed);
    if (nodes.at(-1)?.tag !== "63") throw new Error("the CRC is not the last tag");
    map = toMap(nodes);
    accounts = nodes
      .filter(({ tag }) => tag >= "26" && tag <= "51")
      .map(({ tag, value }) => ({ tag, sub: parseTemplate(value) }));
  } catch {
    throw badRequest(DAMAGED);
  }

  const currency = map["53"];
  if (!currency) {
    throw badRequest("This QR Ph code does not say its currency. Ask for a new one.");
  }
  if (currency !== PHP_CURRENCY) {
    throw badRequest("This QR code is not in Philippine pesos, so HeyPay cannot pay it.");
  }
  const country = map["58"] ?? "PH";
  if (country.toUpperCase() !== "PH") {
    throw badRequest("This QR code is not from the Philippines, so HeyPay cannot pay it.");
  }

  let acquirerId: string | undefined;
  let merchantId: string | undefined;
  for (const { sub } of accounts) {
    acquirerId ??= sub["00"];
    merchantId ??= ownerIdOf(sub);
  }
  const [first] = accounts;
  // Tags 02 to 25 are card schemes' own accounts, such as Visa's.
  const onCards = Object.keys(map).some((tag) => tag >= "02" && tag <= "25");
  const personal =
    !onCards &&
    accounts.length === 1 &&
    first?.tag === PERSONAL_TAG &&
    first.sub["00"]?.toLowerCase() === PERSONAL_SCHEME;

  return {
    raw: trimmed,
    payloadFormat: map["00"]!,
    pointOfInit: map["01"] === "12" ? "dynamic" : "static",
    merchantName: map["59"],
    merchantCity: map["60"],
    merchantId,
    acquirerId,
    kind: personal ? "personal" : "store",
    wellFormed:
      map["00"] === "01" &&
      (map["01"] === undefined || map["01"] === "11" || map["01"] === "12") &&
      map["58"] !== undefined,
    bic: first?.sub["01"] && PH_BIC.test(first.sub["01"]) ? first.sub["01"] : undefined,
    account: first?.sub["04"],
    country,
    currency,
    amountPhp: map["54"],
    checkoutId: checkoutIdIn(map["62"]),
    crcValid: true,
  };
}

async function readQrFromImage(image: Buffer): Promise<string | null> {
  const { data, info } = await sharp(image)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const result = jsQR(
    new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength),
    info.width,
    info.height,
  );
  return result?.data ?? null;
}

export async function decodeQrphImage(image: Buffer): Promise<QrphDecoded> {
  const raw = await readQrFromImage(image);
  if (!raw) throw badRequest("Could not read a QR code from the image");
  return decodeQrph(raw);
}
