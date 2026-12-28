import "server-only";
import QRCode from "qrcode";

/** A shop's QR Ph code as an SVG, for its own screens. */
export function shopQrSvg(qrphRaw: string): Promise<string> {
  return QRCode.toString(qrphRaw, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
}
