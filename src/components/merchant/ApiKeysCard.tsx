"use client";
import { useState } from "react";
import type { ApiKeyDto, NewApiKey } from "@/server/merchant/api-keys";

type Mode = ApiKeyDto["mode"];
/** A change the merchant has to confirm, because the key stops working at once. */
type Ending = { id: string; action: "rotate" | "revoke" };

const day = new Intl.DateTimeFormat("en-PH", { dateStyle: "medium", timeZone: "Asia/Manila" });
const buttonClass =
  "min-h-11 rounded-full px-stack-md text-body-md font-semibold disabled:opacity-60";
const quiet = `${buttonClass} text-primary-ink hover:bg-primary/5`;

async function call(path: string, method: string, body?: unknown) {
  const res = await fetch(path, {
    method,
    headers: { "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? "Request failed");
  return data;
}

/** The keys the merchant's own website or POS uses to ask HeyPay for a payment. */
export function ApiKeysCard({ initial }: { initial: ApiKeyDto[] }) {
  const [keys, setKeys] = useState(initial);
  const [created, setCreated] = useState<NewApiKey | null>(null);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [ending, setEnding] = useState<Ending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(change: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await change();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
      setEnding(null);
    }
  }

  const show = ({ key, ...dto }: NewApiKey, replacedId?: string) => {
    setCreated({ key, ...dto });
    setCopyStatus("idle");
    setKeys((all) => [dto, ...all.filter((k) => k.id !== replacedId)]);
  };
  const create = (mode: Mode) =>
    run(async () => show((await call("/api/merchant/api-keys", "POST", { mode })).key));
  const rotate = (id: string) =>
    run(async () => show((await call(`/api/merchant/api-keys/${id}/rotate`, "POST")).key, id));
  const revoke = (id: string) =>
    run(async () => {
      await call(`/api/merchant/api-keys/${id}`, "DELETE");
      setKeys((all) => all.filter((k) => k.id !== id));
      setCreated((c) => (c?.id === id ? null : c));
    });

  async function copy(key: string) {
    try {
      await navigator.clipboard.writeText(key);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  }

  return (
    <section className="tonal-card flex flex-col gap-stack-md rounded-xl p-stack-lg">
      <h2 className="font-display text-headline-md">API keys</h2>
      <p className="max-w-prose text-body-md text-on-surface-variant">
        Your website or POS uses a key to ask HeyPay for a payment. Use a test key while you build:
        its orders can&apos;t be paid with real money. Keep live keys on your server only.
      </p>

      {created && (
        <div className="flex flex-col gap-stack-sm rounded-lg bg-primary/10 p-stack-md">
          <p className="text-body-md font-semibold">
            Copy your new {created.mode.toLowerCase()} key now. You won&apos;t see it again.
          </p>
          <code className="select-all break-all font-mono text-mono-data">{created.key}</code>
          <div className="flex flex-wrap gap-stack-sm">
            <button
              type="button"
              onClick={() => void copy(created.key)}
              className={`${buttonClass} bg-primary text-on-primary`}
            >
              {copyStatus === "copied" ? "Copied" : "Copy key"}
            </button>
            <button type="button" onClick={() => setCreated(null)} className={quiet}>
              I saved it
            </button>
          </div>
          {copyStatus === "failed" && (
            <p role="alert" className="text-body-sm text-error">
              Couldn&apos;t copy. Select the key above to copy it.
            </p>
          )}
        </div>
      )}

      {keys.length === 0 ? (
        <p className="text-body-md">No keys yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-outline-variant">
          {keys.map((k) => (
            <li
              key={k.id}
              className="flex flex-wrap items-center justify-between gap-stack-sm py-stack-md"
            >
              <div className="min-w-0">
                <p className="font-mono text-mono-data">{k.masked}</p>
                <p className="text-body-sm text-on-surface-variant">
                  {k.mode === "LIVE" ? "Live" : "Test"} · Created{" "}
                  {day.format(new Date(k.createdAt))} ·{" "}
                  {k.lastUsedAt
                    ? `Last used ${day.format(new Date(k.lastUsedAt))}`
                    : "Not used yet"}
                </p>
              </div>
              {ending?.id === k.id ? (
                <div className="flex flex-wrap items-center gap-stack-sm">
                  <p className="text-body-sm">This key stops working right away.</p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void (ending.action === "rotate" ? rotate(k.id) : revoke(k.id))}
                    className={`${buttonClass} bg-error text-on-error`}
                  >
                    {ending.action === "rotate" ? "Replace key" : "Revoke key"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setEnding(null)}
                    className={quiet}
                  >
                    Keep it
                  </button>
                </div>
              ) : (
                <div className="flex gap-stack-sm">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setEnding({ id: k.id, action: "rotate" })}
                    aria-label={`Rotate ${k.masked}`}
                    className={quiet}
                  >
                    Rotate
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setEnding({ id: k.id, action: "revoke" })}
                    aria-label={`Revoke ${k.masked}`}
                    className={`${buttonClass} text-error hover:bg-error/5`}
                  >
                    Revoke
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p role="alert" className="text-body-sm text-error">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-stack-sm">
        <button
          type="button"
          disabled={busy}
          onClick={() => void create("TEST")}
          className={`${buttonClass} bg-primary px-stack-lg text-on-primary`}
        >
          Create test key
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void create("LIVE")}
          className={`${buttonClass} border-2 border-primary px-stack-lg text-primary-ink hover:bg-primary/5`}
        >
          Create live key
        </button>
      </div>
    </section>
  );
}
