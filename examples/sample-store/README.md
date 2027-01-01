# Take a HeyPay payment with Tala Stickers

Tala Stickers is a small shop that uses the [public HeyPay Merchant API](https://app.heypayfi.xyz/docs/api).
Choose a sticker, pay in HeyPay, and watch the order turn to **Paid**.

**A live key takes real money. This demo sends no stickers.** A test key creates orders that cannot be paid on the live service.
You can check webhook delivery with either key for free.

Allow about 15 minutes. You need Git, Node.js 22.13 or later, and a HeyPay shop account.
For a live payment, use an approved shop with a linked QR Ph code and an invited pilot customer.

## Get just the shop

Run these commands in a terminal. Git checks out the sample folder without downloading the other source files.

```sh
git clone --depth 1 --filter=blob:none --sparse https://github.com/artisam-heypay/heypay.git
cd heypay
git sparse-checkout set examples/sample-store
cd examples/sample-store
cp .env.example .env
```

The shop uses Node's built-in HTTP server and SQLite. There is no install or build step.

## Start the shop

1. Sign in to HeyPay as the shop. Open **Settings** and select **For developers (API keys and webhooks)**.
2. Select **Create live key**. Copy the key now. HeyPay shows it once.
3. Open `.env` in an editor. Paste the key after `HEYPAY_API_KEY=`. Leave `HEYPAY_WEBHOOK_SECRET=` empty.
4. Save the file. Run `npm start` and open [the local shop](http://localhost:3000).

You should see three stickers. The terminal says webhooks are off. Leave the shop running.
Keep the key and signing secret out of recordings and Git.

## Receive a test event

Open a second terminal and run the following command. Cloudflare gives you a temporary public address without an account.

```sh
npx -y cloudflared tunnel --url http://localhost:3000
```

1. Copy the HTTPS address ending in `.trycloudflare.com`. Keep this terminal open.
2. Visit that address with `/health` at the end. Wait for `ok` before you continue.
3. In **For developers**, paste the address with `/webhooks/heypay` at the end. Select **Save address**.
4. Copy the signing secret starting with `whsec_` into `HEYPAY_WEBHOOK_SECRET` in `.env`. Save the file.
5. In the shop terminal, press Ctrl+C and run `npm start` again.
6. In HeyPay, select **Send test event**. Look for this line in the shop terminal.

```text
HeyPay webhook accepted webhook.test
```

The test event leaves orders alone. To see a refusal, change the last character of the secret in `.env`.
Restart the shop and send another test event. The terminal should show `HeyPay webhook refused invalid signature`.
Restore the secret, restart the shop, and select **Retry** on the failed line in HeyPay.
HeyPay sends a test event once. It tries a payment event up to 6 times in about 7 hours.

## Watch an order turn to Paid

This step spends real money. With a live key, select **Pay with HeyPay** under Calamansi for ₱20.
Keep the order page open. Pay through its link or scan the QR code in HeyPay.
Return to the order page. It changes to **Paid** and shows the payment reference and a link to the Stellar transaction when available.

The terminal logs a line like `HeyPay webhook accepted payment.paid for TS-A234BC56 PAID`.
If the webhook goes missing, the shop checks HeyPay in the background while you view the order.

When you finish, remove the temporary webhook address in HeyPay. Stop both terminals with Ctrl+C.
A new tunnel gets a new address. Save the new address in HeyPay before testing again.

## Adapt the code

- `server.mjs` handles the forms and routes. It takes prices from `src/items.mjs`.
- `src/heypay.mjs` creates checkouts, checks signatures against the raw request, and reads payments.
- `src/orders.mjs` saves each order before the first API call. Retries reuse the order number as the idempotency key. SQLite saves each event ID and order change together.
- `src/views.mjs` renders the pages. `public/order.js` checks the local order status while the customer waits.
- `src/config.mjs` reads the settings. Run `npm test` to exercise the shop against a local fake HeyPay server.

Before taking customer orders, replace the catalog and add customer authentication and order access checks.
Fulfill each paid order once, even when a webhook arrives twice. Use a permanent HTTPS address and store secrets with your host.
The demo deletes orders that nobody paid after two days. Back up the database. For Railway, run one replica and mount a persistent volume at `DATA_DIR`, which defaults to `./data`.
If you need multiple replicas, share the database and rate limits across them.
