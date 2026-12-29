import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createStore } from "../server.mjs";
import { readConfig } from "../src/config.mjs";

const secret = "whsec_sample";
const key = "hp_live_sample";
const items = [{ id: "boat", name: "Boat", pricePhp: "20.00", image: "/boat.svg", blurb: "" }];
const views = { storePage: JSON.stringify, orderPage: JSON.stringify, messagePage: JSON.stringify };
const transaction = { txHash: "abc", url: "https://example.com/tx/abc" };

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

async function close(server) {
  const done = once(server, "close");
  server.close();
  await done;
}

async function eventually(check) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await delay(10);
  }
  assert.fail("The background read did not finish.");
}

async function shop(t, env = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "shop-"));
  const logs = [];
  const calls = [];
  const checkouts = new Map();
  const fake = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = body && JSON.parse(body);
    calls.push({ path: req.url, headers: req.headers, input });
    res.setHeader("Content-Type", "application/json");
    if (fake.down) {
      res.writeHead(503);
      return res.end("sensitive error " + key);
    }
    if (req.method === "POST") {
      const id = "chk_" + input.orderRef;
      const checkout = {
        ...input,
        id,
        mode: "LIVE",
        status: "OPEN",
        payUrl: "https://example.com/pay",
        qrDataUrl: "data:image/png;base64,AAAA",
        expiresAt: "2030-01-01T00:00:00Z",
        escrow: null,
        paymentId: null,
        ...fake.override,
      };
      checkouts.set(id, checkout);
      await delay(5);
      res.writeHead(201);
      return res.end(JSON.stringify(checkout));
    }
    if (fake.hold) await fake.hold;
    res.end(
      JSON.stringify(
        req.url.startsWith("/v1/payments/")
          ? fake.payment
          : checkouts.get(req.url.split("/").pop()),
      ),
    );
  });
  const settings = {
    HEYPAY_API_KEY: key,
    HEYPAY_WEBHOOK_SECRET: secret,
    HEYPAY_API_URL: await listen(fake),
    DATA_DIR: dataDir,
    ...env,
  };
  const start = (changes) =>
    createStore({
      config: readConfig({ ...settings, ...changes }),
      items,
      views,
      log: (line) => logs.push(line),
    });
  let server = start();
  let base = await listen(server);
  t.after(async () => {
    await close(server);
    await close(fake);
    rmSync(dataDir, { recursive: true, force: true });
  });
  const get = (path, options) => fetch(base + path, { redirect: "manual", ...options });
  const buy = (headers = {}) =>
    get("/orders", {
      method: "POST",
      headers,
      body: new URLSearchParams({ item: "boat", amountPhp: "0.01" }),
    });
  async function order() {
    const res = await buy();
    assert.equal(res.status, 303);
    const path = res.headers.get("location");
    assert.match(path, /^\/orders\/TS-[0-9A-HJKMNP-TV-Z]{8}$/);
    return path;
  }
  const page = async (path) => (await get(path)).json();
  function webhook(event, options = {}) {
    const body = typeof event === "string" ? event : JSON.stringify(event, null, 2);
    const time = Math.floor(Date.now() / 1000) + (options.offset ?? 0);
    const mac = createHmac("sha256", options.secret ?? secret)
      .update(time + "." + body)
      .digest("hex");
    const headers = { "X-HeyPay-Signature": "t=" + time + ",v1=" + mac };
    if (options.header !== null && event.id)
      headers["X-HeyPay-Event-Id"] = options.header ?? event.id;
    return get("/webhooks/heypay", { method: "POST", headers, body: options.body ?? body });
  }

  async function restart(changes) {
    await close(server);
    server = start(changes);
    base = await listen(server);
  }
  return { get, page, buy, order, webhook, restart, fake, checkouts, calls, logs, dataDir, base };
}

