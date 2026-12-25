import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/server/auth/sessions", () => ({
  SESSION_COOKIE: "heypay_session",
  lookupSession: async () => ({ id: "u1", username: "payer", role: "PAYER", isActive: true }),
}));

import { proxy } from "@/proxy";

function request(path: string, init: { method?: string; headers?: Record<string, string> } = {}) {
  return new NextRequest(new URL(path, "https://app.heypayfi.xyz"), init);
}

describe("proxy", () => {
  it("serves the 403 page for another role's page, keeping the URL", async () => {
    const res = await proxy(request("/merchant/dashboard"));
    expect(res.status).toBe(403);
    expect(res.headers.get("x-middleware-rewrite")).toBe("https://app.heypayfi.xyz/403");
  });

  describe("a page loading inside Lantern's frame", () => {
    const framed = { "sec-fetch-dest": "iframe", "sec-fetch-site": "cross-site" };

    beforeEach(() => {
      process.env.NEXT_PUBLIC_LANTERN_ORIGINS = "https://android.golantern.xyz";
    });
    afterEach(() => {
      delete process.env.NEXT_PUBLIC_LANTERN_ORIGINS;
    });

    it("is marked with a cookie partitioned under the framing site", async () => {
      const res = await proxy(request("/payer/dashboard", { headers: framed }));
      const cookie = res.headers.get("set-cookie") ?? "";
      expect(cookie).toMatch(/^heypay_in_lantern=1;/);
      expect(cookie).toMatch(/SameSite=none/i);
      expect(cookie).toMatch(/Partitioned/i);
      expect(cookie).toMatch(/Secure/i);
    });

    it("isn't marked when Lantern is off, or when the page isn't framed", async () => {
      const unframed = await proxy(request("/payer/dashboard"));
      delete process.env.NEXT_PUBLIC_LANTERN_ORIGINS;
      const off = await proxy(request("/payer/dashboard", { headers: framed }));
      expect(unframed.headers.get("set-cookie")).toBeNull();
      expect(off.headers.get("set-cookie")).toBeNull();
    });
  });
});
