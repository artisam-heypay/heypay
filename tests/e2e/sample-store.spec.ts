import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import QRCode from "qrcode";
import { ITEMS } from "../../examples/sample-store/src/items.mjs";
import { openOrders } from "../../examples/sample-store/src/orders.mjs";
import {
  ensureActiveMerchant,
  fundWithFriendbot,
  login,
  newApiContext,
  signup,
  uniqueUser,
} from "./fixtures";

const STORE_PORT = String(Number(process.env.E2E_PORT ?? "3100") + 90);
const STORE = `http://localhost:${STORE_PORT}`;

let store: ChildProcess | undefined;
let dataDir: string;
let output = "";

/** Starts the store the way its README says, or starts it again with other settings. */
async function startStore(env: Record<string, string>) {
  await stopStore();
  output = "";
  const started = spawn(process.execPath, ["server.mjs"], {
    cwd: join(process.cwd(), "examples/sample-store"),
    env: { ...process.env, PORT: STORE_PORT, DATA_DIR: dataDir, ...env },
  });
  store = started;
  for (const stream of [started.stdout, started.stderr]) {
    stream.on("data", (chunk: Buffer) => (output += chunk.toString()));
  }
  await expect.poll(() => output).toContain("Shop open at");
}

async function stopStore() {
  const running = store;
  store = undefined;
  if (!running || running.exitCode !== null) return;
  const gone = new Promise((resolve) => running.once("exit", resolve));
  running.kill("SIGTERM");
  await gone;
}

test.beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "heypay-store-"));
});
test.afterAll(async () => {
  await stopStore();
  await rm(dataDir, { recursive: true, force: true });
});

