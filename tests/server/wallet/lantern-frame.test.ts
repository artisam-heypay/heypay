import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cookieJar } from "../../helpers/mock-cookies";
import { LANTERN_FRAME_COOKIE, parseLanternOrigins } from "@/lib/lantern";
import {
  firstPartyCookieFlags,
  inLanternFrame,
  ownWalletName,
} from "@/server/wallet/lantern-frame";

describe("parseLanternOrigins", () => {
  it("keeps exact https, pinned-extension and this machine's origins only", () => {
    expect(
      parseLanternOrigins(
        "https://android.golantern.xyz/, chrome-extension://iflpkjgolcbleombhldiibhojohjpnmd " +
          "http://insecure.example chrome-extension:// https://a.example/path http://127.0.0.1:4100",
      ),
    ).toEqual([
      "https://android.golantern.xyz",
      "chrome-extension://iflpkjgolcbleombhldiibhojohjpnmd",
      "http://127.0.0.1:4100",
    ]);
    expect(parseLanternOrigins(undefined)).toEqual([]);
  });
});

describe("inside Lantern's frame", () => {
  beforeEach(() => {
    cookieJar.clear();
  });
  afterEach(() => {
    delete process.env.NEXT_PUBLIC_LANTERN_ORIGINS;
  });

  it("is never the case while Lantern is off, whatever the cookies say", async () => {
    cookieJar.set(LANTERN_FRAME_COOKIE, "1");
    expect(await inLanternFrame()).toBe(false);
    expect(await ownWalletName()).toBe("Freighter");
    expect(await firstPartyCookieFlags()).toMatchObject({ sameSite: "lax" });
  });

  it("names Lantern and keeps cookies that survive the frame", async () => {
    process.env.NEXT_PUBLIC_LANTERN_ORIGINS = "https://android.golantern.xyz";
    cookieJar.set(LANTERN_FRAME_COOKIE, "1");
    expect(await ownWalletName()).toBe("Lantern");
    expect(await firstPartyCookieFlags()).toEqual({
      secure: true,
      sameSite: "none",
      partitioned: true,
    });
  });

  it("keeps Lax cookies and Freighter outside it", async () => {
    process.env.NEXT_PUBLIC_LANTERN_ORIGINS = "https://android.golantern.xyz";
    expect(await ownWalletName()).toBe("Freighter");
    expect(await firstPartyCookieFlags()).toMatchObject({ sameSite: "lax" });
  });
});
