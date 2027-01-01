/** @typedef {import("./types.d.ts").Order} Order */
/** @typedef {import("./types.d.ts").Item} Item */

class SafeHtml {
  constructor(text) {
    this.text = text;
  }
}

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function toHtml(value) {
  if (value instanceof SafeHtml) return value.text;
  if (Array.isArray(value)) return value.map(toHtml).join("");
  if (value === null || value === undefined) return "";
  return String(value).replace(/[&<>"']/g, (character) => ENTITIES[character]);
}

/** Builds HTML from a template and escapes every value put into it. */
function html(strings, ...values) {
  return new SafeHtml(String.raw({ raw: strings }, ...values.map(toHtml)));
}

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

function safeUrl(value) {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  const isSafe =
    url.protocol === "https:" || (url.protocol === "http:" && LOCAL_HOSTS.includes(url.hostname));
  return isSafe ? url.href : null;
}

const peso = (amount) => `₱${amount}`;

const philippineTime = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Manila",
});

function page({ title, testMode, script = null, main }) {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title}</title>
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="stylesheet" href="/style.css" />
        <script src="/forms.js" type="module"></script>
        ${script}
      </head>
      <body>
        <header>
          <p class="notice">${testMode ? TEST_NOTICE : REAL_MONEY_NOTICE}</p>
          <a class="logo" href="/"
            ><img src="/logo.svg" alt="Tala Stickers" width="207" height="36"
          /></a>
        </header>
        <main>${main}</main>
        <footer>
          <p>
            For developers: this store is a small example of how to take payments with the HeyPay
            API.
          </p>
        </footer>
      </body>
    </html>`.text;
}

const REAL_MONEY_NOTICE = html`This is a demo store made by the HeyPay team.
  <strong>Payments are real money. Nothing is delivered.</strong>`;

const TEST_NOTICE = html`This is a demo store made by the HeyPay team.
  <strong>Orders here are tests. Nothing is delivered.</strong>`;

export function storePage({ items, testMode }) {
  return page({
    title: "Tala Stickers",
    testMode,
    main: html`
      <h1>Stickers of things from home</h1>
      <ul class="shelf">
        ${items.map(shelfItem)}
      </ul>
      <section class="steps">
        <h2>How it works</h2>
        <ol>
          <li>Choose a sticker. The store makes an order for you.</li>
          <li>Pay for the order in HeyPay.</li>
          <li>Come back to the store. Your order turns to Paid by itself.</li>
        </ol>
      </section>
    `,
  });
}

/** @param {Item} item */
function shelfItem(item) {
  const labelId = `item-${item.id}`;
  return html`<li>
    <img src="${item.image}" alt="" />
    <div>
      <h2 id="${labelId}">${item.name} <span class="price">${peso(item.pricePhp)}</span></h2>
      <p>${item.blurb}</p>
      <form method="post" action="/orders">
        <input type="hidden" name="item" value="${item.id}" />
        <button data-busy="Making your order" aria-describedby="${labelId}">Pay with HeyPay</button>
      </form>
    </div>
  </li>`;
}

const STATUS_VIEWS = {
  NEW: {
    heading: "The payment is not ready",
    body: newBody,
  },
  OPEN: {
    heading: "Pay",
    body: openBody,
  },
  PROCESSING: {
    heading: "Your payment is under way",
    announcement: "Your payment is under way. Do not pay again.",
    body: processingBody,
  },
  PAID: {
    heading: "Paid",
    announcement: "Paid. The store received your payment.",
    body: paidBody,
  },
  REFUNDED: {
    heading: "Your money was returned",
    body: refundedBody,
  },
  FAILED: {
    heading: "The payment did not go through",
    body: failedBody,
  },
  EXPIRED: {
    heading: "QR code expired",
    body: expiredBody,
  },
};

/** The time to pay is over, and HeyPay did not say yet how the order ended. */
const CHECKING_VIEW = {
  heading: "The time to pay has ended",
  body: checkingBody,
};

/** @param {Order} order */
function viewOf({ status, checkout }) {
  const isLate = status === "OPEN" && Date.parse(checkout?.expiresAt ?? "") <= Date.now();
  return isLate ? CHECKING_VIEW : STATUS_VIEWS[status];
}

/** @param {{ order: Order, item: Item, problem?: string | null, testMode: boolean }} props */
export function orderPage({ order, item, problem, testMode }) {
  const view = viewOf(order);
  const payable = view === STATUS_VIEWS.OPEN;
  const heading = payable ? `${view.heading} ${peso(order.amountPhp)}` : view.heading;
  return page({
    title: `${heading} | Order ${order.id} | Tala Stickers`,
    testMode,
    script: html`<script src="/order.js" type="module"></script>`,
    main: html`
      <p id="announcement" class="visually-hidden" role="status"></p>
      <article
        id="order"
        data-status="${order.status}"
        data-has-proof="${Boolean(order.payment?.proof)}"
        data-status-url="${orderPath(order)}/status"
        data-announcement="${view.announcement ?? heading}"
      >
        <img class="order-sticker" src="${item.image}" alt="" />
        <div class="order-summary">
          <h1 tabindex="-1">${heading}</h1>
          <dl>
            <div>
              <dt>Sticker</dt>
              <dd>${item.name}</dd>
            </div>
            <div data-amount ${payable ? "hidden" : ""}>
              <dt>Amount</dt>
              <dd>${peso(order.amountPhp)}</dd>
            </div>
            <div>
              <dt>Order number</dt>
              <dd>${order.id}</dd>
            </div>
          </dl>
        </div>
        ${view.body({ order, problem, testMode })}
      </article>
    `,
  });
}

const orderPath = (order) => `/orders/${encodeURIComponent(order.id)}`;

function newBody({ order, problem }) {
  return html`<div class="order-body">
    <p>${problem || "The store could not get a payment page from HeyPay. You have not paid."}</p>
    <form method="post" action="${orderPath(order)}/checkout">
      <button data-busy="Trying again">Try again</button>
    </form>
  </div>`;
}

function openBody({ order, testMode }) {
  const payUrl = safeUrl(order.checkout?.payUrl);
  return html`<div class="order-body">
      ${updatesNote("if your payment arrived", html`Waiting<span> for payment</span>`, order.checkout?.expiresAt)}
      ${testMode ? html`<p>This is a test order. It cannot be paid with real money.</p>` : null}
      ${
        payUrl
          ? html`<a
                class="button"
                href="${payUrl}"
                target="_blank"
                rel="noopener"
                aria-describedby="new-tab"
                >Pay with HeyPay</a
              >
              <p id="new-tab">Opens in a new tab. Keep this page open.</p>`
          : html`<p>The payment link does not work. <a href="/">Go back and order again.</a></p>`
      }
    </div>
    ${qrCode(order)}
    <template id="checking" data-heading="${CHECKING_VIEW.heading}">${checkingBody()}</template>`;
}

function checkingBody() {
  return html`<div class="order-body">
    <p>The store is asking HeyPay if your payment arrived. Do not pay or order again yet.</p>
    ${updatesNote("the answer", "Checking payment status")}
  </div>`;
}

function payUntil(expiresAt) {
  const date = new Date(expiresAt ?? NaN);
  if (Number.isNaN(date.getTime())) return null;
  return html`<span class="deadline" data-now="${Date.now()}">
    You can pay until
    <time datetime="${date.toISOString()}">${philippineTime.format(date)} (Philippine time)</time>.
  </span>`;
}

function updatesNote(reason, label, expiresAt) {
  return html`<div class="payment-status">
    <p data-updates-note>Reload this page to see ${reason}.</p>
    <div class="activity" hidden>
      <progress aria-labelledby="activity-label"></progress>
      <span id="activity-label">${label}</span>
      <span data-checked hidden>Just checked</span>
    </div>
    <p data-connection-error hidden>Connection lost. Retrying automatically.</p>
    ${payUntil(expiresAt)}
    <button type="button" data-check hidden>Check status</button>
  </div>`;
}

function qrCode(order) {
  const picture = order.checkout?.qrDataUrl;
  if (!picture?.startsWith("data:image/png;base64,")) return null;
  return html`<figure>
    <img
      width="320"
      height="320"
      src="${picture}"
      alt="QR code to pay ${peso(order.amountPhp)} for order ${order.id} with HeyPay"
    />
    <figcaption>
      <strong>Scan with the HeyPay app</strong>
      Other wallets like GCash pay the shop directly and won’t mark this order as paid.
    </figcaption>
  </figure>`;
}

function processingBody() {
  return html`<div class="order-body">
    <p><strong>Do not pay again.</strong> HeyPay is sending your payment to the store.</p>
    ${updatesNote("if your payment arrived", "Confirming payment")}
  </div>`;
}

function paidBody({ order }) {
  return html`<div class="order-body">
    <p>Thank you. The store received your payment. This is a demo, so no sticker will come.</p>
    ${proofLink(order, "See the payment on Stellar")} ${paymentSource(order)} ${backToStore()}
  </div>`;
}

function refundedBody({ order }) {
  return html`<div class="order-body">
    <p>The store was not paid. The money went back to your HeyPay wallet.</p>
    ${proofLink(order, "See the refund on Stellar")} ${paymentSource(order)} ${backToStore()}
  </div>`;
}

function proofLink(order, label) {
  const proof = order.payment?.proof;
  if (!proof) {
    return html`<p>The link to the public record on Stellar will appear here soon.</p>
      ${updatesNote("the link", "Waiting for the Stellar link")}`;
  }
  const url = safeUrl(proof.url);
  if (!url) return html`<p>Stellar transaction: <code>${proof.txHash}</code></p>`;
  return html`<a class="button" href="${url}" target="_blank" rel="noopener">${label}</a>`;
}

function paymentSource(order) {
  const reference = order.payment?.reference;
  return html`<div class="fine-print">
    ${reference ? html`<p>Payment reference: <code>${reference}</code></p>` : null}
    ${
      order.eventId
        ? html`<p>
            The store learned this from a signed message sent by HeyPay. Message number:
            <code>${order.eventId}</code>
          </p>`
        : html`<p>The store learned this by asking HeyPay.</p>`
    }
  </div>`;
}

const backToStore = () => html`<p><a href="/">Back to the store</a></p>`;

function restart(order) {
  return html`<form method="post" action="${orderPath(order)}/restart">
      <button data-busy="Creating a new QR code">Get a new QR code</button>
    </form>
    ${backToStore()}`;
}

function failedBody({ order }) {
  return html`<div class="order-body">
    <p>Check your HeyPay wallet before starting a new order for the same sticker.</p>
    ${restart(order)}
  </div>`;
}

function expiredBody({ order }) {
  return html`<div class="order-body">
    <p>This order closed without payment. Get a new code to order the same sticker.</p>
    ${restart(order)}
  </div>`;
}

export function messagePage({ title, message, testMode }) {
  return page({
    title: `${title} | Tala Stickers`,
    testMode,
    main: html`<div class="message">
      <h1>${title}</h1>
      <p>${message}</p>
      <a class="button" href="/">Back to the store</a>
    </div>`,
  });
}