function paid(path) {
  const orderRef = path.split("/").pop();
  return {
    id: "evt_" + randomBytes(12).toString("hex"),
    type: "payment.paid",
    mode: "LIVE",
    data: {
      checkoutStatus: "PAID",
      payment: {
        id: "pay_1",
        status: "PAID",
        reference: "TXN-ABC",
        checkoutId: "chk_" + orderRef,
        orderRef,
        amountPhp: "20.00",
        escrow: { release: transaction },
      },
    },
  };
}

test("a signed payment settles the server price once and survives restart", async (t) => {
  const s = await shop(t);
  const path = await s.order();
  const event = paid(path);
  const { headers, input } = s.calls[0];
  assert.equal(s.calls[0].path, "/v1/checkouts");
  assert.equal(headers.authorization, "Bearer " + key);
  assert.equal(headers["idempotency-key"], input.orderRef);
  assert.deepEqual(input, { orderRef: path.slice(8), amountPhp: "20.00" });
  assert.equal((await s.webhook(event, { header: null })).status, 200);
  await s.restart();
  assert.equal((await s.webhook(event)).status, 200);
  assert.match(s.logs.at(-1), /repeated/);
  assert.equal((await s.webhook(event, { header: "evt_other" })).status, 400);
  const old = paid(path);
  old.type = "payment.failed";
  old.data.payment.status = "FAILED";
  old.data.checkoutStatus = "OPEN";
  assert.equal((await s.webhook(old)).status, 200);
  const { order } = await s.page(path);
  assert.equal(order.eventId, event.id);
  assert.deepEqual(order.payment, {
    reference: "TXN-ABC",
    proof: { kind: "release", ...transaction },
  });
  assert.deepEqual(await s.page(path + "/status"), { status: "PAID", hasProof: true });
  assert.equal(s.calls.length, 1);
});

test("the signature covers the exact bytes and time, and the body owns the ID", async (t) => {
  const s = await shop(t);
  const path = await s.order();
  const event = paid(path);
  for (const options of [
    { secret: "other" },
    { body: JSON.stringify(event) },
    { offset: -301 },
    { offset: 302 },
    { header: "other" },
  ]) {
    assert.equal((await s.webhook(event, options)).status, 400);
  }
  assert.equal((await s.webhook("{")).status, 400);
  assert.equal((await s.webhook("x".repeat(65537))).status, 413);
  assert.equal((await s.webhook("x".repeat(65536))).status, 400);
  assert.equal((await s.page(path)).order.status, "OPEN");
  assert.equal((await s.webhook(event)).status, 200);
  assert.equal((await s.page(path)).order.status, "PAID");
});

test("unrelated, inconsistent and test events get one safe acknowledgement each", async (t) => {
  const s = await shop(t);
  const path = await s.order();
  for (const change of [
    { amountPhp: "0.01" },
    { checkoutId: "other" },
    { checkoutId: null },
    { orderRef: "other" },
  ]) {
    const event = paid(path);
    Object.assign(event.data.payment, change);
    assert.equal((await s.webhook(event)).status, 200);
  }
  for (const change of [
    { mode: "TEST" },
    { type: "bad\n" + secret },
    { type: "webhook.test", mode: "TEST" },
  ]) {
    assert.equal((await s.webhook({ ...paid(path), ...change })).status, 200);
  }
  assert.equal(s.logs.length, 7);
  assert.match(s.logs.at(-1), /accepted webhook.test/);
  assert.doesNotMatch(s.logs.join(""), /\n|whsec_|hp_live_/);
  assert.equal((await s.page(path)).order.status, "OPEN");
});

test("a failed database update rolls back the event ID for redelivery", async (t) => {
  const s = await shop(t);
  const path = await s.order();
  const event = paid(path);
  const db = new DatabaseSync(join(s.dataDir, "orders.sqlite"));
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON orders BEGIN SELECT RAISE(ABORT, 'full'); END");
  assert.equal((await s.webhook(event)).status, 500);
  db.exec("DROP TRIGGER fail");
  db.close();
  assert.equal((await s.webhook(event)).status, 200);
  assert.equal((await s.page(path)).order.status, "PAID");
});

