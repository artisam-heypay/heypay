import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { lookupSession } = vi.hoisted(() => ({
  lookupSession: vi.fn(async (token: string | undefined) =>
    token === "payer-token" ? { id: "u1", username: "payer", role: "PAYER", isActive: true } : null,
  ),
}));

vi.mock("@/server/auth/sessions", () => ({
  SESSION_COOKIE: "heypay_session",
  lookupSession,
}));

import { proxy } from "@/proxy";

function request(path: string, init: { method?: string; headers?: Record<string, string> } = {}) {
  return new NextRequest(new URL(path, "https://app.heypayfi.xyz"), init);
}

const signedIn = { cookie: "heypay_session=payer-token" };

describe("proxy", () => {
  beforeEach(() => {
    lookupSession.mockClear();
  });

  it("lets a signed-in account open its own role's page", async () => {
    const res = await proxy(request("/payer/dashboard", { headers: signedIn }));
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(lookupSession).toHaveBeenCalledExactlyOnceWith("payer-token");
  });

  it("serves the 403 page for another role's page, keeping the URL", async () => {
    const res = await proxy(request("/merchant/dashboard", { headers: signedIn }));
    expect(res.status).toBe(403);
    expect(res.headers.get("x-middleware-rewrite")).toBe("https://app.heypayfi.xyz/403");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(lookupSession).toHaveBeenCalledExactlyOnceWith("payer-token");
  });

  it.each([
    ["no session cookie", {}],
    ["a session cookie that isn't valid", { cookie: "heypay_session=stale-token" }],
  ])("sends a visitor with %s to login, remembering the page", async (_, headers) => {
    const res = await proxy(request("/payer/dashboard", { headers }));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://app.heypayfi.xyz/login?next=%2Fpayer%2Fdashboard",
    );
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
  });

  it.each(["/", "/login", "/api/auth/session", "/api/merchant/me"])(
    "passes %s through without reading the session, security headers included",
    async (path) => {
      const res = await proxy(request(path, { headers: signedIn }));
      expect(res.status).toBe(200);
      expect(res.headers.get("x-middleware-next")).toBe("1");
      expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(lookupSession).not.toHaveBeenCalled();
    },
  );

  describe("a page loading inside Lantern's frame", () => {
    const framed = {
      ...signedIn,
      "sec-fetch-dest": "iframe",
      "sec-fetch-site": "cross-site",
    };

    beforeEach(() => {
      process.env.NEXT_PUBLIC_LANTERN_ORIGINS = "https://android.golantern.xyz";
    });
    afterEach(() => {
      delete process.env.NEXT_PUBLIC_LANTERN_ORIGINS;
    });

    it.each(["/payer/dashboard", "/login"])(
      "marks %s with a cookie partitioned under the framing site",
      async (path) => {
        const res = await proxy(request(path, { headers: framed }));
        const cookie = res.headers.get("set-cookie") ?? "";
        expect(cookie).toMatch(/^heypay_in_lantern=1;/);
        expect(cookie).toMatch(/SameSite=none/i);
        expect(cookie).toMatch(/Partitioned/i);
        expect(cookie).toMatch(/Secure/i);
      },
    );

    it("isn't marked when Lantern is off, or when the page isn't framed", async () => {
      const unframed = await proxy(request("/payer/dashboard", { headers: signedIn }));
      delete process.env.NEXT_PUBLIC_LANTERN_ORIGINS;
      const off = await proxy(request("/payer/dashboard", { headers: framed }));
      expect(unframed.headers.get("set-cookie")).toBeNull();
      expect(off.headers.get("set-cookie")).toBeNull();
    });
  });
});
