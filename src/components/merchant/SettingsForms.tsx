"use client";
import { useRef, useState } from "react";
import { FloatingInput } from "@/components/ui/FloatingInput";
import { Icon } from "@/components/ui/Icon";
import { ShopLogo } from "@/components/ui/ShopLogo";
import { SUPPORTED_BANKS } from "@/server/merchant/banks";
import { presignAndUpload } from "@/lib/client/upload";
import { decodeImageToRaw } from "@/lib/client/qr";
import { LOGO_ACCEPT, LOGO_MAX_BYTES, LOGO_TOO_BIG } from "@/lib/shop-logo";
import type { MerchantDto } from "@/server/merchant/service";

const JSON_HEADERS = { "content-type": "application/json" };
async function call(path: string, method: string, body?: unknown) {
  const res = await fetch(
    path,
    body instanceof FormData
      ? { method, body } // the browser writes this one's content-type
      : { method, headers: JSON_HEADERS, body: body ? JSON.stringify(body) : undefined },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? "Request failed");
  return data;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="tonal-card flex flex-col gap-stack-md rounded-xl p-stack-lg">
      <h2 className="font-display text-headline-md">{title}</h2>
      {children}
    </section>
  );
}

function Note({ msg }: { msg: { kind: "ok" | "err"; text: string } | null }) {
  if (!msg) return null;
  return (
    <p
      role="status"
      className={`rounded-lg px-stack-md py-stack-sm text-body-sm ${
        msg.kind === "ok" ? "bg-primary/10 text-primary" : "bg-error/10 text-error"
      }`}
    >
      {msg.text}
    </p>
  );
}

