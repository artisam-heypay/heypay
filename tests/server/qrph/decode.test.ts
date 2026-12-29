import QRCode from "qrcode";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { decodeQrph, decodeQrphImage } from "@/server/qrph/decode";
import { signed, personalQr, PERSONAL_CODES, storeQr, tlv } from "../../helpers/qrph";

const STATIC =
  "00020101021126290010com.heypay0111HEYPAY123455204599953036085802PH5913HEYPAY COFFEE6006MANILA63043EAC";
const DYNAMIC =
  "00020101021226290010com.heypay0111HEYPAY123455204599953036085406150.005802PH5913HEYPAY COFFEE6006MANILA6304B875";
const FOREIGN_USD =
  "00020101021126290010com.heypay0111HEYPAY123455204599953038405802PH5913HEYPAY COFFEE6006MANILA6304B266";

describe("decodeQrph", () => {
  it("decodes a valid static PH QRPH", () => {
    const d = decodeQrph(STATIC);
    expect(d.crcValid).toBe(true);
    expect(d.pointOfInit).toBe("static");
    expect(d.currency).toBe("608");
    expect(d.country).toBe("PH");
    expect(d.merchantName).toBe("HEYPAY COFFEE");
    expect(d.merchantCity).toBe("MANILA");
    expect(d.acquirerId).toBe("com.heypay");
    expect(d.merchantId).toBe("HEYPAY12345");
    expect(d.amountPhp).toBeUndefined();
  });

  it("decodes a dynamic QRPH and extracts the embedded amount", () => {
    const d = decodeQrph(DYNAMIC);
    expect(d.pointOfInit).toBe("dynamic");
    expect(d.amountPhp).toBe("150.00");
  });

  it("rejects a bad CRC", () => {
    const bad = STATIC.slice(0, -1) + "0"; // mangle last CRC char
    expect(() => decodeQrph(bad)).toThrow(/damaged/);
  });

  it("rejects a foreign currency (not 608)", () => {
    expect(() => decodeQrph(FOREIGN_USD)).toThrow(/not in Philippine pesos/);
  });

  it("rejects a string with no CRC tag", () => {
    expect(() => decodeQrph("0002010102")).toThrow();
  });
});