test("two concurrent retries share one checkout and keep the original key", async (t) => {
  const s = await shop(t);
  s.fake.down = true;
  const path = await s.order();
  const failed = await s.page(path);
  assert.equal(failed.order.status, "NEW");
  assert.match(failed.problem, /try again/i);
  assert.doesNotMatch(JSON.stringify(failed), /sensitive|hp_live_/);
  s.fake.down = false;
  const retry = () => s.get(path + "/checkout", { method: "POST" });
  const responses = await Promise.all([retry(), retry()]);
  assert.deepEqual(
    responses.map((r) => r.status),
    [303, 303],
  );
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[0].headers["idempotency-key"], s.calls[1].headers["idempotency-key"]);
  assert.equal((await s.page(path)).order.status, "OPEN");
});

for (const status of ["EXPIRED", "FAILED"]) {
  test(`two restarts after ${status} create one fresh checkout for the same item`, async (t) => {
    const s = await shop(t);
    s.fake.override = { status };
    const path = await s.order();
    s.fake.override = {};
    const restart = () => s.get(path + "/restart", { method: "POST", body: "item=other" });
    const [a, b] = await Promise.all([restart(), restart()]);
    const next = a.headers.get("location");
    assert.equal(a.status, 303);
    assert.notEqual(next, path);
    assert.equal(b.headers.get("location"), next);
    const { order } = await s.page(next);
    assert.equal(order.status, "OPEN");
    assert.equal(order.itemId, "boat");
    assert.equal(order.amountPhp, "20.00");
    assert.equal(s.checkouts.size, 2);
    await s.restart();
    assert.equal((await restart()).headers.get("location"), next);
  });
}

test("a stale restart button cannot replace an order that was paid late", async (t) => {
  const s = await shop(t);
  s.fake.override = { status: "EXPIRED" };
  const path = await s.order();
  s.checkouts.values().next().value.status = "PAID";
  const restart = () => s.get(path + "/restart", { method: "POST" });
  s.fake.down = true;
  assert.equal((await restart()).status, 503);
  s.fake.down = false;
  assert.equal((await restart()).headers.get("location"), path);
  assert.equal((await s.page(path)).order.status, "PAID");
  assert.equal(s.checkouts.size, 1);
});

test("checkout replies must agree on order, amount and mode", async (t) => {
  const s = await shop(t);
  for (const change of [{ orderRef: "other" }, { amountPhp: "0.01" }, { mode: "TEST" }]) {
    s.fake.override = change;
    assert.equal((await s.page(await s.order())).order.status, "NEW");
  }
});

test("expiry is read in the background only once per order within 30 seconds", async (t) => {
  const s = await shop(t);
  const path = await s.order();
  const [checkout] = s.checkouts.values();
  checkout.status = "EXPIRED";
  const { promise, resolve } = Promise.withResolvers();
  s.fake.hold = promise;
  try {
    const response = await s.get(path + "/status", { signal: AbortSignal.timeout(1000) });
    assert.deepEqual(await response.json(), { status: "OPEN", hasProof: false });
    assert.equal(response.headers.get("cache-control"), "no-store");
  } finally {
    resolve();
  }
  await eventually(async () => (await s.page(path)).order.status === "EXPIRED");
  assert.equal(s.calls.length, 2);
});

test("a missed webhook recovers the escrow proof and payment reference", async (t) => {
  const s = await shop(t);
  const path = await s.order();
  const event = paid(path);
  const [checkout] = s.checkouts.values();
  s.fake.payment = event.data.payment;
  Object.assign(checkout, { status: "PAID", paymentId: "pay_1", escrow: s.fake.payment.escrow });
  await eventually(async () => (await s.page(path)).order.status === "PAID");
  const { order } = await s.page(path);
  assert.equal(order.payment.reference, "TXN-ABC");
  assert.equal(order.payment.proof.txHash, "abc");
  assert.equal(order.eventId, null);
  assert.equal(s.calls.at(-1).path, "/v1/payments/pay_1");
});