export function SettingsForms({
  merchant,
  children,
}: {
  merchant: MerchantDto;
  children?: React.ReactNode;
}) {
  const qrInputRef = useRef<HTMLInputElement>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const [logoKey, setLogoKey] = useState(merchant.logoKey);
  const [businessName, setBusinessName] = useState(merchant.businessName);
  const [location, setLocation] = useState(merchant.location ?? "");
  const [bankCode, setBankCode] = useState(merchant.settlementBankCode);
  const [accountName, setAccountName] = useState(merchant.accountName);
  const [accountNumber, setAccountNumber] = useState("");
  const [payoutEmail, setPayoutEmail] = useState(merchant.payoutEmail ?? "");
  const [qrName, setQrName] = useState(merchant.qrphMerchantName ?? "");
  const [qrCity, setQrCity] = useState(merchant.qrphMerchantCity ?? "");
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState<Record<string, { kind: "ok" | "err"; text: string } | null>>({});

  const set = (key: string, kind: "ok" | "err", text: string) =>
    setNote((n) => ({ ...n, [key]: { kind, text } }));
  const guard = (key: string, fn: () => Promise<void>) => async () => {
    setNote((n) => ({ ...n, [key]: null }));
    setBusy((b) => ({ ...b, [key]: true }));
    try {
      await fn();
      set(key, "ok", "Saved");
    } catch (e) {
      set(key, "err", e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy((b) => ({ ...b, [key]: false }));
    }
  };

  const saveBusiness = guard("biz", async () => {
    await call("/api/merchant/me", "PATCH", { businessName, location });
  });
  const onLogo = (f: File) => {
    const run = guard("logo", async () => {
      if (f.size > LOGO_MAX_BYTES) throw new Error(LOGO_TOO_BIG);
      const form = new FormData();
      form.append("logo", f);
      const data = await call("/api/merchant/logo", "POST", form);
      setLogoKey(data.merchant.logoKey);
    });
    run().finally(() => {
      if (logoInputRef.current) logoInputRef.current.value = "";
    });
  };
  const saveBank = guard("bank", async () => {
    await call("/api/merchant/settlement", "POST", {
      bankCode,
      accountName,
      accountNumber,
      payoutEmail,
    });
  });
  const onQr = (f: File) => {
    const run = guard("qr", async () => {
      const raw = await decodeImageToRaw(f);
      let imageKey: string | undefined;
      try {
        imageKey = await presignAndUpload(f, "qrph");
      } catch {
        imageKey = undefined;
      }
      const data = await call("/api/merchant/qrph", "POST", { raw, imageKey });
      setQrName(data.merchant.qrphMerchantName ?? "");
      setQrCity(data.merchant.qrphMerchantCity ?? "");
    });
    run().finally(() => {
      if (qrInputRef.current) qrInputRef.current.value = "";
    });
  };

  return (
    <div className="grid grid-cols-1 gap-stack-lg lg:grid-cols-2">
      <Section title="Business identity">
        <FloatingInput
          id="businessName"
          label="Business name"
          value={businessName}
          onChange={(e) => setBusinessName(e.target.value)}
        />
        <div className="flex flex-col gap-stack-sm">
          <FloatingInput
            id="location"
            label="Shop location"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            maxLength={40}
            aria-describedby="location-hint"
          />
          <p id="location-hint" className="text-body-sm text-on-surface-variant">
            Customers see this under your shop&apos;s name.
            {qrCity ? ` Leave it blank to show the place in your QR code: ${qrCity}.` : ""}
          </p>
        </div>
        <div className="flex flex-col gap-stack-sm">
          <label
            className={`flex min-h-11 cursor-pointer items-center gap-stack-md rounded-lg border border-outline-variant px-stack-md py-stack-sm text-body-md text-on-surface-variant ${
              busy.logo ? "cursor-wait opacity-60" : ""
            }`}
          >
            {logoKey ? (
              <ShopLogo logoKey={logoKey} />
            ) : (
              <Icon name="image" className="text-primary" />
            )}
            {busy.logo ? "Saving logo…" : logoKey ? "Replace logo" : "Upload logo"}
            <input
              ref={logoInputRef}
              type="file"
              accept={LOGO_ACCEPT}
              disabled={busy.logo}
              aria-describedby="logo-hint"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onLogo(f);
              }}
            />
          </label>
          <p id="logo-hint" className="text-body-sm text-on-surface-variant">
            Customers see this beside your shop&apos;s name when they pay. PNG, JPG or WebP, up to 8
            MB.
          </p>
          <Note msg={note.logo ?? null} />
        </div>
        <Note msg={note.biz ?? null} />
        <button
          onClick={saveBusiness}
          className="min-h-11 self-start rounded-full bg-primary px-stack-lg py-stack-sm text-body-md font-semibold text-on-primary"
        >
          Save business
        </button>
      </Section>

      <Section title="Settlement account">
        <p className="font-mono text-mono-data text-on-surface-variant">
          Current: {merchant.settlementBankName} •••• {merchant.accountNumberLast4}
        </p>
        <select
          value={bankCode}
          onChange={(e) => setBankCode(e.target.value)}
          className="min-h-11 rounded-lg border border-outline-variant bg-surface-container-lowest px-stack-md text-body-md"
        >
          {SUPPORTED_BANKS.map((b) => (
            <option key={b.code} value={b.code}>
              {b.code} &middot; {b.name}
            </option>
          ))}
        </select>
        <FloatingInput
          id="settAccountName"
          label="Account name"
          value={accountName}
          onChange={(e) => setAccountName(e.target.value)}
        />
        <FloatingInput
          id="settAccountNumber"
          label="New account number"
          inputMode="numeric"
          value={accountNumber}
          onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, ""))}
        />
        <FloatingInput
          id="settPayoutEmail"
          label="Payout receipt email"
          type="email"
          value={payoutEmail}
          onChange={(e) => setPayoutEmail(e.target.value)}
        />
        <Note msg={note.bank ?? null} />
        <button
          onClick={saveBank}
          className="min-h-11 self-start rounded-full bg-primary px-stack-lg py-stack-sm text-body-md font-semibold text-on-primary"
        >
          Save bank
        </button>
      </Section>

      <Section title="QRPH">
        <p className="text-body-sm text-on-surface-variant">Linked: {qrName || "—"}</p>
        <label
          className={`flex min-h-11 cursor-pointer items-center gap-stack-md rounded-lg border border-outline-variant px-stack-md py-stack-sm text-body-md text-on-surface-variant ${
            busy.qr ? "cursor-wait opacity-60" : ""
          }`}
        >
          <span className="material-symbols-outlined text-primary">qr_code_scanner</span>
          {busy.qr ? "Scanning QRPH…" : "Re-link QRPH"}
          <input
            ref={qrInputRef}
            type="file"
            accept="image/*"
            disabled={busy.qr}
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onQr(f);
            }}
          />
        </label>
        <Note msg={note.qr ?? null} />
      </Section>

      {children}
    </div>
  );
}
