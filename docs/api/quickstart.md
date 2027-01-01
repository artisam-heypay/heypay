# Connect your website to HeyPay

Your website asks HeyPay to collect a peso payment for an order. The customer pays with HeyPay, your shop receives pesos, and HeyPay tells your server that the order is paid.

## What you build

Your server does three things:

1. It creates a **checkout** for each order and gets back a payment link and a QR code.
2. It receives a signed **webhook** when the payment is paid, refunded, or failed.
3. It asks HeyPay about the order when no webhook comes.

You need:

- an invitation to the HeyPay pilot. Ask for one at [heypay@artisam.xyz](mailto:heypay@artisam.xyz).
- a HeyPay shop account with your QR Ph code linked. HeyPay must approve the shop before it can take real payments.
- Node 22 to run the JavaScript examples. The API itself works from any language.

> **Pilot limits.** One payment can be up to ₱250. Each customer also has a limit for 24 hours. Only customers who are invited to the pilot can pay.

The [sample store](https://github.com/artisam-heypay/heypay/tree/develop/examples/sample-store) is a small working shop that uses everything on this page.

## Make a key

1. Sign in to HeyPay with your shop account and open **Settings**.
2. Open **For developers (API keys and webhooks)**.
3. Select **Create test key**.
4. Copy the key. HeyPay shows it only once.
5. Save the key in a file named `.env` on your server.

```sh .env
HEYPAY_API_KEY=hp_test_replace_me
HEYPAY_WEBHOOK_SECRET=whsec_replace_me
```

You get the webhook secret in a later step.

| Key        | What it is for                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------- |
| `hp_test_` | Building. You can create checkouts and receive test events. A test checkout cannot be paid on the live service. |
| `hp_live_` | Real orders and real pesos.                                                                                     |

> **Keep the key on your server.** Never put it in a web page, a mobile app, or a Git repository. If someone else sees it, select **Rotate** next to the key in Settings, then **Replace key**. The old key stops working right away.

## Create a checkout

Try it in a terminal first, from the folder that holds your `.env` file.

```sh Terminal
. ./.env

curl https://app.heypayfi.xyz/v1/checkouts \
  -H "Authorization: Bearer $HEYPAY_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-1042" \
  -d '{"amountPhp": "20.00", "orderRef": "1042"}'
```

HeyPay answers with the checkout. The long values are cut short here.

```json Answer
{
  "id": "chk_9f2c4e6a8b0d1f3e5a7c",
  "mode": "TEST",
  "status": "OPEN",
  "orderRef": "1042",
  "amountPhp": "20.00",
  "payUrl": "https://app.heypayfi.xyz/payer/checkout/chk_9f2c4e6a8b0d1f3e5a7c",
  "qrPayload": "00020101021228...",
  "qrDataUrl": "data:image/png;base64,iVBORw0KGgo...",
  "paymentId": null,
  "escrow": null,
  "expiresAt": "2026-12-30T05:00:00.000Z",
  "createdAt": "2026-12-30T04:00:00.000Z"
}
```

This is the same request from Node.

```js create-checkout.mjs
export async function createCheckout(order) {
  const res = await fetch("https://app.heypayfi.xyz/v1/checkouts", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.HEYPAY_API_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `order-${order.id}`,
    },
    body: JSON.stringify({ amountPhp: order.total, orderRef: order.id }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const answer = await res.json().catch(() => null);
    throw new Error(`HeyPay answered ${res.status}: ${answer?.error?.message}`);
  }
  return res.json();
}

// Only when you run this file, not when your shop imports it.
if (process.argv[1] === import.meta.filename) {
  const checkout = await createCheckout({ id: "1042", total: "20.00" });
  console.log(checkout.id, checkout.status, checkout.payUrl);
}
```

```sh Terminal
node --env-file=.env create-checkout.mjs
```

It prints the same `id` as before, because the `Idempotency-Key` is the same.

Save `id`, `amountPhp`, `mode`, `status`, and `expiresAt` with your order before you send the customer to pay. You need them to check the webhook.

The `Idempotency-Key` makes a retry safe. The same key with the same order and amount returns the checkout that already exists, even when that checkout has expired. To let a customer try again after a checkout is `EXPIRED`, `FAILED`, or `REFUNDED`, use a new key such as `order-1042-2`. Do not make a second checkout while the first one is `OPEN` or `PROCESSING`, because the customer could pay both.

## Send the customer to pay

Pick one:

- Redirect the customer to `payUrl`. They sign in to HeyPay and pay there.
- Show `qrDataUrl` as an image. The customer scans it with the scanner in HeyPay.

```html Your payment page
<a href="PAY_URL">Pay with HeyPay</a>
<img src="QR_DATA_URL" alt="QR code to pay order 1042 with HeyPay" width="256" height="256" />
```

HeyPay does not send the customer back to your website after they pay. Show the state of the order on your own order page, and update it when the webhook comes.

> **Tell customers to scan with HeyPay.** The code is a real QR Ph code, also for a test checkout. A customer who scans it with GCash or a bank app pays your shop's account directly. HeyPay does not see that payment, so the order stays `OPEN` and no webhook comes.

## Receive the webhook

HeyPay sends a `POST` request to your server when a payment is paid, refunded, or failed. Each request has an `X-HeyPay-Signature` header, so your server can tell that HeyPay sent it.

### Check the signature

Save this file as it is. It works in any Node framework.

```js verify-heypay.mjs
import { createHmac, timingSafeEqual } from "node:crypto";

const FIVE_MINUTES = 5 * 60;

/** Returns the event, or null when HeyPay did not sign this message just now. */
export function verifyHeyPay(rawBody, signature, secret) {
  if (!secret) throw new Error("The HeyPay webhook secret is not set.");
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(signature ?? "") ?? [];
  if (!v1) return null;
  if (Math.abs(Date.now() / 1000 - Number(t)) > FIVE_MINUTES) return null;
  const expected = createHmac("sha256", secret).update(`${t}.`).update(rawBody).digest();
  if (!timingSafeEqual(expected, Buffer.from(v1, "hex"))) return null;
  return JSON.parse(rawBody);
}
```

The function depends on four rules. Keep them if you write it in another language.

- **Sign the raw body.** Use the exact bytes that arrived. JSON that you parsed and wrote out again can have different bytes, and then the signature does not match.
- **Compare in constant time.** `===` can stop at the first wrong character, and the time it takes helps an attacker guess the signature.
- **Refuse old and future messages.** The signature covers the time `t`. More than 5 minutes off in either direction means that somebody may be sending a recorded message again.
- **Use the whole secret.** The `whsec_` at the start is part of it.

### Handle the event

This server receives the webhook and updates one order. It keeps the order in memory so that you can run it now. To try it with a real payment, put in the `id`, amount, and mode of your own checkout. In your shop, use your database instead.

```js webhook.mjs
import { createServer } from "node:http";
import { verifyHeyPay } from "./verify-heypay.mjs";

const secret = process.env.HEYPAY_WEBHOOK_SECRET;
const port = process.env.PORT ?? 4000;

// What you saved when you created each checkout, by order number.
const orders = new Map([
  [
    "1042",
    { checkoutId: "chk_9f2c4e6a8b0d1f3e5a7c", amountPhp: "20.00", mode: "LIVE", status: "OPEN" },
  ],
]);
const handledEvents = new Set();

function handle(event) {
  if (event.type === "webhook.test") return console.log(event.data.message);

  const { payment, checkoutStatus } = event.data;
  const order = orders.get(payment.orderRef);
  const matches =
    order?.checkoutId === payment.checkoutId &&
    order.amountPhp === payment.amountPhp &&
    order.mode === event.mode;
  if (!matches) return console.log(`${event.type} ${payment.reference} is not for an order here`);

  const isOver = (status) => ["PAID", "REFUNDED", "FAILED", "EXPIRED"].includes(status);
  if (order.status === "PAID" || !isOver(checkoutStatus)) return;
  if (isOver(order.status) && checkoutStatus !== "PAID") return;
  order.status = checkoutStatus;
  console.log(`Order ${payment.orderRef} is ${order.status}`);
}

const server = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/heypay") return res.writeHead(404).end();
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 64 * 1024) return req.destroy(); // Far too long to be from HeyPay.
      chunks.push(chunk);
    }
    const event = verifyHeyPay(Buffer.concat(chunks), req.headers["x-heypay-signature"], secret);
    if (!event) return res.writeHead(401).end();

    // In a database, save the event id and the order in one transaction.
    if (!handledEvents.has(event.id)) {
      handle(event);
      handledEvents.add(event.id);
    }
    res.writeHead(204).end();
  } catch (err) {
    console.error(err);
    res.writeHead(500).end();
  }
});
server.listen(port, () => console.log(`Listening on port ${port}`));
```

Deliver the order when its status becomes `PAID`, and at no other time. Before that, the handler checks three more things:

- **It skips an event that it already handled.** It uses the `id` in the signed body. Never use the `X-HeyPay-Event-Id` header for this check, because the signature does not cover the header and anyone can change it.
- **The payment matches the order.** `checkoutId`, `amountPhp`, and `mode` must be the ones that you saved. Without this check, a test payment or a payment for a cheaper order could mark this one as paid.
- **A late event does not undo a payment.** An order that is `PAID` stays `PAID`. An order that you closed as `EXPIRED`, `FAILED`, or `REFUNDED` changes only when a `payment.paid` event for the same checkout comes after all.

This is what the body of a `payment.paid` event looks like. The transaction links are cut short.

```json payment.paid
{
  "id": "evt_5b1d0c8e7f2a4b6c9d3e1f70",
  "type": "payment.paid",
  "createdAt": "2026-12-30T04:05:00.000Z",
  "mode": "LIVE",
  "data": {
    "payment": {
      "id": "cmjsv2k4x0003l804h1q9w7ab",
      "reference": "TXN-N6ZVNPZG",
      "status": "PAID",
      "checkoutId": "chk_9f2c4e6a8b0d1f3e5a7c",
      "orderRef": "1042",
      "amountPhp": "20.00",
      "asset": "XLM",
      "amountAsset": "5.7142858",
      "escrow": {
        "deposit": {
          "txHash": "3f8a...",
          "url": "https://stellar.expert/explorer/public/tx/3f8a..."
        },
        "release": {
          "txHash": "b71c...",
          "url": "https://stellar.expert/explorer/public/tx/b71c..."
        },
        "refund": null
      },
      "createdAt": "2026-12-30T04:03:00.000Z",
      "settledAt": "2026-12-30T04:05:00.000Z"
    },
    "checkoutStatus": "PAID"
  }
}
```

If you use a framework, read the raw body before anything parses it:

- In Express, put `express.raw({ type: "application/json" })` on the webhook route and pass `req.body`.
- In a Next.js route handler, pass `await request.text()`.

### Connect it

HeyPay can only reach a public `https://` address, so your own computer needs a tunnel. This one is free and needs no account. Install [cloudflared](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/) first.

```sh Terminal
cloudflared tunnel --url http://localhost:4000
```

1. In HeyPay, open **Settings**, then **For developers (API keys and webhooks)**.
2. Under **Webhooks**, enter the address of your server with `/heypay` at the end, and select **Save address**.
3. Copy the signing secret into `.env`. HeyPay shows it only once, when you save your first address. A later address keeps the same secret. If you lost it, select **Replace secret**.
4. Start the server in a second terminal with the next command.
5. Back in Settings, select **Send test event**.

```sh Terminal
node --env-file=.env webhook.mjs
```

Your terminal prints the message from the test event, and the event becomes **Delivered** in Settings. The tunnel gets a new address each time you start it, so save the new one in Settings when that happens.

## Retries, repeats, and order

- **Answer within 10 seconds.** Any 2xx status means that you have the event. Do slow work, such as sending an email, after you answer.
- **HeyPay tries 6 times.** After a failed try it waits 30 seconds, then 2 minutes, 10 minutes, 1 hour, and 6 hours. A redirect counts as a failure. After the last try, select **Retry** next to the event in Settings. A test event is tried only once.
- **An event can come more than once.** The `id` and the body stay the same. Each try has a new signature with the time of that try.
- **Events can come out of order.** An old event that is tried again can arrive after a newer one.
- **`payment.failed` does not always end the order.** The customer can try again while `checkoutStatus` is `OPEN`.
- **No event comes when a checkout expires.** Nothing was paid, so there is no payment to tell you about. Check the order yourself, as the next section shows.
- **`payment.paid` also comes for payments at your counter.** When a customer scans your shop's own QR code, `checkoutId`, `orderRef`, and `checkoutStatus` are `null`.

## Check an order yourself

Ask HeyPay when the order is still open after `expiresAt`, or when your server was offline. Use the `id` that you got when you created the checkout, in place of the one in these commands.

```sh Terminal
. ./.env

curl https://app.heypayfi.xyz/v1/checkouts/chk_9f2c4e6a8b0d1f3e5a7c \
  -H "Authorization: Bearer $HEYPAY_API_KEY"
```

```js check-order.mjs
export async function getCheckout(id) {
  const res = await fetch(`https://app.heypayfi.xyz/v1/checkouts/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${process.env.HEYPAY_API_KEY}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const answer = await res.json().catch(() => null);
    throw new Error(`HeyPay answered ${res.status}: ${answer?.error?.message}`);
  }
  return res.json();
}

