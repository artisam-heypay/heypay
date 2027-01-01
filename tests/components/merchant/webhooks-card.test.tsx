import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebhooksCard } from "@/components/merchant/WebhooksCard";
import type { WebhookDeliveryDto } from "@/server/merchant/webhooks";

const API = "/api/merchant/webhooks";
const SECRET = "whsec_" + "5e".repeat(24);
const endpoint = { url: "https://shop.example/heypay", maskedSecret: "whsec_••••beef" };
const event = (id: string, over: Partial<WebhookDeliveryDto> = {}): WebhookDeliveryDto => ({
  id,
  type: "payment.paid",
  about: "Order order-12",
  status: "DELIVERED",
  attemptCount: 1,
  statusCode: 200,
  error: null,
  nextAttemptAt: null,
  createdAt: "2026-12-29T09:05:00.000Z",
  body: `{"id":"${id}","data":{"checkoutStatus":"PAID"}}`,
  ...over,
});
const sending = { status: "PENDING", attemptCount: 0, statusCode: null, body: null } as const;

/** What the server answers to "METHOD path", the query left out. */
let routes: Record<string, () => { ok?: boolean; body: unknown }>;
let calls: string[];
beforeEach(() => {
  routes = {};
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: { method: string }) => {
      calls.push(`${init.method} ${path}`);
      const answer = routes[`${init.method} ${path.split("?")[0]}`];
      if (!answer) throw new Error(`unexpected ${init.method} ${path}`);
      const { ok = true, body } = answer();
      return { ok, json: async () => body };
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const page = (items: WebhookDeliveryDto[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
});
const open = (items: WebhookDeliveryDto[] = [], nextCursor: string | null = null) =>
  render(<WebhooksCard endpoint={endpoint} deliveries={page(items, nextCursor)} />);
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const second = () => act(() => vi.advanceTimersByTimeAsync(1_000));

describe("WebhooksCard", () => {
  it("shows the secret once, after the first address is saved", async () => {
    routes[`PUT ${API}`] = () => ({ body: { endpoint, secret: SECRET } });
    render(<WebhooksCard endpoint={null} deliveries={page([])} />);
    expect(screen.queryByRole("button", { name: "Send test event" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Web address of your server"), {
      target: { value: "https://shop.example/heypay" },
    });
    press("Save address");
    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy secret" })).toHaveFocus();
    press("I saved it");
    expect(screen.queryByText(SECRET)).toBeNull();
    expect(screen.getByText("whsec_••••beef")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send test event" })).toBeInTheDocument();
  });

  it("says why an address was refused, and ties that to the field", async () => {
    routes[`PUT ${API}`] = () => ({
      ok: false,
      body: { error: { message: "The address must start with https://." } },
    });
    open();
    press("Save address");
    expect(await screen.findByRole("alert")).toHaveTextContent("must start with https://");
    const field = screen.getByLabelText("Web address of your server");
    expect(field).toHaveAccessibleDescription(/must start with https:\/\/\.$/);
    expect(field).toBeInvalid();
  });

  it("asks before it replaces the secret", async () => {
    routes[`POST ${API}/secret/rotate`] = () => ({
      body: { endpoint: { ...endpoint, maskedSecret: "whsec_••••cafe" }, secret: SECRET },
    });
    open();
    press("Replace secret");
    press("Keep it");
    expect(screen.getByRole("button", { name: "Replace secret" })).toHaveFocus();
    expect(calls).toEqual([]);

    press("Replace secret");
    press("Make a new secret");
    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    expect(screen.getByText("whsec_••••cafe")).toBeInTheDocument();
  });

  it("asks before it removes the address", async () => {
    routes[`DELETE ${API}`] = () => ({ body: { ok: true } });
    open();
    press("Remove address");
    expect(calls).toEqual([]);
    press("Stop sending");
    await waitFor(() => expect(screen.queryByText("whsec_••••beef")).toBeNull());
    expect(screen.getByLabelText("Web address of your server")).toHaveValue("");
  });

  it("shows what each event was about, how it went, and what was sent", () => {
    open([
      event("evt_1"),
      event("evt_2", { status: "FAILED", statusCode: null, error: "No answer.", attemptCount: 6 }),
      event("evt_3", {
        ...sending,
        statusCode: 500,
        attemptCount: 2,
        nextAttemptAt: "2026-12-29T09:15:00.000Z",
      }),
    ]);
    const [paid, failed, waiting] = screen.getAllByRole("listitem");
    expect(paid).toHaveTextContent("Delivered");
    expect(paid).toHaveTextContent("Order order-12 · Dec 29, 5:05 PM · 1 try"); // Philippine time
    expect(paid).toHaveTextContent("Your server answered 200.");
    expect(paid).toHaveTextContent('"checkoutStatus": "PAID"');
    expect(within(paid!).queryByRole("button", { name: /Retry/ })).toBeNull();
    expect(failed).toHaveTextContent("Failed");
    expect(failed).toHaveTextContent("6 tries");
    expect(failed).toHaveTextContent("No answer.");
    expect(waiting).toHaveTextContent("Trying again");
    expect(waiting).toHaveTextContent("Next try Dec 29, 5:15 PM.");
  });

  it("follows a test event until it is delivered, then stops looking", async () => {
    vi.useFakeTimers();
    const test = event("evt_9", { type: "webhook.test", about: null, ...sending });
    routes[`POST ${API}/test`] = () => ({ body: { delivery: test } });
    routes[`GET ${API}/deliveries`] = () => ({ body: page([test, event("evt_1")]) });
    open([event("evt_1")]);
    await act(async () => press("Send test event"));
    expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("webhook.test");
    expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Sending");
    await second();

    const done = { ...test, status: "DELIVERED", statusCode: 200, attemptCount: 1 } as const;
    routes[`GET ${API}/deliveries`] = () => ({ body: page([done, event("evt_1")]) });
    await second();
    expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Delivered");
    expect(screen.getByText("Delivered. Your server answered 200.")).toHaveAttribute(
      "role",
      "status",
    );
    const looks = calls.length;
    await second();
    expect(calls).toHaveLength(looks);
  });

  it("stops looking after half a minute, and when the page is left", async () => {
    vi.useFakeTimers();
    const test = event("evt_9", { type: "webhook.test", about: null, ...sending });
    routes[`POST ${API}/test`] = () => ({ body: { delivery: test } });
    routes[`GET ${API}/deliveries`] = () => ({ body: page([test]) });
    const { unmount } = open();
    await act(async () => press("Send test event"));
    for (let i = 0; i < 40; i++) await second();
    expect(screen.getByText(/^Still waiting/)).toBeInTheDocument();
    expect(calls).toHaveLength(31);

    await act(async () => press("Send test event"));
    unmount();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls).toHaveLength(32);
  });

  it("retries a failed event and says when the server refused to", async () => {
    vi.useFakeTimers();
    const failed = event("evt_2", { status: "FAILED", statusCode: 500, attemptCount: 6 });
    routes[`POST ${API}/deliveries/evt_2/retry`] = () => ({
      body: { delivery: { ...failed, status: "PENDING" } },
    });
    routes[`GET ${API}/deliveries`] = () => ({ body: page([{ ...failed, attemptCount: 7 }]) });
    open([failed]);
    await act(async () => press("Retry payment.paid, Order order-12"));
    expect(screen.getByRole("listitem")).toHaveTextContent("Trying again");
    await second();
    expect(screen.getByRole("listitem")).toHaveTextContent("7 tries");
    expect(screen.getByText("Not delivered. Your server answered 500.")).toBeInTheDocument();

    routes[`POST ${API}/deliveries/evt_2/retry`] = () => ({
      ok: false,
      body: { error: { message: "Too many requests. Please try again later." } },
    });
    await act(async () => press(/^Retry/));
    expect(screen.getByRole("alert")).toHaveTextContent("Too many requests");
  });

  it("keeps looking for every event that was sent again, not only the last one", async () => {
    vi.useFakeTimers();
    const failed = (id: string, about: string) =>
      event(id, { about, status: "FAILED", statusCode: 500, attemptCount: 6 });
    const pending = { status: "PENDING", attemptCount: 6 } as const;
    const [a, b] = [failed("evt_a", "Order A"), failed("evt_b", "Order B")];
    for (const d of [a, b]) {
      routes[`POST ${API}/deliveries/${d.id}/retry`] = () => ({
        body: { delivery: { ...d, ...pending } },
      });
    }
    routes[`GET ${API}/deliveries`] = () => ({
      body: page([{ ...a, ...pending }, event("evt_b")]),
    });
    open([a, b]);
    await act(async () => press("Retry payment.paid, Order A"));
    await act(async () => press("Retry payment.paid, Order B"));
    await second(); // B is done, A is not
    expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Trying again");
    routes[`GET ${API}/deliveries`] = () => ({ body: page([event("evt_a"), event("evt_b")]) });
    await second();
    expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Delivered");
    const looks = calls.length;
    await second();
    expect(calls).toHaveLength(looks);
  });

  it("still finds an event that newer ones pushed off the end of the list", async () => {
    vi.useFakeTimers();
    const old = event("evt_old", { about: "Order old", status: "FAILED", statusCode: 500 });
    const newer = Array.from({ length: 9 }, (_, i) => event(`evt_${i}`));
    const log = [event("evt_new"), ...newer, event("evt_old", { about: "Order old" })];
    routes[`POST ${API}/deliveries/evt_old/retry`] = () => ({
      body: { delivery: { ...old, status: "PENDING" } },
    });
    routes[`GET ${API}/deliveries`] = () => {
      const limit = Number(/limit=(\d+)/.exec(calls.at(-1)!)![1]);
      return { body: page(log.slice(0, limit), log.length > limit ? "more" : null) };
    };
    open([...newer, old]);
    await act(async () => press("Retry payment.paid, Order old"));
    await second();
    await second();
    expect(screen.getByText(/Order old/).closest("li")).toHaveTextContent("Delivered");
    expect(screen.getByText("Delivered. Your server answered 200.")).toBeInTheDocument();
  });

  it("stops looking once the address is removed, and shows what was waiting as failed", async () => {
    vi.useFakeTimers();
    const test = event("evt_9", { type: "webhook.test", about: null, ...sending });
    routes[`POST ${API}/test`] = () => ({ body: { delivery: test } });
    routes[`DELETE ${API}`] = () => ({ body: { ok: true } });
    routes[`GET ${API}/deliveries`] = () => ({ body: page([{ ...test, status: "FAILED" }]) });
    open();
    await act(async () => press("Send test event"));
    press("Remove address");
    await act(async () => press("Stop sending"));
    expect(screen.getByRole("listitem")).toHaveTextContent("Failed");
    const looks = calls.length;
    await second();
    await second();
    expect(calls).toHaveLength(looks);
    expect(screen.getByText("Address removed.")).toBeInTheDocument();
  });

  it("adds older events below", async () => {
    routes[`GET ${API}/deliveries`] = () => ({ body: page([event("evt_1")]) });
    open([event("evt_2")], "evt_2");
    press("Show older events");
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(2));
    expect(calls).toEqual([`GET ${API}/deliveries?limit=10&cursor=evt_2`]);
    expect(screen.queryByRole("button", { name: "Show older events" })).toBeNull();
  });
});
