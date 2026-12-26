import { expect, test, type Page } from "@playwright/test";
import QRCode from "qrcode";
import { E2E_PORT, MAINNET_PORT, PILOT_INVITED_EMAIL, PILOT_PORT } from "./env";
import {
  createAccount,
  DEMO_QRPH_MERCHANT_NAME,
  ensureActiveMerchant,
  fundPayer,
  invite,
  login,
  newApiContext,
  setEmail,
  signedInLongAgo,
  signup,
  uniqueUser,
} from "./fixtures";

/** The server with no invite list and no limits, where accounts and shops are made. */
const MAIN_URL = `http://localhost:${E2E_PORT}`;
const NOT_INVITED = /invite-only pilot, and this email is not on the list/;

function payerWithEmail(email: string) {
  const user = uniqueUser("pilot");
  createAccount(user, "PAYER");
  setEmail(user, email);
  return user;
}

test.beforeAll(() => invite(PILOT_INVITED_EMAIL));

test.describe("the invite-only pilot", () => {
  test.use({ baseURL: `http://localhost:${PILOT_PORT}` });

  test("lets an admin invite someone and put them out again, at once", async ({
    page,
    browser,
  }) => {
    const email = "newcomer@e2e.test";
    const newcomer = payerWithEmail(email);
    const admin = {
      username: process.env.ADMIN_USERNAME ?? "admin",
      password: process.env.ADMIN_PASSWORD ?? "admin-e2e-pass",
    };
    const office = await browser.newPage();
    const dialog = office.getByRole("dialog");
    await login(office, admin);
    await office.goto("/admin/invites");
    await expect(office.getByText(email)).toHaveCount(0);

    await office.getByLabel("Email addresses").fill(" Newcomer@E2E.test ");
    await office.getByRole("button", { name: "Invite", exact: true }).click();
    await expect(dialog).toContainText(email);
    await dialog.getByRole("button", { name: "Invite" }).click();
    await expect(office.getByText(`Payer account: ${newcomer.username}`)).toBeVisible();
    await login(page, newcomer);

    signedInLongAgo(admin);
    await office.getByRole("button", { name: `Remove ${email}` }).click();
    await dialog.getByRole("button", { name: "Remove" }).click();
    await office.getByLabel("Password").fill(admin.password);
    await expect(office.getByText("Removed", { exact: true })).toHaveCount(0);
    await office.getByLabel("Password").press("Enter");
    await expect(office.getByText(`${email} is removed.`)).toBeVisible();

    await page.goto("/payer/dashboard");
    await expect(page).toHaveURL(/\/login/);
    await office.close();
  });

  test("turns an uninvited person away at sign-up, with the role they picked still picked", async ({
    page,
  }) => {
    await page.goto("/signup");
    const merchant = page.getByRole("radio", { name: /^Merchant/ });
    await expect(merchant).not.toBeChecked();
    await expect(page.getByRole("radio", { name: /^Payer/ })).not.toBeChecked();
    await expect(page.getByLabel("Email")).toHaveCount(0);

    await page.getByText("Merchant", { exact: true }).click();
    await page.getByLabel("Email").fill("stranger@e2e.test");
    await page.getByLabel("Username").fill("stranger");
    await page.getByLabel(/^Password/).fill("Sup3r-Secret-Pw!");
    await page.getByRole("button", { name: /create account|sign up|continue/i }).click();
    await expect(page.getByText(NOT_INVITED)).toBeVisible();
    await expect(page).toHaveURL(/\/signup$/);
    await expect(merchant).toBeChecked();
  });

  test("turns an uninvited account away at sign-in", async ({ page }) => {
    const user = payerWithEmail("stranger@e2e.test");
    await page.goto("/login");
    await page.getByLabel(/username/i).fill(user.username);
    await page.getByLabel(/password/i).fill(user.password);
    await page.getByRole("button", { name: /sign in|log in/i }).click();
    await expect(page.getByText(NOT_INVITED)).toBeVisible();
    await page.goto("/payer/dashboard");
    await expect(page).toHaveURL(/\/login/);
  });

  test("lets an invited payer pay a shop's QR code, up to the limit and not over it", async ({
    page,
  }) => {
    test.slow(); // friendbot funding and settlement take time
    const shop = await newApiContext(MAIN_URL);
    await signup(shop, uniqueUser("pilotshop"), "MERCHANT");
    const { qrphRaw } = await ensureActiveMerchant(shop);
    await shop.dispose();
    const payer = uniqueUser("pilot");
    const wallet = await newApiContext(MAIN_URL);
    await signup(wallet, payer, "PAYER");
    await fundPayer(wallet);
    await wallet.dispose();
    setEmail(payer, PILOT_INVITED_EMAIL);
    const photo = { name: "qr.png", mimeType: "image/png", buffer: await QRCode.toBuffer(qrphRaw) };
    const enterAmount = async (php: string) => {
      await page.goto("/payer/scan");
      await page.locator("input[type=file]").setInputFiles(photo);
      await page.getByLabel("Amount to pay (PHP)").fill(php);
      await page.getByRole("button", { name: /Continue/ }).click();
    };

    await login(page, payer);
    await enterAmount("250.01");
    await expect(
      page.getByText("During the pilot, one payment can be up to ₱250.00."),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/payer\/scan/);

    await enterAmount("250");
    await page.getByRole("button", { name: /^Pay (up to )?\d/ }).click();
    await expect(page.getByText(`sent to ${DEMO_QRPH_MERCHANT_NAME}`)).toBeVisible({
      timeout: 90_000,
    });
  });
});

test.describe("mainnet mode", () => {
  test.use({ baseURL: `http://localhost:${MAINNET_PORT}` });
  const TEST_MONEY = /testnet|test XLM|test money|test mode|test shop|faucet|friendbot/i;

  async function showsNoTestMoney(page: Page, paths: string[]) {
    for (const path of paths) {
      await page.goto(path);
      await expect(page).toHaveURL(new RegExp(path));
      await expect(page.getByRole("heading").first()).toBeVisible();
      await expect(page.locator("body"), path).not.toContainText(TEST_MONEY);
    }
  }

  test("shows a payer no faucet and nothing about test money", async ({ page }) => {
    const payer = payerWithEmail(PILOT_INVITED_EMAIL);
    await login(page, payer);
    await showsNoTestMoney(page, [
      "/payer/dashboard",
      "/payer/scan",
      "/payer/prefund",
      "/payer/swap",
      "/payer/settings",
    ]);
    await page.goto("/payer/dashboard");
    await expect(page.getByText("Stellar Mainnet pilot")).toBeVisible();
    const claim = await page.request.post("/api/wallet/faucet", {
      headers: { origin: `http://localhost:${MAINNET_PORT}` },
    });
    expect(claim.status()).toBe(404);
  });

  test("shows a new shop nothing about test money", async ({ page }) => {
    const shop = uniqueUser("mainshop");
    createAccount(shop, "MERCHANT");
    setEmail(shop, PILOT_INVITED_EMAIL);
    await login(page, shop);
    await showsNoTestMoney(page, ["/merchant/onboarding"]);
  });

  test("is invite-only without being told to be", async ({ page }) => {
    const user = payerWithEmail("stranger@e2e.test");
    await page.goto("/login");
    await page.getByLabel(/username/i).fill(user.username);
    await page.getByLabel(/password/i).fill(user.password);
    await page.getByRole("button", { name: /sign in|log in/i }).click();
    await expect(page.getByText(NOT_INVITED)).toBeVisible();
  });
});
