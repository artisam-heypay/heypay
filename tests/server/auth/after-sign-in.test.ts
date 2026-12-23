import { beforeEach, describe, expect, it } from "vitest";
import { cookieJar } from "../../helpers/mock-cookies";
import { PAY_LINK_COOKIE } from "@/lib/auth-redirect";
import { afterSignInPath } from "@/server/auth/after-sign-in";

const LINK = `/payer/checkout/chk_${"0a".repeat(10)}`;

describe("afterSignInPath", () => {
  beforeEach(() => cookieJar.clear());

  it("goes to the dashboard when no payment link was opened", async () => {
    expect(await afterSignInPath("PAYER")).toBe("/payer/dashboard");
  });

  it("returns a payer to the payment link once", async () => {
    cookieJar.set(PAY_LINK_COOKIE, LINK);
    expect(await afterSignInPath("PAYER")).toBe(LINK);
    expect(await afterSignInPath("PAYER")).toBe("/payer/dashboard");
  });

  it("ignores it for a merchant, and ignores anything that is not a payment link", async () => {
    cookieJar.set(PAY_LINK_COOKIE, LINK);
    expect(await afterSignInPath("MERCHANT")).toBe("/merchant/dashboard");
    for (const bad of ["https://evil.example", "//evil.example", `${LINK}/../../x`, "/admin"]) {
      cookieJar.set(PAY_LINK_COOKIE, bad);
      expect(await afterSignInPath("PAYER")).toBe("/payer/dashboard");
    }
  });
});
