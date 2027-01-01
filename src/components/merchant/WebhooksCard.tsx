"use client";
import { useEffect, useRef, useState } from "react";
import { callApi } from "@/lib/client/api";
import { formatDayTime } from "@/lib/dates";
import { Badge, FloatingInput, Icon } from "@/components/ui";
import { OneTimeSecret } from "@/components/merchant/OneTimeSecret";
import type {
  WebhookDeliveryDto,
  WebhookDeliveryPage,
  WebhookEndpointDto,
} from "@/server/merchant/webhooks";

const API = "/api/merchant/webhooks";
const PAGE = 10;
/** An event asked for here is looked at once a second. A send is over in 10 seconds. */
const LOOKS = 30;

/** Where a message belongs: next to what was pressed. */
type Place = "address" | "secret" | "log";

const buttonClass =
  "min-h-11 rounded-full px-stack-md text-body-md font-semibold aria-disabled:opacity-60";
const primary = `${buttonClass} bg-primary px-stack-lg text-on-primary`;
const quiet = `${buttonClass} text-primary-ink hover:bg-primary/5`;
const danger = `${buttonClass} bg-error text-on-error`;

const answered = (d: WebhookDeliveryDto): string =>
  [d.statusCode !== null && `Your server answered ${d.statusCode}.`, d.error]
    .filter(Boolean)
    .join(" ");

function DeliveryStatus({ d }: { d: WebhookDeliveryDto }) {
  if (d.status === "DELIVERED") return <Badge tone="settled">Delivered</Badge>;
  if (d.status === "FAILED") return <Badge tone="failed">Failed</Badge>;
  return (
    <Badge tone="pending" pulse>
      {answered(d) ? "Trying again" : "Sending"}
    </Badge>
  );
}

/** Asks again before something that cannot be undone. */
function Confirm({
  children,
  action,
  busy,
  onConfirm,
  onCancel,
}: {
  children: string;
  action: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-stack-sm">
      <p className="text-body-sm">{children}</p>
      <button type="button" aria-disabled={busy} onClick={onConfirm} className={danger}>
        {action}
      </button>
      <button type="button" aria-disabled={busy} onClick={onCancel} className={quiet}>
        Keep it
      </button>
    </div>
  );
}