test("the QR disappears at zero while the store checks for a late payment", async ({ page }) => {
  const directory = join(dataDir, "countdown");
  await startStore({ DATA_DIR: directory, HEYPAY_API_KEY: "", HEYPAY_WEBHOOK_SECRET: "" });
  const orders = openOrders(directory);
  try {
    const sticker = ITEMS.find((item) => item.id === "calamansi");
    if (!sticker) throw new Error("Missing Calamansi sticker");
    const order = orders.create(sticker);
    const payUrl = "https://example.com/pay/" + order.id;
    const checkout = {
      id: "chk_" + order.id,
      mode: "TEST" as const,
      payUrl,
      qrDataUrl: await QRCode.toDataURL(payUrl),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    orders.put({ ...order, checkout, status: "OPEN" });
    await page.clock.install();
    await page.goto(STORE + "/orders/" + order.id);
    const timer = page.getByRole("timer");
    await expect(timer).toHaveText(/^[0-9]+:[0-9]{2}$/);
    const initial = await timer.innerText();
    await page.clock.fastForward(2000);
    await expect(timer).not.toHaveText(initial);
    await expect(page.getByRole("img", { name: /QR code/ })).toBeVisible();
    await page.route("**/status", (route) => route.abort(), { times: 1 });
    await page.getByRole("button", { name: "Check status" }).click();
    await page.getByRole("button", { name: "Retry now" }).click();
    await expect(page.getByText("Just checked")).toBeVisible();

    await page.clock.fastForward(60_000);
    await expect(page.getByRole("heading", { name: "The time to pay has ended" })).toBeVisible();
    await expect(page.getByRole("img", { name: /QR code/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Pay with HeyPay" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Get a new QR code" })).toHaveCount(0);
    orders.put({ ...order, checkout, status: "PAID" });
    await expect(page.getByRole("heading", { name: "Paid", exact: true })).toBeVisible();
  } finally {
    orders.close();
  }
});

test("an order in the sample store turns to Paid from HeyPay's signed message", async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow(); // settlement + friendbot funding take time

  // --- The shop connects the store, as the README says ---
  const merchant = uniqueUser("shop");
  const merchantCtx = await newApiContext(baseURL);
  await signup(merchantCtx, merchant, "MERCHANT");
  await ensureActiveMerchant(merchantCtx);
  await merchantCtx.dispose();
  await login(page, merchant);
  await page.goto("/merchant/settings");
  await page.getByText("For developers (API keys and webhooks)").click();
  await page.getByRole("button", { name: "Create test key" }).click();
  const key = await page.getByText(/^hp_test_[0-9a-f]{48}$/).innerText();
  await page.getByRole("button", { name: "I saved it" }).click();

  await page.getByLabel("Web address of your server").fill(`${STORE}/webhooks/heypay`);
  await page.getByRole("button", { name: "Save address" }).click();
  const secret = await page.getByText(/^whsec_[0-9a-f]{48}$/).innerText();
  await page.getByRole("button", { name: "I saved it" }).click();

  const env = { HEYPAY_API_URL: baseURL!, HEYPAY_API_KEY: key };

  // --- With a wrong secret the store believes nothing, and says so ---
  await startStore({ ...env, HEYPAY_WEBHOOK_SECRET: "whsec_" + "0".repeat(48) });
  await page.getByRole("button", { name: "Send test event" }).click();
  await expect.poll(() => output).toContain("refused invalid signature");
  const retry = page.getByRole("button", { name: /^Retry webhook\.test/ });
  await expect(retry).toBeVisible({ timeout: 30_000 });

  await startStore({ ...env, HEYPAY_WEBHOOK_SECRET: secret });
  await retry.click();
  await expect.poll(() => output, { timeout: 30_000 }).toContain("accepted webhook.test");

  // --- A customer with money in HeyPay buys the ₱20 sticker ---
  const payer = uniqueUser("payer");
  const payerCtx = await newApiContext(baseURL);
  await signup(payerCtx, payer, "PAYER");
  const { publicKey } = await (await payerCtx.get("/api/wallet/deposit-address")).json();
  await fundWithFriendbot(payerCtx, publicKey);
  await expect
    .poll(
      async () => Number((await (await payerCtx.post("/api/wallet/sync")).json()).balanceXlm ?? 0),
      { timeout: 60_000, intervals: [2000] },
    )
    .toBeGreaterThan(100);

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const shop = await phone.newPage();
  await shop.goto(STORE);
  await shop
    .locator("form", { has: shop.locator('input[name="item"][value="calamansi"]') })
    .getByRole("button", { name: /Pay with HeyPay/ })
    .click();
  await expect(shop).toHaveURL(/\/orders\/TS-/);
  const orderId = shop.url().split("/").pop()!;
  await shop.screenshot({ path: test.info().outputPath("order-open.png"), fullPage: true });

  const [heypay] = await Promise.all([
    phone.waitForEvent("page"),
    shop.getByRole("link", { name: /Pay with HeyPay/ }).click(),
  ]);
  await heypay.getByLabel(/username/i).fill(payer.username);
  await heypay.getByLabel(/password/i).fill(payer.password);
  await heypay.getByRole("button", { name: /^sign in$/i }).click();
  await expect(heypay.getByText(orderId)).toBeVisible();
  await expect(heypay.getByText("₱20.00").first()).toBeVisible();
  await heypay.getByRole("button", { name: "Continue to pay" }).click();
  await heypay.waitForURL(/\/payer\/pay\/.+\/confirm/);
  await heypay
    .getByRole("button", { name: /confirm|pay/i })
    .last()
    .click();

  // --- The store's page changes by itself, because of the webhook ---
  await shop.bringToFront();
  const paid = shop.getByRole("heading", { name: "Paid", exact: true });
  await expect(paid).toBeVisible({ timeout: 120_000 });
  expect(output).toContain(`accepted payment.paid for ${orderId} PAID`);
  await shop.screenshot({ path: test.info().outputPath("order-paid.png"), fullPage: true });

  // --- And it still knows after a restart ---
  await startStore({ ...env, HEYPAY_WEBHOOK_SECRET: secret });
  await shop.reload();
  await expect(paid).toBeVisible();
});
