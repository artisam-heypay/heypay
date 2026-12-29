import { randomInt } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** @import { Item, Order, OrderStatus } from "./types.d.ts" */

const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const anyStatus = ["OPEN", "PROCESSING", "EXPIRED", "FAILED", "REFUNDED", "PAID"];
/** @type {Record<OrderStatus, string[]>} */
const allowed = {
  NEW: anyStatus,
  OPEN: anyStatus,
  PROCESSING: anyStatus,
  EXPIRED: anyStatus,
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
  if (!update.payment?.proof || order.payment?.proof) return order;
  return {
    ...order,
    payment: {
      reference: order.payment?.reference ?? update.payment.reference,
      proof: update.payment.proof,
    },
  };
}

export function openOrders(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, "orders.sqlite"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY);
  `);
  const insert = db.prepare("INSERT INTO orders VALUES (?, ?)");
  const select = db.prepare("SELECT body FROM orders WHERE id = ?");
  const save = db.prepare("UPDATE orders SET body = ? WHERE id = ?");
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
    insert.run(order.id, JSON.stringify(order));
    return order;
  }

  /** @param {string} id @returns {Order | null} */
  function get(id) {
    const row = select.get(id);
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

  return { create, get, put, once, close: () => db.close() };
}