test("missing settings keep the shop open but refuse unsigned work", async (t) => {
  const s = await shop(t, { HEYPAY_API_KEY: "", HEYPAY_WEBHOOK_SECRET: "" });
  assert.equal((await s.get("/health")).status, 200);
  const path = await s.order();
  assert.match((await s.page(path)).problem, /not connected/);
  assert.equal((await s.webhook(paid(path))).status, 503);
  assert.equal(s.calls.length, 0);
  assert.match(s.logs.join(" "), /HEYPAY_WEBHOOK_SECRET/);
  for (const bad of [
    { PORT: "0" },
    { HEYPAY_API_URL: "http://example.com" },
    { HEYPAY_API_KEY: "wrong" },
    { HEYPAY_WEBHOOK_SECRET: "wrong" },
    { DATA_DIR: " " },
  ]) {
    assert.throws(() => readConfig(bad), new RegExp(Object.keys(bad)[0]));
  }
});

test("all routes set security headers and block traversal and cross-site forms", async (t) => {
  const s = await shop(t);
  const path = await s.order();
  for (const [url, status] of [
    ["/", 200],
    ["/health", 200],
    ["/favicon.svg", 200],
    [path, 200],
    ["/missing", 404],
    ["/orders", 405],
  ]) {
    const res = await s.get(url);
    assert.equal(res.status, status);
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.match(res.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  }
  for (const path of [
    "/../server.mjs",
    "/%2e%2e/server.mjs",
    "/..%2fserver.mjs",
    "//../server.mjs",
  ]) {
    const req = request(s.base, { path });
    req.end();
    const [res] = await once(req, "response");
    res.resume();
    assert.equal(res.statusCode, 404);
  }
  assert.equal((await s.buy({ "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal(
    (
      await s.get(path + "/checkout", {
        method: "POST",
        headers: { "Sec-Fetch-Site": "cross-site" },
      })
    ).status,
    403,
  );
  assert.equal((await s.get("/orders", { method: "POST", body: "x".repeat(4097) })).status, 413);
});

test("outside Railway, changing X-Real-IP cannot bypass five orders per minute", async (t) => {
  const s = await shop(t, { HEYPAY_API_KEY: "" });
  for (let i = 0; i < 6; i++) {
    assert.equal((await s.buy({ "X-Real-IP": "192.0.2." + i })).status, i < 5 ? 303 : 429);
  }
});

test("Railway limits all visitors to 40 orders per minute", async (t) => {
  const s = await shop(t, { RAILWAY_ENVIRONMENT: "test" });
  for (let i = 0; i < 41; i++) {
    assert.equal((await s.buy({ "X-Real-IP": "192.0.2." + i })).status, i < 40 ? 303 : 429);
  }
});

test("all the IPv6 addresses of one network count as one visitor", async (t) => {
  const s = await shop(t, { RAILWAY_ENVIRONMENT: "test" });
  const statuses = [];
  for (const end of [":1", ":2", "a:b:c:d", ":ffff", "0:0:0:9", ":3"]) {
    statuses.push((await s.buy({ "X-Real-IP": "2001:db8:0:7:" + end })).status);
  }
  assert.deepEqual(statuses, [303, 303, 303, 303, 303, 429]);
  assert.equal((await s.buy({ "X-Real-IP": "2001:db8::7" })).status, 303);
  assert.equal((await s.buy({ "X-Real-IP": "2001:db8:0:8::1" })).status, 303);
});

test("one visitor with many old orders cannot stop the checks of a paid order", async (t) => {
  const s = await shop(t, { RAILWAY_ENVIRONMENT: "test" });
  const paths = [];
  for (let i = 0; i < 31; i++) {
    const res = await s.buy({ "X-Real-IP": "192.0.2." + i });
    paths.push(res.headers.get("location"));
  }
  const bought = paths.pop();
  const stranger = { headers: { "X-Real-IP": "198.51.100.1" } };
  for (const path of paths) await s.get(path + "/status", stranger);
  assert.equal(s.calls.filter((call) => call.path.startsWith("/v1/checkouts/")).length, 10);

  Object.assign(s.checkouts.get("chk_" + bought.slice(8)), { status: "PAID" });
  await eventually(async () => (await s.page(bought)).order.status === "PAID");
});

/** Three days pass for every order, and HeyPay now gives each one this status. */
function threeDaysPass(s, statuses) {
  const then = new Date(Date.now() - 3 * 24 * 60 * 60_000).toISOString();
  const db = new DatabaseSync(join(s.dataDir, "orders.sqlite"));
  db.prepare(
    "UPDATE orders SET body = json_set(body, '$.createdAt', ?, '$.checkout.expiresAt', ?)",
  ).run(then, then);
  db.close();
  for (const [path, status] of statuses) {
    Object.assign(s.checkouts.get("chk_" + path.slice(8)), { status, expiresAt: then });
  }
}

/** The status in the database, read without a page view, which would refresh it. */
function savedStatus(s, path) {
  const db = new DatabaseSync(join(s.dataDir, "orders.sqlite"), { readOnly: true });
  const row = db.prepare("SELECT body ->> 'status' AS status FROM orders WHERE id = ?");
  const { status } = row.get(path.slice(8));
  db.close();
  return status;
}

test("an old order goes only after HeyPay says that nobody paid it", async (t) => {
  const s = await shop(t);
  const unpaid = await s.order();
  threeDaysPass(s, [[unpaid, "EXPIRED"]]);
  s.fake.down = true;
  await s.order();
  assert.equal((await s.page(unpaid)).order.status, "OPEN");
  await s.restart();
  s.fake.down = false;
  await s.order();
  await eventually(() => savedStatus(s, unpaid) === "EXPIRED");
  await s.order();
  assert.equal((await s.get(unpaid)).status, 404);
});

test("a payment that the store missed is found when somebody else orders", async (t) => {
  const s = await shop(t);
  const missed = await s.order();
  threeDaysPass(s, [[missed, "PAID"]]);
  await s.order();
  await eventually(() => savedStatus(s, missed) === "PAID");
  await s.order();
  assert.equal((await s.page(missed)).order.status, "PAID");
});

test("an event that comes before its checkout is saved is asked for again", async (t) => {
  const s = await shop(t);
  s.fake.down = true;
  const path = await s.order();
  const event = paid(path);
  assert.equal((await s.webhook(event)).status, 503);
  s.fake.down = false;
  await s.get(path + "/checkout", { method: "POST" });
  assert.equal((await s.webhook(event)).status, 200);
  assert.equal((await s.page(path)).order.status, "PAID");
});

test("an old failure does not reopen an order that is being paid again", async (t) => {
  const s = await shop(t);
  const path = await s.order();
  const [checkout] = s.checkouts.values();
  checkout.status = "PROCESSING";
  await eventually(async () => (await s.page(path)).order.status === "PROCESSING");
  const failed = paid(path);
  failed.type = "payment.failed";
  failed.data.payment.status = "FAILED";
  failed.data.checkoutStatus = "OPEN";
  assert.equal((await s.webhook(failed)).status, 200);
  assert.equal((await s.page(path)).order.status, "PROCESSING");
});

test("a payment that contradicts its checkout never makes the order Paid", async (t) => {
  const s = await shop(t);
  const path = await s.order();
  const [checkout] = s.checkouts.values();
  s.fake.payment = { ...paid(path).data.payment, status: "FAILED" };
  Object.assign(checkout, { status: "PAID", paymentId: "pay_1", escrow: { release: transaction } });
  await s.page(path);
  await eventually(() => /confirm checkout/.test(s.logs.at(-1)));
  assert.equal((await s.page(path)).order.status, "OPEN");
});

test("a reference that comes after the proof is added to the order", async (t) => {
  const s = await shop(t);
  const path = await s.order();
  const [checkout] = s.checkouts.values();
  Object.assign(checkout, { status: "PAID", escrow: { release: transaction } });
  await eventually(async () => (await s.page(path)).order.status === "PAID");
  assert.equal((await s.page(path)).order.payment.reference, null);
  await s.webhook(paid(path));
  assert.deepEqual((await s.page(path)).order.payment, {
    reference: "TXN-ABC",
    proof: { kind: "release", ...transaction },
  });
});

test("an order keeps the mode of its checkout when the store gets another key", async (t) => {
  const s = await shop(t);
  const path = await s.order();
  await s.restart({ HEYPAY_API_KEY: "hp_test_sample" });
  const page = await s.page(path);
  assert.equal(page.testMode, false);
  assert.equal(s.calls.length, 1);
  await s.webhook(paid(path));
  assert.equal((await s.page(path)).order.status, "PAID");
});

test("an order whose time is over is checked before the page shows", async (t) => {
  const s = await shop(t);
  s.fake.override = { expiresAt: new Date(Date.now() + 50).toISOString() };
  const path = await s.order();
  s.checkouts.values().next().value.status = "EXPIRED";
  await delay(60);
  assert.equal((await s.page(path)).order.status, "EXPIRED");
});

test("proof can arrive late, and failed and refunded orders only advance", async (t) => {
  const s = await shop(t);
  const path = await s.order();
  async function update(status, proof) {
    const event = paid(path);
    event.type = "payment." + status.toLowerCase();
    event.data.checkoutStatus = status;
    event.data.payment.status = status;
    event.data.payment.escrow = proof;
    assert.equal((await s.webhook(event)).status, 200);
    return (await s.page(path)).order;
  }
  assert.equal((await update("FAILED")).status, "FAILED");
  assert.equal((await update("REFUNDED", { refund: transaction })).payment.proof.kind, "refund");
  assert.equal((await update("FAILED")).status, "REFUNDED");
  const paidOrder = await update("PAID");
  assert.equal(paidOrder.payment.proof, null);
  const complete = await update("PAID", { release: transaction });
  assert.equal(complete.payment.proof.kind, "release");
  assert.equal(complete.eventId, paidOrder.eventId);
  assert.deepEqual(await update("REFUNDED"), complete);
});

test("a test key only accepts TEST checkouts and payments", async (t) => {
  const s = await shop(t, { HEYPAY_API_KEY: "hp_test_sample" });
  s.fake.override = { mode: "TEST" };
  const path = await s.order();
  await s.webhook(paid(path));
  const page = await s.page(path);
  assert.equal(page.testMode, true);
  assert.equal(page.order.status, "OPEN");
  await s.webhook({ ...paid(path), mode: "TEST" });
  assert.equal((await s.page(path)).order.status, "PAID");
});

test("a paid order without proof reads it later without losing its signed reference", async (t) => {
  const s = await shop(t);
  const path = await s.order();
  const event = paid(path);
  event.data.payment.escrow = null;
  await s.webhook(event);
  const [checkout] = s.checkouts.values();
  Object.assign(checkout, { status: "PAID", paymentId: "pay_1", escrow: { release: transaction } });
  assert.deepEqual(await s.page(path + "/status"), { status: "PAID", hasProof: false });
  await eventually(async () => (await s.page(path + "/status")).hasProof);
  const { order } = await s.page(path);
  assert.equal(order.payment.reference, "TXN-ABC");
  assert.equal(order.eventId, event.id);
  assert.equal(s.calls.length, 2);
});
