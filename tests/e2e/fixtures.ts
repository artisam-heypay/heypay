import { execFileSync } from "node:child_process";
import { APIRequestContext, expect, Page, request as playwrightRequest } from "@playwright/test";
import { E2E_DATABASE_URL, ENCRYPTION_MASTER_KEY } from "./env";

// Playwright's API request context is not a browser, so it sends no Origin /
// Sec-Fetch-Site header. The app's CSRF guard (assertSameOrigin) requires one on
// state-changing requests, so send an Origin matching the app's APP_URL.
const ORIGIN = process.env.APP_URL ?? `http://localhost:${process.env.E2E_PORT ?? "3100"}`;
const CSRF = { headers: { origin: ORIGIN } };

// Build an API request context whose every request carries the CSRF Origin header,
// so inline POSTs in specs (sync/quote/confirm) pass assertSameOrigin without each
// call having to remember to attach it. GETs ignore it; friendbot (absolute URL) is unaffected.
export async function newApiContext(baseURL: string | undefined): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL, extraHTTPHeaders: { origin: ORIGIN } });
}

// Real EMVCo QRPH, CRC-16/CCITT-FALSE valid. Static (tag 01=11), PHP (53=608), merchant id HEYPAYDEMO0001.
export const DEMO_QRPH_RAW =
  "00020101021126330011ph.ppmi.p2m0114HEYPAYDEMO00015204581453036085802PH5920HEYPAY DEMO MERCHANT6006MANILA63042556";
export const DEMO_QRPH_MERCHANT_NAME = "HEYPAY DEMO MERCHANT";

