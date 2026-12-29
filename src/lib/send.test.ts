import { Keypair, MuxedAccount, Account, StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { sendDestinationSchema, sendMemoSchema } from "./send";

const problem = (address: string) =>
  sendDestinationSchema.safeParse(address).error?.issues[0]?.message ?? null;

describe("sendDestinationSchema", () => {
  it("takes the addresses the Stellar SDK takes, without the spaces around them", () => {
    for (let i = 0; i < 200; i++) {
      const address = Keypair.random().publicKey();
      expect(sendDestinationSchema.parse(` ${address}\n`)).toBe(address);
    }
  });

  it("agrees with the Stellar SDK on an address with one character changed", () => {
    const address = Keypair.random().publicKey();
    for (let at = 1; at < address.length; at++) {
      const wrong =
        address.slice(0, at) + (address[at] === "A" ? "B" : "A") + address.slice(at + 1);
      expect(StrKey.isValidEd25519PublicKey(wrong)).toBe(false);
      expect(problem(wrong)).toMatch(/mistake/);
    }
  });

  it("says what the other kinds of Stellar key are", () => {
    const keys = Keypair.random();
    const muxed = new MuxedAccount(new Account(keys.publicKey(), "0"), "7").accountId();
    expect(problem(keys.secret())).toMatch(/secret key\. Never share it/);
    expect(problem(muxed)).toMatch(/Use the address that starts with G/);
    expect(problem(StrKey.encodeContract(keys.rawPublicKey()))).toMatch(/contract/);
  });

  it.each(["", "GABC", "ana*example.com", "0x52908400098527886E0F7030069857D2E4169EE7"])(
    "refuses %j",
    (address) => expect(problem(address)).toMatch(/not a Stellar address/),
  );
});

describe("sendMemoSchema", () => {
  const ok = (type: string, value: string) => sendMemoSchema.safeParse({ type, value }).success;

  it("counts the bytes of a text memo, not its letters", () => {
    expect(ok("text", "a".repeat(28))).toBe(true);
    expect(ok("text", "a".repeat(29))).toBe(false);
    expect(ok("text", "ñ".repeat(14))).toBe(true);
    expect(ok("text", "ñ".repeat(15))).toBe(false);
    expect(ok("text", "  ")).toBe(false);
  });

  it("takes a number memo of up to 64 bits, and none that the network would change", () => {
    expect(ok("id", "0")).toBe(true);
    expect(ok("id", "18446744073709551615")).toBe(true);
    expect(ok("id", "18446744073709551616")).toBe(false);
    expect(ok("id", "0123")).toBe(false);
    expect(ok("id", "-1")).toBe(false);
    expect(ok("id", "12a")).toBe(false);
  });
});
