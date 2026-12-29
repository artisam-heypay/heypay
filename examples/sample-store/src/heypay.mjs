import { createHmac, timingSafeEqual } from "node:crypto";
import { advance } from "./orders.mjs";

/** @import { Order, OrderStatus } from "./types.d.ts" */
/** @typedef {ReturnType<typeof import("./config.mjs").readConfig>} Config */
/** @typedef {ReturnType<typeof import("./orders.mjs").openOrders>} Orders */

function matches(order, data) {
  return data.orderRef === order.id && data.amountPhp === order.amountPhp;
}

/** @param {OrderStatus} status @returns {Order["payment"]} */
function paymentDetails(status, escrow, reference = null) {
  if (!["PAID", "REFUNDED", "FAILED"].includes(status)) return null;
  const kind = status === "PAID" ? "release" : "refund";
  const tx = status === "FAILED" ? null : escrow?.[kind];
  /** @type {NonNullable<Order["payment"]>["proof"]} */
  const proof =
    tx?.txHash && URL.parse(tx.url)?.protocol === "https:"
      ? { kind, txHash: tx.txHash, url: tx.url }
      : null;
  return { reference, proof };
}

/** @param {Config} config @param {Orders} orders */
export function merchant(config, orders) {
  async function request(path, order) {
    const headers = { Authorization: "Bearer " + config.apiKey };
    if (order) {
      headers["Content-Type"] = "application/json";
      headers["Idempotency-Key"] = order.id;
    }
    const response = await fetch(config.apiUrl + "/v1/" + path, {
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
      method: order ? "POST" : "GET",
      headers,
      body: order ? JSON.stringify({ orderRef: order.id, amountPhp: order.amountPhp }) : undefined,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("HeyPay could not complete the request.");
    }
    return response.json();
  }

  /** @param {Order} order */
  async function checkout(order) {
    const previous = order.checkout;
    const data = previous
      ? await request("checkouts/" + encodeURIComponent(previous.id))
      : await request("checkouts", order);
    if (
      !matches(order, data) ||
      data.mode !== config.mode ||
      typeof data.id !== "string" ||
      !data.id ||
      (previous && data.id !== previous.id) ||
      !["https:", "http:"].includes(URL.parse(data.payUrl)?.protocol) ||
      !data.qrDataUrl?.startsWith("data:image/png;base64,") ||
      !Date.parse(data.expiresAt)
    ) {
      throw new Error("The checkout does not match this order.");
    }

    let reference = null;
    if (
      (!order.payment?.reference || order.status !== data.status) &&
      data.paymentId &&
      ["PAID", "REFUNDED"].includes(data.status)
    ) {
      try {
        const payment = await request("payments/" + encodeURIComponent(data.paymentId));
        if (
          matches(order, payment) &&
          payment.id === data.paymentId &&
          payment.checkoutId === data.id &&
          payment.status === data.status
        ) {
          reference = payment.reference;
        }
      } catch {
        // The checkout alone confirms settlement, even when the reference is unavailable.
      }
    }

    // A webhook may have arrived while the request was in flight.
    const current = orders.get(order.id);
    const updated = advance(current, {
      status: data.status,
      payment: paymentDetails(data.status, data.escrow, reference),
      eventId: null,
    });
    if (updated === current) return;
    const { id, payUrl, qrDataUrl, expiresAt } = data;
    orders.put({ ...updated, checkout: { id, payUrl, qrDataUrl, expiresAt } });
  }

  function applyEvent(event) {
    if (event.type === "webhook.test") return "accepted webhook.test";
    if (!["payment.paid", "payment.refunded", "payment.failed"].includes(event.type)) {
      return "ignored unknown event type";
    }
    if (!config.mode || event.mode !== config.mode) return "ignored wrong mode";
    const { payment, checkoutStatus } = event.data ?? {};
    if (!payment?.checkoutId) return "ignored payment without a checkout";
    const order = typeof payment.orderRef === "string" && orders.get(payment.orderRef);
    if (!order?.checkout || order.checkout.id !== payment.checkoutId || !matches(order, payment)) {
      return "ignored unknown checkout or mismatched order or amount";
    }
    if (
      typeof payment.status !== "string" ||
      event.type !== "payment." + payment.status.toLowerCase() ||
      (["PAID", "REFUNDED"].includes(checkoutStatus) && checkoutStatus !== payment.status)
    ) {
      return "ignored inconsistent payment status";
    }
    const updated = advance(order, {
      status: checkoutStatus,
      payment: paymentDetails(checkoutStatus, payment.escrow, payment.reference),
      eventId: event.id,
    });
    if (updated === order) return "ignored stale event for " + order.id;
    orders.put(updated);
    return "accepted " + event.type + " for " + order.id + " " + updated.status;
  }

  function webhook(headers, body) {
    const match = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(headers["x-heypay-signature"]);
    if (!match) return [400, "refused invalid signature"];
    const [, time, signature] = match;
    if (Math.abs(Math.floor(Date.now() / 1000) - Number(time)) > 300) {
      return [400, "refused timestamp outside five minutes"];
    }
    const mac = createHmac("sha256", config.secret)
      .update(time + ".")
      .update(body)
      .digest();
    if (!timingSafeEqual(mac, Buffer.from(signature, "hex"))) {
      return [400, "refused invalid signature"];
    }
    let event;
    try {
      event = JSON.parse(body.toString("utf8"));
    } catch {
      return [400, "refused invalid JSON"];
    }
    const headerId = headers["x-heypay-event-id"];
    if (
      typeof event?.id !== "string" ||
      !event.id ||
      (headerId !== undefined && headerId !== event.id)
    ) {
      return [400, "refused missing or mismatched event ID"];
    }
    return [200, orders.once(event.id, () => applyEvent(event))];
  }

  return { checkout, webhook };
}
