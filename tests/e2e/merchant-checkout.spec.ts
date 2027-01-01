import { test, expect } from "@playwright/test";
import {
  ensureActiveMerchant,
  fundWithFriendbot,
  login,
  newApiContext,
  signup,
  uniqueUser,
} from "./fixtures";

test("a store makes a checkout with its API key and a payer pays it from the link", async ({
  page,
  browser,
  baseURL,
  request,
}) => {
  test.slow(); // settlement + friendbot funding take time

  // --- The merchant makes a key in Settings ---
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
  await page.screenshot({ path: test.info().outputPath("keys.png"), fullPage: true });

  // --- The store's server asks for a payment, at the public address ---
  const auth = { headers: { authorization: `Bearer ${key}` } };
  const made = await request.post("/v1/checkouts", {
    ...auth,
    data: { amountPhp: "120.00", orderRef: "order-12" },
  });
  expect(made.status(), await made.text()).toBe(201);
  const checkout = await made.json();

  // --- A signed-out payer opens the link, signs in, and lands back on the order ---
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

  const phone = await browser.newPage({ baseURL, viewport: { width: 390, height: 844 } });
  await phone.goto(checkout.payUrl);
  await expect(phone).toHaveURL(/\/login/);
  await phone.getByLabel(/username/i).fill(payer.username);
  await phone.getByLabel(/password/i).fill(payer.password);
  await phone.getByRole("button", { name: /^sign in$/i }).click();
  await expect(phone).toHaveURL(checkout.payUrl);
  await expect(phone.getByText("order-12")).toBeVisible();
  await expect(phone.getByText("₱120.00")).toBeVisible();
  await phone.screenshot({ path: test.info().outputPath("order.png"), fullPage: true });

  await phone.getByRole("button", { name: "Continue to pay" }).click();
  await phone.waitForURL(/\/payer\/pay\/.+\/confirm/);
  await phone
    .getByRole("button", { name: /confirm|pay/i })
    .last()
    .click();

  // --- The store sees it paid ---
  await expect
    .poll(
      async () => (await (await request.get(`/v1/checkouts/${checkout.id}`, auth)).json()).status,
      { timeout: 120_000, intervals: [2000] },
    )
    .toBe("PAID");
  const list = await (await request.get("/v1/payments?orderRef=order-12", auth)).json();
  expect(list.data).toHaveLength(1);
  expect(list.data[0]).toMatchObject({ status: "PAID", checkoutId: checkout.id });

  await phone.goto(checkout.payUrl);
  await expect(phone.getByText("This order is already paid.")).toBeVisible();
  await phone.screenshot({ path: test.info().outputPath("paid.png"), fullPage: true });
});
