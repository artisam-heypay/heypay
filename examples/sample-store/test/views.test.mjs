import assert from "node:assert/strict";
import { test } from "node:test";

import { ITEMS } from "../src/items.mjs";
import { messagePage, orderPage, storePage } from "../src/views.mjs";

const PROOF = {
  kind: "release",
  txHash: "ab12",
  url: "https://stellar.expert/explorer/public/tx/ab12",
};

function makeOrder(changes = {}) {
  return {
    id: "TALA-1001",
    itemId: "calamansi",
    amountPhp: "20.00",
    status: "OPEN",
    createdAt: "2026-12-30T07:30:00.000Z",
    checkout: {
      id: "chk_9f2c4e6a8b0d1f3e5a7c",
      mode: "LIVE",
      payUrl: "https://app.example.com/pay/chk_9f2c4e6a8b0d1f3e5a7c",
      qrDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      expiresAt: "2099-12-30T07:45:00.000Z",
    },
    payment: null,
    eventId: null,
    ...changes,
  };
}

const makeCheckout = (changes) => ({ ...makeOrder().checkout, ...changes });

const render = (changes, props = {}) =>
  orderPage({ order: makeOrder(changes), item: ITEMS[0], testMode: false, ...props });

const count = (text, part) => text.split(part).length - 1;

test("the shop has three stickers and exactly one costs 20 pesos", () => {
  assert.deepEqual(
    ITEMS.map((item) => item.pricePhp),
    ["20.00", "35.00", "50.00"],
  );
});

test("the store page has one order form with a Pay with HeyPay button for each item", () => {
  const page = storePage({ items: ITEMS, testMode: false });
  assert.equal(count(page, 'action="/orders"'), 3);
  assert.equal(count(page, ">Pay with HeyPay</button"), 3);
  for (const item of ITEMS) {
    assert.ok(page.includes(`name="item" value="${item.id}"`));
    assert.ok(page.includes(`₱${item.pricePhp}`));
  }
});

test("the store page and the order page say that this is a demo with real payments", () => {
  for (const page of [storePage({ items: ITEMS, testMode: false }), render()]) {
    assert.match(page, /demo store made by the HeyPay team/);
    assert.match(page, /Payments are real money\. Nothing is delivered\./);
  }
});

test("a new order shows the problem and a Try again button", () => {
  const page = render({ status: "NEW", checkout: null }, { problem: "HeyPay did not answer." });
  assert.match(page, /HeyPay did not answer\./);
  assert.match(page, /action="\/orders\/TALA-1001\/checkout"/);
  assert.match(page, />Try again<\/button/);
});

test("an open order can be paid by link or by QR code", () => {
  const page = render();
  assert.match(page, />Pay ₱20.00<\/h1>/);
  assert.match(page.replace(/<[^>]+>/g, ""), /Waiting for payment/);
  assert.doesNotMatch(page, /\/restart/);
  assert.match(page, /href="https:\/\/app\.example\.com\/pay\/[^"]+"[^>]*rel="noopener"/);
  assert.match(page, />Pay with HeyPay<\/a/);
  assert.match(page, /src="data:image\/png;base64,iVBORw0KGgo="/);
  assert.match(page, /datetime="2099-12-30T07:45:00\.000Z"/);
  assert.match(page, /3:45\sPM \(Philippine time\)/);
  assert.ok(page.indexOf("Pay with HeyPay</a") < page.indexOf("<figure>"));
});

test("a test order says that real money cannot pay it", () => {
  const page = render({}, { testMode: true });
  assert.match(page, /This is a test order\. It cannot be paid with real money\./);
  assert.doesNotMatch(page, /Payments are real money/);
});

test("an order that is being paid says not to pay again and has no way to pay", () => {
  const page = render({ status: "PROCESSING" });
  assert.match(page, /Do not pay again\./);
  assert.doesNotMatch(page, /Pay with HeyPay|<figure>/);
});

test("a paid order shows Paid, the proof, the reference and the event", () => {
  const page = render({
    status: "PAID",
    payment: { reference: "HP-77", proof: PROOF },
    eventId: "evt_123",
  });
  assert.match(page, /<h1[^>]*>Paid<\/h1>/);
  assert.match(page, /data-has-proof="true"/);
  assert.ok(page.includes(`href="${PROOF.url}"`));
  assert.match(page, />See the payment on Stellar</);
  assert.match(page, /HP-77/);
  assert.match(page, /signed message[\s\S]*evt_123/);
});

