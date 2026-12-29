import { crc16ccitt } from "@/server/qrph/crc";

export const tlv = (tag: string, value: string) =>
  `${tag}${String(value.length).padStart(2, "0")}${value}`;

/** Closes a code with the right checksum over `body`. */
export const signed = (body: string) => `${body}6304${crc16ccitt(`${body}6304`)}`;

/** The code made of `tags`, in order. An empty value leaves its tag out. */
function code(tags: Record<string, string>): string {
  const body = Object.keys(tags)
    .filter((tag) => tags[tag])
    .sort((a, b) => Number(a) - Number(b))
    .map((tag) => tlv(tag, tags[tag]!))
    .join("");
  return signed(body);
}

/** A readable static QR Ph code, with `extra` tags (e.g. `{ "54": "100.00" }`) added. */
export function qrphFixture(extra: Record<string, string> = {}): string {
  return code({
    "00": "01",
    "01": "11",
    "27":
      tlv("00", "com.p2pqrpay") +
      tlv("01", "GXCHPHM2XXX") +
      tlv("02", "99964403") +
      tlv("04", "09170000000"),
    "52": "0000",
    "53": "608",
    "58": "PH",
    "59": "HEYPAY CAFE",
    "60": "DAVAO",
    ...extra,
  });
}

type PersonalOwner = {
  bic: string;
  /** Subtag 03, which GCash fills in and PayMongo's published code leaves out. */
  issuerId?: string;
  account: string;
  name: string;
  city: string;
};

/**
 * One personal receive code per issuer. Names and account numbers are made up.
 *
 * The GCash layout is a real code's. PayMongo's published test code shows the same
 * one without subtag 03, and the other issuers are assumed to follow that: only
 * their SWIFT codes are known.
 */
export const PERSONAL_CODES = {
  gcash: {
    bic: "GXCHPHM2XXX",
    issuerId: "217020000000001",
    account: "BBBBBBBBBBBBBBBBB",
    name: "AN** T.",
    city: "MANILA",
  },
  maya: { bic: "PAPHPHM1XXX", account: "000000000001", name: "BEN TESTER", city: "CEBU CITY" },
  bpi: { bic: "BOPIPHMMXXX", account: "0000000002", name: "CARA TESTER", city: "MAKATI" },
  bdo: { bic: "BNORPHMMXXX", account: "000000000003", name: "DAN TESTER", city: "PASIG" },
  unionbank: { bic: "UBPHPHMMXXX", account: "000000000004", name: "EVA TESTER", city: "TAGUIG" },
  seabank: { bic: "LAUIPHM2XXX", account: "00000000005", name: "FE TESTER", city: "DAVAO CITY" },
} satisfies Record<string, PersonalOwner>;

/** A personal receive code that pays `owner`, with `extra` tags added or, when empty, left out. */
export function personalQr(owner: PersonalOwner, extra: Record<string, string> = {}): string {
  return qrphFixture({
    "27":
      tlv("00", "com.p2pqrpay") +
      tlv("01", owner.bic) +
      tlv("02", "99964403") +
      (owner.issuerId ? tlv("03", owner.issuerId) : "") +
      tlv("04", owner.account),
    "52": "6016",
    "59": owner.name,
    "60": owner.city,
    ...extra,
  });
}

/** A store's code (P2M), in the layout PayMongo's API reference shows. */
export function storeQr(extra: Record<string, string> = {}): string {
  return qrphFixture({
    "27": "",
    "28":
      tlv("00", "ph.ppmi.p2m") +
      tlv("01", "PAEYPHM2XXX") +
      tlv("03", "TESTSTORE") +
      tlv("04", "000000000006"),
    "52": "5499",
    "59": "TEST SARI SARI STORE",
    "60": "MANILA",
    ...extra,
  });
}