if (process.argv[1] === import.meta.filename) {
  const checkout = await getCheckout(process.argv[2]);
  console.log(checkout.orderRef, checkout.amountPhp, checkout.status);
}
```

```sh Terminal
node --env-file=.env check-order.mjs chk_9f2c4e6a8b0d1f3e5a7c
```

Treat `status` the way the webhook handler treats `checkoutStatus`. `PAID` means that you can deliver. `EXPIRED` means that you can close the order. If it is `PROCESSING`, ask again in a minute.

## Go live

1. Check that HeyPay approved your shop and that your QR Ph code is linked.
2. Select **Create live key** and put the key on your production server. A live key and a test key cannot see each other's checkouts.
3. Save the address of your production server under **Webhooks**. A shop has one address, and it gets both test and live events.
4. Put the signing secret on that server. If you select **Replace secret**, the old secret stops working right away.
5. Select **Send test event** and check that it is **Delivered**.
6. Run `curl -i -d '{}' https://your-shop.example/heypay` with your own address, and check that your server answers 401.
7. Check that your order page tells customers to scan with HeyPay, not with a bank app.
8. Pay one small real order with an invited customer account, and check that the order becomes `PAID` on your website.

If something does not work, write to [heypay@artisam.xyz](mailto:heypay@artisam.xyz) with the checkout's `id`. Never send your key or your signing secret.