describe("decodeQrphImage", () => {
  it("reads the raw string from a rendered QR image then decodes it", async () => {
    const png = await QRCode.toBuffer(STATIC, {
      type: "png",
      errorCorrectionLevel: "M",
      width: 512,
    });
    const d = await decodeQrphImage(png);
    expect(d.merchantId).toBe("HEYPAY12345");
    expect(d.currency).toBe("608");
  }, 15_000);

  it("throws when the image contains no QR code", async () => {
    const tiny = await sharp({
      create: { width: 1, height: 1, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    await expect(decodeQrphImage(tiny)).rejects.toThrow(/qr/i);
  }, 15_000);
});

function personalCode(account: string, bic = "GXCHPHM2XXX"): string {
  const owner = tlv(
    "27",
    tlv("00", "com.p2pqrpay") +
      tlv("01", bic) +
      tlv("02", "99964403") +
      tlv("03", "217020000000001") +
      tlv("04", account),
  );
  return signed(
    `${tlv("00", "01")}${tlv("01", "11")}${owner}${tlv("52", "6016")}${tlv("53", "608")}` +
      `${tlv("58", "PH")}${tlv("59", "JU** D.")}${tlv("60", "MANILA")}`,
  );
}

describe("decodeQrph — national QR Ph codes", () => {
  it("identifies the owner by account, not by the bank code every code shares", () => {
    expect(decodeQrph(personalCode("AAAAAAAAAAAAAAAAA")).merchantId).toBe(
      "GXCHPHM2XXX:AAAAAAAAAAAAAAAAA",
    );
    expect(decodeQrph(personalCode("BBBBBBBBBBBBBBBBB")).merchantId).toBe(
      "GXCHPHM2XXX:BBBBBBBBBBBBBBBBB",
    );
  });

  it("keeps the same account number at two banks apart", () => {
    expect(decodeQrph(personalCode("123", "GXCHPHM2XXX")).merchantId).not.toBe(
      decodeQrph(personalCode("123", "PAPHPHM1XXX")).merchantId,
    );
  });

  it("reads the masked name and PayMongo's published test code", () => {
    expect(decodeQrph(personalCode("AAAA")).merchantName).toBe("JU** D.");
    const paymongoTest =
      "00020101021227590012com.p2pqrpay0111PAEYPHM2XXX0208999644030412999999990001" +
      "520460165303608540525.005802PH5913TEST MERCHANT6006Manila6304A210";
    const decoded = decodeQrph(paymongoTest);
    expect(decoded.merchantId).toBe("PAEYPHM2XXX:999999990001");
    expect(decoded.amountPhp).toBe("25.00");
  });
});

describe("decodeQrph — personal receive codes", () => {
  it.each(Object.entries(PERSONAL_CODES))("reads who a %s code pays", (_, owner) => {
    expect(decodeQrph(personalQr(owner))).toMatchObject({
      kind: "personal",
      merchantName: owner.name,
      merchantCity: owner.city,
      bic: owner.bic,
      account: owner.account,
      country: "PH",
      currency: "608",
      pointOfInit: "static",
      amountPhp: undefined,
    });
  });

  it("reads the amount a dynamic code asks for", () => {
    const d = decodeQrph(personalQr(PERSONAL_CODES.maya, { "01": "12", "54": "120.50" }));
    expect(d).toMatchObject({ kind: "personal", pointOfInit: "dynamic", amountPhp: "120.50" });
  });

  it("does not call a code personal that card schemes can also pay", () => {
    const withVisa = personalQr(PERSONAL_CODES.gcash, { "02": "4000001234567890" });
    expect(decodeQrph(withVisa).kind).toBe("store");
    expect(decodeQrph(personalQr(PERSONAL_CODES.gcash, { "25": "X" })).kind).toBe("store");
  });

  it("calls every other code a store's", () => {
    const { bic, account } = PERSONAL_CODES.gcash;
    const own = tlv("00", "com.p2pqrpay") + tlv("01", bic) + tlv("04", account);
    const store = tlv("00", "ph.ppmi.p2m") + tlv("01", bic) + tlv("04", account);
    expect(decodeQrph(storeQr()).kind).toBe("store");
    // The personal scheme under a store's tag, a store's under the personal tag, and both at once.
    expect(decodeQrph(personalQr(PERSONAL_CODES.gcash, { "27": "", "28": own })).kind).toBe(
      "store",
    );
    expect(decodeQrph(personalQr(PERSONAL_CODES.gcash, { "27": store })).kind).toBe("store");
    expect(decodeQrph(personalQr(PERSONAL_CODES.gcash, { "28": store })).kind).toBe("store");
  });
});

describe("decodeQrph — what a scanner or an issuer may hand over", () => {
  const CODE = personalQr(PERSONAL_CODES.gcash);

  it.each([
    ["a newline at the end", `${CODE}\n`],
    ["spaces and a carriage return around it", `  ${CODE}\r\n`],
    ["a lowercase checksum", CODE.slice(0, -4) + CODE.slice(-4).toLowerCase()],
  ])("reads a code with %s", (_, raw) => {
    expect(decodeQrph(raw).account).toBe(PERSONAL_CODES.gcash.account);
  });

  // "PEÑA" is 4 characters and 5 bytes; issuers count it either way.
  it.each([
    ["characters", (v: string) => v.length],
    ["bytes", (v: string) => Buffer.byteLength(v)],
  ])("reads a name with an ñ whose length counts %s", (_, length) => {
    const name = "NIÑO PEÑA";
    const body = CODE.slice(0, -8).replace(
      tlv("59", PERSONAL_CODES.gcash.name),
      `59${String(length(name)).padStart(2, "0")}${name}`,
    );
    expect(decodeQrph(signed(body))).toMatchObject({
      merchantName: name,
      merchantCity: PERSONAL_CODES.gcash.city,
      account: PERSONAL_CODES.gcash.account,
    });
  });

  it("reads a code that names no city", () => {
    const d = decodeQrph(personalQr(PERSONAL_CODES.gcash, { "60": "" }));
    expect(d.merchantCity).toBeUndefined();
    expect(d.merchantName).toBe(PERSONAL_CODES.gcash.name);
  });
});

describe("decodeQrph — refusals", () => {
  const CODE = personalQr(PERSONAL_CODES.gcash);
  const body = CODE.slice(0, -8);
  const DAMAGED = /damaged or was not read in full/;

  it.each([
    ["a web address", "https://example.com/pay"],
    ["an empty string", "   "],
    ["a very long string", `0002${"9".repeat(100_000)}`],
  ])("says %s is not a QR Ph code", (_, raw) => {
    expect(() => decodeQrph(raw)).toThrow(/not a QR Ph code/);
  });

  it.each([
    ["one changed character in the account", CODE.replace("BBBB", "BBBC")],
    ["a wrong checksum", `${CODE.slice(0, -4)}0000`],
    ["its end cut off", CODE.slice(0, -10)],
    // Checksums below are right: the code was made wrong, not read wrong.
    ["the same tag twice", signed(body + tlv("59", "SOMEONE ELSE"))],
    [
      "two accounts in one tag",
      personalQr(PERSONAL_CODES.gcash, {
        "27":
          tlv("00", "com.p2pqrpay") + tlv("01", "GXCHPHM2XXX") + tlv("04", "1") + tlv("04", "2"),
      }),
    ],
    ["a length that runs past the end", signed(`${body}6299AB`)],
    ["a length that is not a number", signed(`${body}62X4ABCD`)],
    ["a tag cut in half", signed(`${body}62`)],
    ["an account that cannot be read", personalQr(PERSONAL_CODES.gcash, { "27": "GARBAGE" })],
    ["its checksum hidden inside another tag", signed(`${body}6208`)],
  ])("refuses a code with %s", (_, raw) => {
    expect(() => decodeQrph(raw)).toThrow(DAMAGED);
  });

  it("says when the money or the country is not the Philippines'", () => {
    expect(() => decodeQrph(personalQr(PERSONAL_CODES.gcash, { "53": "702" }))).toThrow(
      /not in Philippine pesos/,
    );
    expect(() => decodeQrph(personalQr(PERSONAL_CODES.gcash, { "53": "" }))).toThrow(
      /does not say its currency/,
    );
    expect(() => decodeQrph(personalQr(PERSONAL_CODES.gcash, { "58": "SG" }))).toThrow(
      /not from the Philippines/,
    );
  });
});
