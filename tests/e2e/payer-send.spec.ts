import { test, expect } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk";
import { uniqueUser, signup, login, fundPayer, newApiContext } from "./fixtures";

const ANSWER_LOST = /It cannot send twice/;

test("payer reviews a send, loses the answer, checks again, and sends once", async ({
  page,
  baseURL,
}) => {
  test.slow(); // friendbot funding and a real testnet transaction take time

  const payer = uniqueUser("sender");
  const payerCtx = await newApiContext(baseURL);
  await signup(payerCtx, payer, "PAYER");
  await fundPayer(payerCtx);
  await payerCtx.dispose();

  const destination = Keypair.random().publicKey();
  await login(page, payer);
  await page.goto("/payer/send");
  await page.getByLabel("Amount in XLM").fill("5");
  await page.getByLabel("Stellar address").fill(destination);
  await page.getByRole("button", { name: "Review" }).click();

  await expect(page.getByRole("heading", { name: "Review send" })).toBeVisible();
  await expect(page.getByText("This opens a new Stellar account.")).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill(payer.password);

  // The server sends the money, and its answer never reaches the browser.
  await page.route(
    "**/api/wallet/send",
    async (route) => {
      await route.fetch({ timeout: 90_000 });
      await route.abort("connectionreset");
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Send 5 XLM" }).click();
  await expect(page.getByText(ANSWER_LOST)).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole("button", { name: "Back" })).toBeHidden();

  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByRole("heading", { name: "Sent 5 XLM" })).toBeVisible({ timeout: 90_000 });

  // One send: in the payer's list, and at the address it went to.
  const short = `${destination.slice(0, 4)}…${destination.slice(-4)}`;
  await page.reload();
  const recent = page.locator("section", {
    has: page.getByRole("heading", { name: "Recent sends" }),
  });
  await expect(recent.getByText(short)).toHaveCount(1);
  const account = await page.request.get(
    `https://horizon-testnet.stellar.org/accounts/${destination}`,
  );
  const { balances } = (await account.json()) as { balances: { balance: string }[] };
  expect(balances[0]!.balance).toBe("5.0000000");
});