/** Where the merchant's own server is told about payments, and what it was told. */
export function WebhooksCard(initial: {
  endpoint: WebhookEndpointDto | null;
  deliveries: WebhookDeliveryPage;
}) {
  const [endpoint, setEndpoint] = useState(initial.endpoint);
  const [url, setUrl] = useState(initial.endpoint?.url ?? "");
  const [secret, setSecret] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<"replace" | "remove" | null>(null);
  const [items, setItems] = useState(initial.deliveries.items);
  const [nextCursor, setNextCursor] = useState(initial.deliveries.nextCursor);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ at: Place; text: string } | null>(null);
  const [said, setSaid] = useState<{ at: Place; text: string } | null>(null);
  const urlInput = useRef<HTMLInputElement>(null);
  const replaceButton = useRef<HTMLButtonElement>(null);
  const removeButton = useRef<HTMLButtonElement>(null);
  const logTitle = useRef<HTMLHeadingElement>(null);
  const shown = useRef(initial.deliveries.items.length);
  /** The events asked for here whose result is still to come. */
  const waiting = useRef(new Set<string>());
  /** One loop at a time looks for them, and none once the card is gone. */
  const following = useRef(0);
  useEffect(() => () => void following.current++, []);

  // The buttons stay enabled while busy, so that pressing one by keyboard does not
  // lose its place on the page; a second press does nothing.
  async function run(at: Place, change: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setSaid(null);
    try {
      await change();
    } catch (e) {
      setError({ at, text: e instanceof Error ? e.message : "Request failed" });
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  }

  const show = (page: WebhookDeliveryPage, before: WebhookDeliveryDto[] = []) => {
    shown.current = before.length + page.items.length;
    setItems([...before, ...page.items]);
    setNextCursor(page.nextCursor);
  };
  /** Reads the log again, as much of it as is on screen. */
  async function reload(): Promise<WebhookDeliveryDto[]> {
    const limit = Math.min(100, Math.max(PAGE, shown.current));
    const page: WebhookDeliveryPage = await callApi(`${API}/deliveries?limit=${limit}`);
    show(page);
    return page.items;
  }

  /** Keeps the log up to date until this event, and any asked for before, came to an end. */
  async function follow({ id }: WebhookDeliveryDto) {
    waiting.current.add(id);
    const run = ++following.current;
    for (let i = 0; i < LOOKS; i++) {
      await new Promise((done) => setTimeout(done, 1_000));
      if (run !== following.current) return;
      const log = await reload().catch(() => []);
      if (run !== following.current) return;
      for (const d of log) {
        if (d.status === "PENDING" || !waiting.current.delete(d.id)) continue;
        const result = d.status === "DELIVERED" ? "Delivered." : "Not delivered.";
        setSaid({ at: "log", text: `${result} ${answered(d)}` });
      }
      if (waiting.current.size === 0) return;
      // Newer events can push one off the end of the list, so the next look goes further.
      const seen = new Set(log.map((d) => d.id));
      if (log.length > 0 && [...waiting.current].some((w) => !seen.has(w))) shown.current += PAGE;
    }
    waiting.current.clear();
    setSaid({ at: "log", text: "Still waiting for an answer. Refresh the list in a minute." });
  }

  const save = () =>
    run("address", async () => {
      const saved = await callApi(API, "PUT", { url });
      setEndpoint(saved.endpoint);
      setUrl(saved.endpoint.url);
      if (saved.secret) setSecret(saved.secret);
      setSaid({ at: "address", text: "Address saved." });
    });
  const remove = () =>
    run("address", async () => {
      await callApi(API, "DELETE");
      // Nothing is coming any more: what was waiting has failed, and the list says so.
      following.current++;
      waiting.current.clear();
      await reload().catch(() => []);
      setEndpoint(null);
      setUrl("");
      setSecret(null);
      setSaid({ at: "address", text: "Address removed." });
      urlInput.current?.focus();
    });
  const replace = () =>
    run("secret", async () => {
      const rotated = await callApi(`${API}/secret/rotate`, "POST");
      setEndpoint(rotated.endpoint);
      setSecret(rotated.secret);
    });
  const sendTest = () =>
    run("log", async () => {
      const { delivery } = await callApi(`${API}/test`, "POST");
      show({ items: [delivery, ...items], nextCursor });
      setSaid({ at: "log", text: "Sending a test event…" });
      void follow(delivery);
    });
  const retry = (id: string) =>
    run("log", async () => {
      const { delivery } = await callApi(`${API}/deliveries/${id}/retry`, "POST");
      setItems((all) => all.map((d) => (d.id === id ? delivery : d)));
      setSaid({ at: "log", text: "Sending the event again…" });
      logTitle.current?.focus(); // its Retry button is gone
      void follow(delivery);
    });
  const refresh = () => run("log", async () => void (await reload()));
  const more = () =>
    run("log", async () =>
      show(await callApi(`${API}/deliveries?limit=${PAGE}&cursor=${nextCursor}`), items),
    );

  const messages = (at: Place) => (
    <>
      {error?.at === at && (
        <p role="alert" id={`webhook-${at}-error`} className="text-body-sm text-error">
          {error.text}
        </p>
      )}
      <p role="status" className="text-body-sm text-on-surface-variant empty:sr-only">
        {said?.at === at ? said.text : ""}
      </p>
    </>
  );

  return (
    <section className="tonal-card flex flex-col gap-stack-md rounded-xl p-stack-lg">
      <h2 className="font-display text-headline-md">Webhooks</h2>
      <p className="max-w-prose text-body-md text-on-surface-variant">
        HeyPay can tell your own server when a payment is paid, refunded or fails, so your website
        or POS updates the order by itself. If your server doesn&apos;t answer, HeyPay tries again
        for about 7 hours.
      </p>

      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="flex flex-col gap-stack-sm"
      >
        <FloatingInput
          ref={urlInput}
          id="webhookUrl"
          label="Web address of your server"
          type="url"
          autoComplete="off"
          maxLength={2048}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          aria-invalid={error?.at === "address" || undefined}
          aria-describedby={`webhook-address-hint${error?.at === "address" ? " webhook-address-error" : ""}`}
        />
        <p id="webhook-address-hint" className="text-body-sm text-on-surface-variant">
          It must start with https:// and be open to the internet.
        </p>
        {messages("address")}
        <div className="flex flex-wrap gap-stack-sm">
          <button type="submit" aria-disabled={busy} className={primary}>
            Save address
          </button>
          {endpoint && (
            <button
              ref={removeButton}
              type="button"
              aria-expanded={confirming === "remove"}
              onClick={() => setConfirming("remove")}
              className={`${buttonClass} text-error hover:bg-error/5`}
            >
              Remove address
            </button>
          )}
        </div>
        {confirming === "remove" && (
          <Confirm
            action="Stop sending"
            busy={busy}
            onConfirm={() => void remove()}
            onCancel={() => {
              setConfirming(null);
              removeButton.current?.focus();
            }}
          >
            Your server won&apos;t be told about payments any more, and events still waiting are not
            sent.
          </Confirm>
        )}
      </form>

      {endpoint && (
        <div className="flex flex-col gap-stack-sm">
          <h3 className="text-body-md font-semibold">Signing secret</h3>
          <p className="max-w-prose text-body-sm text-on-surface-variant">
            Every message is signed with this secret. Check the signature before you trust a
            message, and keep the secret on your server only.
          </p>
          {secret && (
            <OneTimeSecret
              key={secret}
              kind="secret"
              label="signing secret"
              value={secret}
              onSaved={() => {
                setSecret(null);
                replaceButton.current?.focus();
              }}
            />
          )}
          <div className="flex flex-wrap items-center justify-between gap-stack-sm">
            <p className="font-mono text-mono-data">{endpoint.maskedSecret}</p>
            <button
              ref={replaceButton}
              type="button"
              aria-expanded={confirming === "replace"}
              onClick={() => setConfirming("replace")}
              className={quiet}
            >
              Replace secret
            </button>
          </div>
          {confirming === "replace" && (
            <Confirm
              action="Make a new secret"
              busy={busy}
              onConfirm={() => void replace()}
              onCancel={() => {
                setConfirming(null);
                replaceButton.current?.focus();
              }}
            >
              The old secret stops working right away.
            </Confirm>
          )}
          {messages("secret")}
        </div>
      )}

      {(endpoint || items.length > 0) && (
        <div className="flex flex-col gap-stack-sm">
          <h3 ref={logTitle} tabIndex={-1} className="text-body-md font-semibold">
            Events sent to your server
          </h3>
          <div className="flex flex-wrap gap-stack-sm">
            {endpoint && (
              <button
                type="button"
                aria-disabled={busy}
                onClick={() => void sendTest()}
                className={`${buttonClass} border-2 border-primary px-stack-lg text-primary-ink hover:bg-primary/5`}
              >
                Send test event
              </button>
            )}
            <button
              type="button"
              aria-disabled={busy}
              onClick={() => void refresh()}
              aria-label="Refresh events"
              className={quiet}
            >
              Refresh
            </button>
          </div>
          {messages("log")}
          {items.length === 0 ? (
            <p className="text-body-md">No events yet.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-outline-variant">
              {items.map((d) => (
                <li key={d.id} className="flex flex-col gap-stack-sm py-stack-md">
                  <div className="flex flex-wrap items-center justify-between gap-stack-sm">
                    <p className="font-mono text-mono-data">{d.type}</p>
                    <DeliveryStatus d={d} />
                  </div>
                  <p className="break-words text-body-sm text-on-surface-variant">
                    {d.about && `${d.about} · `}
                    {formatDayTime(d.createdAt)} · {d.attemptCount}{" "}
                    {d.attemptCount === 1 ? "try" : "tries"}
                  </p>
                  {answered(d) && (
                    <p className="text-body-sm">
                      {answered(d)}
                      {d.status === "PENDING" &&
                        d.nextAttemptAt &&
                        ` Next try ${formatDayTime(d.nextAttemptAt)}.`}
                    </p>
                  )}
                  <div className="flex flex-wrap items-start justify-between gap-stack-sm">
                    <details className="group/sent min-w-0 max-w-full">
                      <summary className="inline-flex min-h-11 cursor-pointer items-center rounded-lg text-body-sm font-semibold text-primary-ink hover:underline">
                        <Icon
                          name="chevron_right"
                          className="transition-transform group-open/sent:rotate-90"
                        />
                        What was sent
                      </summary>
                      {d.body ? (
                        <pre className="whitespace-pre-wrap break-all rounded-lg bg-surface-container p-stack-md font-mono text-mono-data">
                          {JSON.stringify(JSON.parse(d.body), null, 2)}
                        </pre>
                      ) : (
                        <p className="text-body-sm">Nothing yet.</p>
                      )}
                    </details>
                    {d.status === "FAILED" && endpoint && (
                      <button
                        type="button"
                        aria-disabled={busy}
                        onClick={() => void retry(d.id)}
                        aria-label={`Retry ${d.type}${d.about ? `, ${d.about}` : ""}`}
                        className={quiet}
                      >
                        Retry
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {nextCursor && (
            <button
              type="button"
              aria-disabled={busy}
              onClick={() => void more()}
              className={quiet}
            >
              Show older events
            </button>
          )}
        </div>
      )}
    </section>
  );
}
