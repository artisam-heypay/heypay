import { crc16ccitt } from "@/server/qrph/crc";

const tlv = (tag: string, value: string) =>
  `${tag}${String(value.length).padStart(2, "0")}${value}`;

/** A readable static QR Ph code, with `extra` tags (e.g. `{ "54": "100.00" }`) added. */
export function qrphFixture(extra: Record<string, string> = {}): string {
  const tags: Record<string, string> = {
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
  };
  const body = Object.keys(tags)
    .sort((a, b) => Number(a) - Number(b))
    .map((tag) => tlv(tag, tags[tag]!))
    .join("");
  return `${body}6304${crc16ccitt(`${body}6304`)}`;
}
