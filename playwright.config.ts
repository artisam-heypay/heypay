import { defineConfig, devices } from "@playwright/test";
import { e2eTreasury, encryptForApp } from "./tests/e2e/treasury";
import {
  E2E_DATABASE_URL,
  E2E_PORT as PORT,
  ENCRYPTION_MASTER_KEY,
  MAINNET_PORT,
  PILOT_PORT,
} from "./tests/e2e/env";

const BASE_URL = `http://localhost:${PORT}`;
const E2E_REDIS_URL = process.env.E2E_REDIS_URL ?? "redis://localhost:6380";
// Mainnet mode counts sign-ins apart from the other two, which have one worker and
// so one Redis: the app lets one address sign in 20 times in 15 minutes.
const MAINNET_REDIS_URL = new URL("/15", E2E_REDIS_URL).href;
const TREASURY = e2eTreasury();

/** What every server under test runs with. They share one database, Redis and build. */
const serverEnv = (port: string) => ({
  NODE_ENV: "production",
  PORT: port,
  E2E_PORT: PORT,
  APP_URL: `http://localhost:${port}`,
  PAYMENT_RAIL: "mock",
  // Real testnet Stellar leg needs a funded destination even under the mock rail;
  // globalSetup friendbot-funds this account so custodial→deposit payments land.
  HEYPAY_TREASURY_PUBLIC_KEY: TREASURY.publicKey(),
  // The refund path sends from the treasury, so it needs the secret.
  HEYPAY_TREASURY_SECRET_ENC: encryptForApp(TREASURY.secret(), ENCRYPTION_MASTER_KEY),
  // Magic PHP amount the admin-retry-refund spec uses to force a settlement failure.
  MOCK_FAIL_PHP_AMOUNT: "66.66",
  // Codes no shop owns are paid by the mock too (payer-any-qr.spec.ts).
  QR_PAYOUT_RAIL: "mock",
  // The sample store's address is on this machine (sample-store.spec.ts).
  WEBHOOK_ALLOW_LOCAL: "true",
  STELLAR_NETWORK: "testnet",
  STELLAR_HORIZON_URL: "https://horizon-testnet.stellar.org",
  STELLAR_NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  DATABASE_URL: E2E_DATABASE_URL,
  SHADOW_DATABASE_URL: E2E_DATABASE_URL.replace("heypay_e2e", "heypay_e2e_shadow"),
  REDIS_URL: E2E_REDIS_URL,
  SESSION_SECRET: process.env.SESSION_SECRET ?? "e2e-session-secret-not-for-prod-0123456789",
  ENCRYPTION_MASTER_KEY,
  ENCRYPTION_KEY_VERSION: "1",
  ADMIN_USERNAME: process.env.ADMIN_USERNAME ?? "admin",
  ADMIN_PASSWORD: process.env.ADMIN_PASSWORD ?? "admin-e2e-pass",
  S3_ENDPOINT: process.env.S3_ENDPOINT ?? "http://localhost:9000",
  S3_PUBLIC_URL: process.env.S3_PUBLIC_URL ?? "http://localhost:9000",
  S3_REGION: "us-east-1",
  S3_BUCKET: process.env.S3_BUCKET ?? "heypay-uploads",
  S3_ACCESS_KEY: process.env.S3_ACCESS_KEY ?? "heypay",
  S3_SECRET_KEY: process.env.S3_SECRET_KEY ?? "heypay-secret",
  S3_FORCE_PATH_STYLE: "true",
});

const webServer = (command: string, port: string, env: Record<string, string> = {}) => ({
  command,
  url: `http://localhost:${port}/api/health`,
  timeout: 180_000,
  reuseExistingServer: !process.env.CI,
  stdout: "pipe" as const,
  stderr: "pipe" as const,
  env: { ...serverEnv(port), ...env },
});

export default defineConfig({
  testDir: "./tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    webServer("pnpm e2e:serve", PORT),
    // The invite-only pilot and its limits on test money, so a payment can be made.
    webServer("pnpm start", PILOT_PORT, {
      PILOT_INVITE_ONLY: "true",
      PILOT_MAX_PAYMENT_PHP: "250",
      PILOT_MAX_USER_DAILY_PHP: "500",
      // Shows the email form. A refused sign-up is sent nothing, so the key is never used.
      BREVO_API_KEY: "e2e",
      EMAIL_FROM: "HeyPay <e2e@e2e.test>",
    }),
    // Mainnet mode, for what its screens show. No worker, no money and a made-up
    // PayMongo key: the pilot is left at its mainnet defaults, and the faucet is
    // switched on to prove that mainnet keeps it off.
    webServer("pnpm start", MAINNET_PORT, {
      REDIS_URL: MAINNET_REDIS_URL,
      STELLAR_NETWORK: "mainnet",
      STELLAR_HORIZON_URL: "https://horizon.stellar.org",
      STELLAR_NETWORK_PASSPHRASE: "Public Global Stellar Network ; September 2015",
      PAYMENT_RAIL: "paymongo",
      QR_PAYOUT_RAIL: "",
      PAYMONGO_SECRET_KEY: ["sk", "live", "e2e"].join("_"),
      PAYMONGO_SOURCE_ACCOUNT_NUMBER: "0000000001",
      PAYMONGO_SOURCE_ACCOUNT_NAME: "HeyPay E2E",
      FAUCET_ENABLED: "true",
      FAUCET_SECRET_ENC: encryptForApp(TREASURY.secret(), ENCRYPTION_MASTER_KEY),
    }),
  ],
});
