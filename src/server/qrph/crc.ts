import "server-only";

const POLY = 0x1021;

/** Over the UTF-8 bytes, which is what a QR code carries for a name like "PEÑA". */
export function crc16ccitt(data: string): string {
  return crcOf(Buffer.from(data, "utf8"));
}

/**
 * Whether `crc` fits `data`. HeyPay counted characters instead of bytes until
 * 2026-12-29, so shops' codes and checkouts saved before then may only fit that way.
 */
export function crcFits(data: string, crc: string): boolean {
  const given = crc.toUpperCase();
  return (
    given === crc16ccitt(data) ||
    given === crcOf(Array.from({ length: data.length }, (_, i) => data.charCodeAt(i)))
  );
}

function crcOf(units: Iterable<number>): string {
  let crc = 0xffff;
  for (const unit of units) {
    crc ^= unit << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ POLY) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}
