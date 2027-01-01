import { readFile, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { isIP, isIPv6 } from "node:net";
import { extname, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { readConfig } from "./src/config.mjs";
import { merchant } from "./src/heypay.mjs";
import { openOrders } from "./src/orders.mjs";

/** @import { Item, Order, Views } from "./src/types.d.ts" */

const publicDir = new URL("./public/", import.meta.url);
const mime = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

async function asset(path) {
  const type = mime[extname(path)];
  if (
    !type ||
    !/^\/[a-zA-Z0-9_/-][a-zA-Z0-9_./-]*$/.test(path) ||
    path.includes("..") ||
    path.includes("//")
  )
    return;
  try {
    const file = await realpath(new URL("." + path, publicDir));
    if (!file.startsWith((await realpath(publicDir)) + sep)) return;
    return { type, body: await readFile(file) };
  } catch {
    return;
  }
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Allows `total` calls a minute, and for each key of a call at most `max` within `ms`.
 * @param {number} total @param {{ max: number, ms: number }[]} limits One for each key.
 */
function rateLimit(total, ...limits) {
  const calls = [];
  return (...keys) => {
    const now = Date.now();
    while (calls.length && calls[0].time <= now - 60_000) calls.shift();
    const isOver = limits.some(({ max, ms }, i) => {
      const recent = calls.filter((call) => call.keys[i] === keys[i] && call.time > now - ms);
      return recent.length >= max;
    });
    if (isOver || calls.length >= total) return false;
    calls.push({ keys, time: now });
    return true;
  };
}

/** One visitor can have a whole /64 of IPv6 addresses, so those count as one. */
function visitorFrom(address = "") {
  if (!isIPv6(address) || address.includes(".")) return address.slice(address.lastIndexOf(":") + 1);
  const [start, end] = address.split("::").map((part) => (part ? part.split(":") : []));
  const zeros = end ? Array(8 - start.length - end.length).fill("0") : [];
  const groups = [...start, ...zeros, ...(end ?? [])].slice(0, 4);
  return groups.map((group) => parseInt(group, 16).toString(16)).join(":");
}

/** HeyPay's answer about an order that ended this long after its time to pay is final. */
const SETTLES_WITHIN_MS = 60 * 60_000;

/**
 * @param {{ config: ReturnType<typeof readConfig>, views: Views, items: Item[], log?: (line: string) => void }} options
 */
export function createStore({ config, views, items, log = console.log }) {
  const orders = openOrders(config.dataDir);
  const api = merchant(config, orders);
  // HeyPay allows one key 120 requests a minute, and one refresh can take two.
  const canOrder = rateLimit(40, { max: 5, ms: 60_000 });
  const canRefresh = rateLimit(40, { max: 1, ms: 30_000 }, { max: 10, ms: 60_000 });
  const testMode = config.mode === "TEST";
  const pending = new Map();

  if (!config.apiKey) log("Set HEYPAY_API_KEY in .env and restart to take orders.");
  if (!config.secret) log("Webhooks are off. Set HEYPAY_WEBHOOK_SECRET in .env and restart.");

  /** @param {Order} order */
  function sync(order) {
    if (!config.apiKey) return;
    if (!pending.has(order.id)) {
      const task = api
        .checkout(order)
        .then(() => true)
        .catch(() => {
          log("Could not reach HeyPay or confirm checkout for " + order.id);
          return false;
        })
        .finally(() => pending.delete(order.id));
      pending.set(order.id, task);
    }
    return pending.get(order.id);
  }

  function canRestart(order) {
    return ["FAILED", "EXPIRED"].includes(order.status);
  }

  function visitor(req) {
    const realIP = req.headers["x-real-ip"];
    return visitorFrom(config.railway && isIP(realIP) ? realIP : req.socket.remoteAddress);
  }

  /** Whether HeyPay may know more about an order than the store does. @param {Order} order */
  function mayChange({ status, checkout, payment }) {
    if (!checkout || checkout.mode !== config.mode) return false;
    if (["PAID", "REFUNDED"].includes(status)) return !payment?.proof || !payment.reference;
    if (!["EXPIRED", "FAILED"].includes(status)) return true;
    return Date.now() < Date.parse(checkout.expiresAt) + SETTLES_WITHIN_MS;
  }

  async function route(req, res) {
    const path = req.url.split("?")[0];
    const send = (status, body, type = "text/html; charset=utf-8") => {
      res.writeHead(status, { "Content-Type": type });
      res.end(body);
    };
    const message = (status, title, message) =>
      send(status, views.messagePage({ title, message, testMode }));
    const missing = () => message(404, "Page not found", "Check the address and try again.");
    const wrongMethod = (method) => {
      res.setHeader("Allow", method);
      message(405, "Method not allowed", "This page does not accept that request.");
    };

    if (path === "/webhooks/heypay") {
      if (req.method !== "POST") return wrongMethod("POST");
      const reply = (status, reason) => {
        log("HeyPay webhook " + reason);
        send(status, "", "text/plain");
      };
      if (!config.secret) return reply(503, "refused missing signing secret");
      const body = await readBody(req, 64 * 1024);
      if (!body) return reply(413, "refused body over 64 KB");
      try {
        const [status, reason] = api.webhook(req.headers, body);
        return reply(status, reason);
      } catch {
        return reply(500, "refused database write failed");
      }
    }

    if (path === "/health" || path === "/") {
      if (req.method !== "GET") return wrongMethod("GET");
      return path === "/health"
        ? send(200, "ok", "text/plain")
        : send(200, views.storePage({ items, testMode }));
    }

    const match = /^\/orders\/(TS-[0-9A-HJKMNP-TV-Z]{8})(?:\/(status|checkout|restart))?$/.exec(
      path,
    );
    if (path !== "/orders" && !match) {
      const file = await asset(path);
      if (!file) return missing();
      return req.method === "GET" ? send(200, file.body, file.type) : wrongMethod("GET");
    }

    res.setHeader("Cache-Control", "no-store");
    const method = !match || ["checkout", "restart"].includes(match[2]) ? "POST" : "GET";
    if (req.method !== method) return wrongMethod(method);
    if (method === "POST") {
      if (req.headers["sec-fetch-site"] === "cross-site") {
        return message(403, "Request refused", "Start your order from this shop.");
      }
      const body = await readBody(req, 4096);
      if (!body) return message(413, "Request too large", "Choose one item and try again.");
      const id = new URLSearchParams(body.toString()).get("item");
      const item = items.find((item) => item.id === id);
      if (!match && !item) return message(400, "Unknown item", "Choose an item from the shop.");
      if (!canOrder(visitor(req)))
        return message(429, "Too many orders", "Wait a minute and try again.");
      // Each new order settles an old one, so that a lost payment is found and the rest can go.
      const late = orders.getLate();
      if (late && mayChange(late) && canRefresh(late.id, visitor(req))) void sync(late);
      let order = match ? orders.get(match[1]) : orders.create(item);
      if (!order) return missing();
      if (match?.[2] === "restart" && canRestart(order)) {
        if (!config.apiKey || order.checkout?.mode !== config.mode) {
          return message(
            503,
            "Cannot restart this order",
            "The store can’t check this payment right now.",
          );
        }
        // A last-second payment may have settled since this tab showed the retry button.
        if (!order.replacementId && !(await sync(order))) {
          return message(503, "Could not check your payment", "Go back and try again.");
        }
        order = orders.get(order.id);
        if (!order) return missing();
        if (canRestart(order)) {
          const sticker = items.find((item) => item.id === order.itemId);
          if (!sticker) return missing();
          order = orders.replace(order, sticker);
        }
      }
      if (order.status === "NEW") await sync(order);
      res.writeHead(303, { Location: "/orders/" + order.id });
      return res.end();
    }

    let order = orders.get(match[1]);
    if (!order) return missing();
    if (mayChange(order) && canRefresh(order.id, visitor(req))) {
      const refresh = sync(order);
      // Never offer to pay an order whose time is over without asking HeyPay first.
      if (order.status === "OPEN" && Date.parse(order.checkout.expiresAt) <= Date.now()) {
        await refresh;
        order = orders.get(order.id);
      }
    }
    if (match[2] === "status") {
      return send(
        200,
        JSON.stringify({ status: order.status, hasProof: Boolean(order.payment?.proof) }),
        "application/json",
      );
    }
    const item = items.find((item) => item.id === order.itemId);
    if (!item) return missing();
    const problem = !config.apiKey
      ? "This store is not connected to HeyPay yet."
      : order.status === "NEW"
        ? "We could not start your payment. Please try again."
        : null;
    const mode = order.checkout?.mode ?? config.mode;
    return send(200, views.orderPage({ order, item, problem, testMode: mode === "TEST" }));
  }

  const server = createServer(
    {
      headersTimeout: 10_000,
      requestTimeout: 20_000,
      keepAliveTimeout: 5000,
      connectionsCheckingInterval: 1000,
    },
    (req, res) => {
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      );
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      route(req, res).catch(() => {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end("The shop could not complete that request.");
      });
    },
  );
  server.once("close", async () => {
    await Promise.all(pending.values());
    orders.close();
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = readConfig();
    const { ITEMS: items } = await import("./src/items.mjs");
    const views = await import("./src/views.mjs");
    const server = createStore({ config, views, items });
    server.listen(config.port, () => console.log("Shop open at http://localhost:" + config.port));
    process.once("SIGTERM", () => server.close());
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
