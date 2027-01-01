/** What an order can be. NEW has no HeyPay checkout yet; the others are HeyPay's own checkout statuses. */
export type OrderStatus =
  "NEW" | "OPEN" | "PROCESSING" | "PAID" | "REFUNDED" | "FAILED" | "EXPIRED";

export type Item = {
  id: string;
  name: string;
  blurb: string;
  /** Pesos with 2 decimals, such as "20.00". */
  pricePhp: string;
  /** Path of the picture under /public, such as "/stickers/jeepney.svg". */
  image: string;
};

export type Order = {
  /** The order number the customer sees, sent to HeyPay as `orderRef`. */
  id: string;
  itemId: string;
  /** Repeated restarts of a closed order lead to the same new checkout. */
  replacementId?: string;
  amountPhp: string;
  status: OrderStatus;
  createdAt: string;
  /** Null until HeyPay made the checkout. */
  checkout: {
    id: string;
    /** The kind of key that made it. The store may run with another key by now. */
    mode: "LIVE" | "TEST";
    payUrl: string;
    qrDataUrl: string;
    expiresAt: string;
  } | null;
  /** The payment that decided the status, or null. */
  payment: {
    reference: string | null;
    /** The escrow transaction that paid the shop, or gave the money back. */
    proof: { kind: "release" | "refund"; txHash: string; url: string } | null;
  } | null;
  /** The webhook event that settled the order, or null when the store asked HeyPay itself. */
  eventId: string | null;
};

/** src/views.mjs: every function returns a whole HTML document. */
export type Views = {
  storePage(p: { items: Item[]; testMode: boolean }): string;
  /** `problem` is a sentence for the customer, shown when making the checkout failed. */
  orderPage(p: { order: Order; item: Item; problem?: string | null; testMode: boolean }): string;
  messagePage(p: { title: string; message: string; testMode: boolean }): string;
};
