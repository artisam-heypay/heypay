import { describe, expect, it } from "vitest";
import { dec } from "@/lib/money";
import { decodeQrph } from "@/server/qrph/decode";
import { encodeCheckoutQr } from "@/server/qrph/encode";
import { parseTemplate, parseTlv } from "@/server/qrph/tlv";
import { qrphFixture } from "../../helpers/qrph";

const STATIC = qrphFixture();
const ID = `chk_${"a1".repeat(10)}`;

describe("encodeCheckoutQr", () => {
  it("fills in the amount and checkout id, and keeps who is paid", () => {
    const before = decodeQrph(STATIC);
    const raw = encodeCheckoutQr(STATIC, { id: ID, amountPhp: dec("450") });
    const after = decodeQrph(raw);
    expect(after).toMatchObject({
      amountPhp: "450.00",
      checkoutId: ID,
      pointOfInit: "dynamic",
      merchantName: before.merchantName,
      merchantId: before.merchantId,
      crcValid: true,
    });
    const tags = parseTlv(raw).map((n) => n.tag);
    expect(tags).toEqual([...tags].sort());
  });

  it("replaces an amount and reference already there, and keeps other additional data", () => {
    const own = qrphFixture({ "54": "100.00", "62": "0503OLD0707TERMIN1" });
    const raw = encodeCheckoutQr(own, { id: ID, amountPhp: dec("20.5") });
    expect(decodeQrph(raw)).toMatchObject({ amountPhp: "20.50", checkoutId: ID });
    const extra = parseTlv(raw).find((n) => n.tag === "62")!.value;
    expect(parseTemplate(extra)).toEqual({ "05": ID, "07": "TERMIN1" });
  });

  it("drops other additional data that would not fit beside the id", () => {
    const own = qrphFixture({ "62": `0870${"X".repeat(70)}` });
    expect(decodeQrph(encodeCheckoutQr(own, { id: ID, amountPhp: dec("1") })).checkoutId).toBe(ID);
  });

  it("refuses what is not a QR Ph code", () => {
    expect(() => encodeCheckoutQr("QRPHRAW", { id: ID, amountPhp: dec("1") })).toThrow();
    expect(() => encodeCheckoutQr("", { id: ID, amountPhp: dec("1") })).toThrow();
  });
});

describe("decodeQrph on a code that is not a checkout", () => {
  it.each([
    ["another issuer's reference", "0503ABC"],
    ["additional data that is not TLV", "ABC"],
  ])("reads %s without an error", (_name, additional) => {
    const raw = qrphFixture({ "62": additional });
    expect(decodeQrph(raw).checkoutId).toBeUndefined();
  });
});
