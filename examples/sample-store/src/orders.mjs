import { randomInt } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** @import { Item, Order, OrderStatus } from "./types.d.ts" */

// Each saved order holds a QR picture, so orders that nobody paid must not pile up. An
// order with a checkout goes only after HeyPay said that it ended without a payment.
const KEEP_UNPAID_MS = 2 * 24 * 60 * 60_000;

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const anyStatus = ["OPEN", "PROCESSING", "EXPIRED", "FAILED", "REFUNDED", "PAID"];
/** @type {Record<OrderStatus, string[]>} */
const allowed = {
  NEW: anyStatus,
  OPEN: anyStatus,
  PROCESSING: anyStatus,
  EXPIRED: ["PROCESSING", "EXPIRED", "FAILED", "REFUNDED", "PAID"],
  FAILED: ["FAILED", "REFUNDED", "PAID"],
  REFUNDED: ["REFUNDED", "PAID"],
  PAID: ["PAID"],
};

/**
 * @param {Order} order
 * @param {Pick<Order, "status" | "payment" | "eventId">} update
 * @returns {Order}
 */
export function advance(order, update) {
  if (!allowed[order.status].includes(update.status)) return order;
  if (order.status !== update.status) return { ...order, ...update };
  const reference = order.payment?.reference ?? update.payment?.reference ?? null;
  const proof = order.payment?.proof ?? update.payment?.proof ?? null;
  const learned = (reference && !order.payment?.reference) || (proof && !order.payment?.proof);
  return learned ? { ...order, payment: { reference, proof } } : order;
}

export function openOrders(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, "orders.sqlite"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY);
    CREATE INDEX IF NOT EXISTS ended_orders ON orders (coalesce(body ->> '$.checkout.expiresAt', body ->> 'createdAt'))
      WHERE body ->> 'status' IN ('NEW', 'EXPIRED');
    CREATE INDEX IF NOT EXISTS open_orders ON orders (body ->> '$.checkout.expiresAt')
      WHERE body ->> 'status' = 'OPEN';
  `);
  const insert = db.prepare("INSERT INTO orders VALUES (?, ?)");
  const select = db.prepare("SELECT body FROM orders WHERE id = ?");
  const save = db.prepare("UPDATE orders SET body = ? WHERE id = ?");
  const removeUnpaid = db.prepare(`
    DELETE FROM orders
    WHERE body ->> 'status' IN ('NEW', 'EXPIRED')
      AND coalesce(body ->> '$.checkout.expiresAt', body ->> 'createdAt') < ?
  `);
  const selectLate = db.prepare(`
    SELECT body FROM orders
    WHERE body ->> 'status' = 'OPEN' AND body ->> '$.checkout.expiresAt' < ?
    ORDER BY random() LIMIT 1
  `);
  const record = db.prepare("INSERT OR IGNORE INTO events VALUES (?)");

  /** @param {Item} item @returns {Order} */
  function create(item) {
    const suffix = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join("");
    /** @type {Order} */
    const order = {
      id: "TS-" + suffix,
      itemId: item.id,
      amountPhp: item.pricePhp,
      status: "NEW",
      createdAt: new Date().toISOString(),
      checkout: null,
      payment: null,
      eventId: null,
    };
    removeUnpaid.run(new Date(Date.now() - KEEP_UNPAID_MS).toISOString());
    insert.run(order.id, JSON.stringify(order));
    return order;
  }

  /** @param {string} id @returns {Order | null} */
  function get(id) {
    const row = select.get(id);
    return row ? JSON.parse(String(row.body)) : null;
  }

  /** An order whose time to pay is over, and that nobody looked at since. @returns {Order | null} */
  function getLate() {
    const row = selectLate.get(new Date().toISOString());
    return row ? JSON.parse(String(row.body)) : null;
  }

  /** @param {Order} order */
  function put(order) {
    save.run(JSON.stringify(order), order.id);
  }

  /** @param {string} id @param {() => string} apply */
  function once(id, apply) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = record.run(id).changes ? apply() : "repeated event";
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  /** @param {Order} order @param {Item} item */
  function replace(order, item) {
    const existing = order.replacementId && get(order.replacementId);
    if (existing) return existing;
    const next = create(item);
    put({ ...order, replacementId: next.id });
    return next;
  }

  return { create, replace, get, getLate, put, once, close: () => db.close() };
}