test("a paid order without proof says that the link will come", () => {
  const page = render({ status: "PAID", payment: { reference: null, proof: null } });
  assert.match(page, /data-has-proof="false"/);
  assert.match(page, /will appear here soon/);
  assert.match(page, /by asking HeyPay/);
  assert.doesNotMatch(page, /Payment reference/);
});

test("a refunded order links to the refund", () => {
  const proof = { ...PROOF, kind: "refund" };
  const page = render({ status: "REFUNDED", payment: { reference: "HP-77", proof } });
  assert.match(page, /went back to your HeyPay wallet/);
  assert.match(page, />See the refund on Stellar</);
});

for (const status of ["FAILED", "EXPIRED"]) {
  test(`an order that is ${status} offers to order again`, () => {
    const page = render({ status });
    assert.match(page, /action="\/orders\/TALA-1001\/restart"/);
    assert.match(page, />Get a new QR code<\/button>/);
    assert.doesNotMatch(page, /Pay with HeyPay|<figure>/);
  });
}

const ATTACK = `"><script>alert('x')</script>&`;
const ESCAPED = "&quot;&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;&amp;";

test("hostile text is escaped wherever it is shown", () => {
  const item = { id: ATTACK, name: ATTACK, blurb: ATTACK, pricePhp: ATTACK, image: ATTACK };
  const hostile = {
    id: ATTACK,
    amountPhp: ATTACK,
    checkout: makeCheckout({
      payUrl: `https://a.example/${ATTACK}`,
      qrDataUrl: `data:image/png;base64,${ATTACK}`,
      expiresAt: ATTACK,
    }),
    payment: { reference: ATTACK, proof: { kind: "release", txHash: ATTACK, url: ATTACK } },
    eventId: ATTACK,
  };
  const orderPages = ["NEW", "OPEN", "PROCESSING", "PAID", "REFUNDED", "FAILED", "EXPIRED"].map(
    (status) =>
      orderPage({
        order: makeOrder({ ...hostile, status }),
        item,
        problem: ATTACK,
        testMode: false,
      }),
  );
  for (const page of [
    storePage({ items: [item], testMode: false }),
    messagePage({ title: ATTACK, message: ATTACK, testMode: false }),
    ...orderPages,
  ]) {
    assert.ok(page.includes(ESCAPED));
    assert.ok(!page.includes("<script>"));
    assert.ok(!page.includes(ATTACK));
  }
});

test("only safe addresses become links", () => {
  const payLink = (payUrl) =>
    render({ checkout: makeCheckout({ payUrl }) }).includes(">Pay with HeyPay</a");
  const proofLink = (url) =>
    render({
      status: "PAID",
      payment: { reference: null, proof: { ...PROOF, url } },
    }).includes(">See the payment on Stellar</a");

  for (const hasLink of [payLink, proofLink]) {
    assert.ok(hasLink("https://app.example.com/pay/1"));
    assert.ok(hasLink("http://localhost:3000/pay/1"));
    for (const url of [
      "javascript:alert(1)",
      " JaVaScRiPt:alert(1)",
      "data:text/html,<b>x</b>",
      "http://app.example.com/pay/1",
      "http://localhost.evil.example/pay/1",
      "//evil.example",
      "/pay/1",
      "",
    ]) {
      assert.ok(!hasLink(url), `${url} must not become a link`);
    }
  }
});

test("only a PNG data address becomes the QR code", () => {
  for (const qrDataUrl of [
    "https://evil.example/qr.png",
    "data:image/svg+xml;base64,PHN2Zz4=",
    "javascript:alert(1)",
  ]) {
    assert.doesNotMatch(render({ checkout: makeCheckout({ qrDataUrl }) }), /<figure>/);
  }
});

test("no page needs inline scripts or inline styles", () => {
  for (const page of [
    storePage({ items: ITEMS, testMode: false }),
    render(),
    render({ status: "PAID" }),
  ]) {
    assert.doesNotMatch(page, /\sstyle=|<style|\son\w+=|<script(?![^>]*\ssrc=)/);
  }
});

test("a store with a test key never says that payments are real money", () => {
  const pages = [
    storePage({ items: ITEMS, testMode: true }),
    messagePage({ title: "Page not found", message: "Check the address.", testMode: true }),
  ];
  for (const page of pages) {
    assert.match(page, /Orders here are tests/);
    assert.doesNotMatch(page, /Payments are real money/);
  }
});

test("an order whose time to pay is over never offers to pay", () => {
  const page = render({ checkout: makeCheckout({ expiresAt: "2020-01-01T00:00:00.000Z" }) });
  assert.match(page, /The time to pay has ended/);
  assert.match(page, /asking HeyPay if your payment arrived/);
  assert.doesNotMatch(page, /Pay with HeyPay|data:image|\/restart/);
});
