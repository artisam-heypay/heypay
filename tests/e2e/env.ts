// tests/e2e/env.ts
//
// Settings the Playwright config, globalSetup and the fixtures must agree on.
// The fixtures create accounts with a script that writes to the same database
// and encrypts wallet secrets with the same key as the web server under test.
export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL ??
  "postgresql://heypay:heypay@localhost:5433/heypay_e2e?schema=public";

export const ENCRYPTION_MASTER_KEY =
  process.env.ENCRYPTION_MASTER_KEY ?? "base64:MDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDA=";

export const E2E_PORT = process.env.E2E_PORT ?? "3100";
/** The same app, invite-only and with the pilot's peso limits. */
export const PILOT_PORT = String(Number(E2E_PORT) + 1);
/** The same app as mainnet runs it. */
export const MAINNET_PORT = String(Number(E2E_PORT) + 2);
/** The email pilot.spec.ts puts on the invite list, which both of them read. */
export const PILOT_INVITED_EMAIL = "invited@e2e.test";
