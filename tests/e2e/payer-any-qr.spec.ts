import { test, expect, type APIRequestContext } from "@playwright/test";
import QRCode from "qrcode";
import {
  crc16ccitt,
  uniqueUser,
  signup,
  login,
  fundWithFriendbot,
  newApiContext,
} from "./fixtures";

const tlv = (tag: string, value: string) =>
  `${tag}${String(value.length).padStart(2, "0")}${value}`;

/** A personal receive code with the national layout, owned by no HeyPay merchant. */
function personalCode(name: string): string {
  const account = `E2E${Date.now()}${Math.floor(Math.random() * 1e4)}`;
  const owner = tlv(
    "27",
    tlv("00", "com.p2pqrpay") +
      tlv("01", "GXCHPHM2XXX") +
      tlv("02", "99964403") +
      tlv("03", "217020000000001") +
      tlv("04", account),
  );
  const body =
    tlv("00", "01") +
    tlv("01", "11") +
    owner +
    tlv("52", "6016") +
    tlv("53", "608") +
    tlv("58", "PH") +
    tlv("59", name) +
    tlv("60", "MANILA") +
    "6304";
  return body + crc16ccitt(body);
}

async function fundedPayer(ctx: APIRequestContext) {
  const payer = uniqueUser("anyqr");
  await signup(ctx, payer, "PAYER");
  const addr = await ctx.get("/api/wallet/deposit-address");
  expect(addr.ok(), await addr.text()).toBeTruthy();
  await fundWithFriendbot(ctx, (await addr.json()).publicKey);
  await expect
    .poll(
      async () => {
        const sync = await ctx.post("/api/wallet/sync", { data: {} });
        return sync.ok() ? Number((await sync.json()).balanceXlm) : 0;
      },
      { timeout: 60_000, intervals: [2000] },
    )
    .toBeGreaterThan(100);
  return payer;
}

const statusOf = async (ctx: APIRequestContext, id: string) => {
  const res = await ctx.get(`/api/payments/${id}`);
  return res.ok() ? ((await res.json()).payment.status as string) : "ERR";
};

test("payer scans a personal QR no merchant owns, sees the warning, and pays it", async ({
  page,
  baseURL,
}) => {
  test.slow();
  const ctx = await newApiContext(baseURL);
  const payer = await fundedPayer(ctx);
  const code = personalCode("JU** D.");

  await login(page, payer);
  await page.goto("/payer/scan");
  await page.locator('input[type="file"]').setInputFiles({
    name: "qr.png",
    mimeType: "image/png",
    buffer: await QRCode.toBuffer(code, { width: 640, margin: 4 }),
  });
  await page.getByLabel("Amount to pay (PHP)").fill("250");
  await page.keyboard.press("Enter");

  await expect(page).toHaveURL(/\/payer\/pay\/.+\/confirm/, { timeout: 30_000 });
  await expect(page.getByText("JU** D.").first()).toBeVisible();
  await expect(page.getByText(/HeyPay has not verified this payee/)).toBeVisible();
  await expect(page.getByText(/^GCash account ending in .{4}$/)).toBeVisible();
  const paymentId = page.url().match(/pay\/([^/]+)\/confirm/)![1]!;

  await page.getByRole("button", { name: /^Pay (up to )?\d/ }).click();
  await expect
    .poll(() => statusOf(ctx, paymentId), { timeout: 90_000, intervals: [2000] })
    .toBe("SETTLED");
  await ctx.dispose();
});

test("a failed payout to such a code refunds the payer, and the cap holds", async ({
  page,
  baseURL,
}) => {
  test.slow();
  const ctx = await newApiContext(baseURL);
  const payer = await fundedPayer(ctx);
  const qrRaw = personalCode("MA** S.");

  const tooMuch = await ctx.post("/api/payments/quote", {
    data: { qrRaw, amountPhp: "5000.01" },
  });
  expect(tooMuch.status()).toBe(400);

  const quote = await ctx.post("/api/payments/quote", { data: { qrRaw, amountPhp: "66.66" } });
  expect(quote.ok(), await quote.text()).toBeTruthy();
  const { paymentId } = await quote.json();

  await login(page, payer);
  await page.goto(`/payer/pay/${paymentId}/confirm`);
  await page.getByRole("button", { name: /^Pay (up to )?\d/ }).click();
  await expect
    .poll(() => statusOf(ctx, paymentId), { timeout: 120_000, intervals: [2000] })
    .toBe("REFUNDED");
  await ctx.dispose();
});