const CRC_POLY = 0x1021;
export function crc16ccitt(data: string): string {
  let crc = 0xffff;
  for (let i = 0; i < data.length; i++) {
    crc ^= data.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ CRC_POLY) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

// A registered QRPH must be globally unique, so specs that each spin up their own
// merchant (rather than typing the fixed DEMO_QRPH_RAW through the UI) need a fresh,
// still-CRC-valid QRPH per call to avoid colliding with each other within one run.
function uniqueQrph(): string {
  const merchantId = `HP${Date.now().toString(36).toUpperCase()}${Math.floor(
    Math.random() * 36 ** 4,
  )
    .toString(36)
    .toUpperCase()}`
    .padEnd(14, "0")
    .slice(0, 14);
  const merchantBlock = `0011ph.ppmi.p2m0114${merchantId}`;
  const withoutCrc =
    "000201" +
    "010211" +
    "2633" +
    merchantBlock +
    "5204" +
    "5814" +
    "5303" +
    "608" +
    "5802" +
    "PH" +
    "5920" +
    "HEYPAY DEMO MERCHANT" +
    "6006" +
    "MANILA" +
    "6304";
  return withoutCrc + crc16ccitt(withoutCrc);
}

export function uniqueUser(prefix: string): { username: string; password: string } {
  return {
    username: `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e4)}`,
    password: "Sup3r-Secret-Pw!",
  };
}

// Signing up on the site needs a code from an email inbox, which the suite has
// none of, so the account is made by scripts/create-user.ts in the e2e database.
export function createAccount(
  user: { username: string; password: string },
  role: "PAYER" | "MERCHANT",
): void {
  execFileSync(
    "node",
    ["--conditions=react-server", "--import", "tsx", "scripts/create-user.ts", user.username, role],
    {
      env: {
        ...process.env,
        DATABASE_URL: E2E_DATABASE_URL,
        ENCRYPTION_MASTER_KEY,
        ENCRYPTION_KEY_VERSION: "1",
        CREATE_USER_PASSWORD: user.password,
      },
      stdio: "pipe",
    },
  );
}

/** Creates the account and signs `request` in as it. */
export async function signup(
  request: APIRequestContext,
  user: { username: string; password: string },
  role: "PAYER" | "MERCHANT",
): Promise<void> {
  createAccount(user, role);
  const res = await request.post("/api/auth/login", { data: user, ...CSRF });
  expect(res.ok(), `login failed: ${res.status()} ${await res.text()}`).toBeTruthy();
}

function sql(statements: string): void {
  execFileSync("pnpm", ["prisma", "db", "execute", "--stdin"], {
    env: { ...process.env, DATABASE_URL: E2E_DATABASE_URL },
    input: statements,
    stdio: "pipe",
  });
}

/** Gives an account an email, which is what the pilot's invite list goes by. */
export function setEmail(user: { username: string }, email: string): void {
  sql(
    `UPDATE "User" SET email = NULL WHERE email = '${email}';` +
      `UPDATE "User" SET email = '${email}' WHERE username = '${user.username}';`,
  );
}

/** Puts an address on the pilot's invite list. */
export function invite(email: string): void {
  sql(
    `INSERT INTO "PilotInvite" (id, email, "expiresAt") VALUES ('${email}', '${email}', now() + interval '1 day') ` +
      `ON CONFLICT (email) DO NOTHING;`,
  );
}

/** Makes every sign-in so far this account's older than a change to the invites allows. */
export function signedInLongAgo(user: { username: string }): void {
  sql(
    `UPDATE "Session" SET "createdAt" = now() - interval '11 minutes' ` +
      `WHERE "userId" = (SELECT id FROM "User" WHERE username = '${user.username}');`,
  );
}

/** Friendbot-funds the signed-in payer's HeyPay wallet and waits until HeyPay sees it. */
export async function fundPayer(request: APIRequestContext): Promise<void> {
  const res = await request.get("/api/wallet/deposit-address");
  expect(res.ok(), await res.text()).toBeTruthy();
  await fundWithFriendbot(request, (await res.json()).publicKey);
  await expect
    .poll(
      async () => {
        const sync = await request.post("/api/wallet/sync", { data: {} });
        return sync.ok() ? Number((await sync.json()).balanceXlm) : 0;
      },
      { timeout: 60_000, intervals: [2000] },
    )
    .toBeGreaterThan(100);
}

export async function login(
  page: Page,
  user: { username: string; password: string },
): Promise<void> {
  await page.goto("/login");
  await page.getByLabel(/username/i).fill(user.username);
  await page.getByLabel(/password/i).fill(user.password);
  await page.getByRole("button", { name: /sign in|log in/i }).click();
  await page.waitForURL(/\/(payer|merchant|admin)/);
}

// Fund a testnet account via friendbot (idempotent enough for a fresh account).
export async function fundWithFriendbot(
  request: APIRequestContext,
  publicKey: string,
): Promise<void> {
  const res = await request.get(
    `https://friendbot.stellar.org/?addr=${encodeURIComponent(publicKey)}`,
  );
  // 200 = funded now; 400 = already funded — both acceptable.
  expect([200, 400]).toContain(res.status());
}

// Create + onboard + go-live a merchant entirely via the API; returns its id and
// the (unique, per-call) QRPH raw string it was linked to.
export async function ensureActiveMerchant(
  request: APIRequestContext,
): Promise<{ merchantId: string; qrphRaw: string }> {
  const create = await request.post("/api/merchant", {
    data: { businessName: DEMO_QRPH_MERCHANT_NAME },
    ...CSRF,
  });
  expect(create.ok(), `merchant create failed: ${await create.text()}`).toBeTruthy();
  const { merchant } = await create.json();

  const settle = await request.post("/api/merchant/settlement", {
    data: {
      bankCode: "BPI",
      accountName: "HeyPay Demo Inc",
      accountNumber: "1234567890",
      payoutEmail: "merchant-e2e@example.com",
    },
    ...CSRF,
  });
  expect(settle.ok(), `settlement failed: ${await settle.text()}`).toBeTruthy();

  const qrphRaw = uniqueQrph();
  const qr = await request.post("/api/merchant/qrph", { data: { raw: qrphRaw }, ...CSRF });
  expect(qr.ok(), `qrph link failed: ${await qr.text()}`).toBeTruthy();

  const live = await request.post("/api/merchant/go-live", { data: {}, ...CSRF });
  expect(live.ok(), `go-live failed: ${await live.text()}`).toBeTruthy();

  return { merchantId: merchant.id, qrphRaw };
}
