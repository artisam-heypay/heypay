import { describe, expect, it } from "vitest";
import { authNotice } from "@/lib/auth-notices";

describe("authNotice", () => {
  it("turns a known code from the URL into its message", () => {
    expect(authNotice("google_cancelled")).toBe("Google sign-in was cancelled.");
    expect(authNotice("account_inactive")).toBe(
      "This account has been turned off. Contact HeyPay support.",
    );
  });

  it("shows nothing for a code it does not know: the text never comes from the URL", () => {
    expect(authNotice("<script>alert(1)</script>")).toBeNull();
    expect(authNotice("Your account was hacked, call 0917…")).toBeNull();
    expect(authNotice("")).toBeNull();
  });

  // These names exist on every object. Found as a message they broke the login
  // page: /login?error=constructor answered 500.
  it("shows nothing for a name every object inherits", () => {
    for (const code of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]) {
      expect(authNotice(code), code).toBeNull();
    }
  });

  it("shows nothing when the parameter is missing or repeated", () => {
    expect(authNotice(undefined)).toBeNull();
    expect(authNotice(["google_cancelled", "google_failed"])).toBeNull();
  });
});
