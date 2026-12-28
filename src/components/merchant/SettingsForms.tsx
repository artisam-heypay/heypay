"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, FloatingInput, Icon, Notice, ShopLogo } from "@/components/ui";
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

type PendingQr = { file: File; raw: string; previewUrl: string };

export function SettingsForms({
  merchant,
  requiresApproval = false,
  children,
}: {
  merchant: MerchantDto;
  /** True on mainnet where changing bank or QR pauses payments until admin re-approves. */
  requiresApproval?: boolean;
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const qrInputRef = useRef<HTMLInputElement>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const [logoKey, setLogoKey] = useState(merchant.logoKey);
  const [businessName, setBusinessName] = useState(merchant.businessName);
  const [location, setLocation] = useState(merchant.location ?? "");
  const [currentBankName, setCurrentBankName] = useState(merchant.settlementBankName);
  const [currentLast4, setCurrentLast4] = useState(merchant.accountNumberLast4);
  const [bankCode, setBankCode] = useState(merchant.settlementBankCode);
  const [accountName, setAccountName] = useState(merchant.accountName);
  const [accountNumber, setAccountNumber] = useState("");
  const [payoutEmail, setPayoutEmail] = useState(merchant.payoutEmail ?? "");
  const [confirmingBank, setConfirmingBank] = useState(false);
  const [qrName, setQrName] = useState(merchant.qrphMerchantName ?? "");
  const [qrCity, setQrCity] = useState(merchant.qrphMerchantCity ?? "");
  const [pendingQr, setPendingQr] = useState<PendingQr | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [note, setNote] = useState<Record<string, { kind: "ok" | "err"; text: string } | null>>({});

  const set = (key: string, kind: "ok" | "err", text: string) =>
    setNote((n) => ({ ...n, [key]: { kind, text } }));

  const guard = (key: string, fn: () => Promise<string | void>) => async () => {
    setNote((n) => ({ ...n, [key]: null }));
    setBusy((b) => ({ ...b, [key]: true }));
    try {
      const message = await fn();
      set(key, "ok", message || "Saved");
    } catch (e) {
      set(key, "err", e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy((b) => ({ ...b, [key]: false }));
    }
  };

  const saveBusiness = guard("biz", async () => {
    await call("/api/merchant/me", "PATCH", { businessName, location });
    router.refresh();
  });
  const onLogo = (f: File) =>
    guard("logo", async () => {
      if (f.size > LOGO_MAX_BYTES) throw new Error(LOGO_TOO_BIG);
      const form = new FormData();
      form.append("logo", f);
      const data = await call("/api/merchant/logo", "POST", form);
      setLogoKey(data.merchant.logoKey);
      router.refresh();
      return "Logo updated";
    })().finally(() => {
      if (logoInputRef.current) logoInputRef.current.value = "";
    });
  const saveBank = guard("bank", async () => {
    const data = await call("/api/merchant/settlement", "POST", {
      bankCode,
      accountName,
      accountNumber,
      payoutEmail,
    });
    const updated = data?.merchant as MerchantDto | undefined;
    if (updated) {
      setCurrentBankName(updated.settlementBankName);
      setCurrentLast4(updated.accountNumberLast4);
    }
    setAccountNumber("");
    setConfirmingBank(false);
    router.refresh();
    if (updated?.status === "PENDING_REVIEW") {
      return "Saved. Payments are paused while we review your new payout account.";
    }
    return "Payout account saved";
  });

  async function pickQr(f: File) {
    setNote((n) => ({ ...n, qr: null }));
    setBusy((b) => ({ ...b, qr: true }));
    try {
      const raw = await decodeImageToRaw(f);
      const previewUrl = URL.createObjectURL(f);
      if (pendingQr) URL.revokeObjectURL(pendingQr.previewUrl);
      setPendingQr({ file: f, raw, previewUrl });
    } catch (e) {
      set(
        "qr",
        "err",
        e instanceof Error ? e.message : "Could not read a QRPH code from that photo.",
      );
    } finally {
      setBusy((b) => ({ ...b, qr: false }));
      if (qrInputRef.current) qrInputRef.current.value = "";
    }
  }

  function cancelPendingQr() {
    if (pendingQr) URL.revokeObjectURL(pendingQr.previewUrl);
    setPendingQr(null);
  }

  const confirmPendingQr = guard("qr", async () => {
    if (!pendingQr) return;
    const { file, raw, previewUrl } = pendingQr;
    let imageKey: string | undefined;
    try {
      imageKey = await presignAndUpload(file, "qrph");
    } catch {
      imageKey = undefined;
    }
    const data = await call("/api/merchant/qrph", "POST", { raw, imageKey });
    URL.revokeObjectURL(previewUrl);
    setPendingQr(null);
    setQrName(data.merchant.qrphMerchantName ?? "");
    setQrCity(data.merchant.qrphMerchantCity ?? "");
    router.refresh();
    if (data.merchant?.status === "PENDING_REVIEW") {
      return "Saved. Payments are paused while we review your new QR code.";
    }
    return "QRPH code updated";
  });

  const selectedBank = SUPPORTED_BANKS.find((b) => b.code === bankCode);
  const hasCurrentBank = Boolean(currentBankName && currentLast4);

  return (
    <div className="grid grid-cols-1 items-start gap-stack-lg lg:grid-cols-2">
      <Section title="Business identity">
        <FloatingInput
          id="businessName"
          label="Business name"
          value={businessName}
          disabled={busy.biz}
          onChange={(e) => setBusinessName(e.target.value)}
        />
        <div className="flex flex-col gap-stack-sm">
          <FloatingInput
            id="location"
            label="Shop location"
            value={location}
            disabled={busy.biz}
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
            className={`flex min-h-11 cursor-pointer items-center gap-stack-md rounded-lg border border-outline px-stack-md py-stack-sm text-body-md text-on-surface-variant ${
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
                if (f) void onLogo(f);
              }}
            />
          </label>
          <p id="logo-hint" className="text-body-sm text-on-surface-variant">
            Customers see this beside your shop&apos;s name when they pay. PNG, JPG or WebP, up to 8
            MB.
          </p>
          {note.logo && (
            <Notice tone={note.logo.kind === "ok" ? "ok" : "error"}>{note.logo.text}</Notice>
          )}
        </div>
        {note.biz && (
          <Notice tone={note.biz.kind === "ok" ? "ok" : "error"}>{note.biz.text}</Notice>
        )}
        <Button
          type="button"
          size="md"
          loading={busy.biz}
          onClick={saveBusiness}
          className="self-start"
        >
          {busy.biz ? "Saving…" : "Save business"}
        </Button>
      </Section>

      <Section title="Settlement account">
        <p className="font-mono text-mono-data text-on-surface-variant">
          {hasCurrentBank
            ? `Current: ${currentBankName} •••• ${currentLast4}`
            : "Current: Not set up yet"}
        </p>
        {requiresApproval && (
          <p className="text-body-sm text-on-surface-variant">
            Changing your bank account pauses customer payments until we approve the change.
          </p>
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor="settBankCode" className="text-label-md uppercase text-on-surface-variant">
            Bank or e-wallet
          </label>
          <select
            id="settBankCode"
            value={bankCode}
            disabled={busy.bank}
            onChange={(e) => {
              setBankCode(e.target.value);
              setConfirmingBank(false);
            }}
            className="min-h-11 rounded-lg border border-outline bg-surface-container-lowest px-stack-md text-body-md text-on-surface"
          >
            {SUPPORTED_BANKS.map((b) => (
              <option key={b.code} value={b.code}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
        <FloatingInput
          id="settAccountName"
          label="Account name"
          value={accountName}
          disabled={busy.bank}
          onChange={(e) => {
            setAccountName(e.target.value);
            setConfirmingBank(false);
          }}
        />
        <FloatingInput
          id="settAccountNumber"
          label="New account number"
          inputMode="numeric"
          value={accountNumber}
          disabled={busy.bank}
          onChange={(e) => {
            setAccountNumber(e.target.value.replace(/\D/g, ""));
            setConfirmingBank(false);
          }}
        />
        <div className="flex flex-col gap-1">
          <FloatingInput
            id="settPayoutEmail"
            label="Shop email"
            type="email"
            value={payoutEmail}
            disabled={busy.bank}
            onChange={(e) => {
              setPayoutEmail(e.target.value);
              setConfirmingBank(false);
            }}
          />
          <p className="text-body-sm text-on-surface-variant">
            HeyPay emails you here each time a customer pays you. Every payout is also listed under
            Transactions.
          </p>
        </div>
        {note.bank && (
          <Notice tone={note.bank.kind === "ok" ? "ok" : "error"}>{note.bank.text}</Notice>
        )}
        {confirmingBank ? (
          <div className="flex flex-col gap-stack-sm rounded-lg border border-secondary/40 bg-secondary-container/30 p-stack-md">
            <p className="font-display text-body-md font-bold text-on-surface">
              Send your pesos to {selectedBank?.name ?? bankCode} ••••{" "}
              {accountNumber.slice(-4) || currentLast4}?
            </p>
            {requiresApproval && (
              <p className="text-body-sm text-on-surface-variant">
                Customer payments will pause until we approve this account.
              </p>
            )}
            <div className="flex flex-wrap gap-stack-sm">
              <Button type="button" size="md" loading={busy.bank} onClick={saveBank}>
                {busy.bank ? "Saving…" : "Yes, change it"}
              </Button>
              <Button
                type="button"
                size="md"
                variant="outline-pill"
                disabled={busy.bank}
                onClick={() => setConfirmingBank(false)}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button
            type="button"
            size="md"
            disabled={busy.bank}
            onClick={() => {
              if (!accountNumber.trim()) {
                set("bank", "err", "Enter the full account number to update your payout account.");
                return;
              }
              setNote((n) => ({ ...n, bank: null }));
              setConfirmingBank(true);
            }}
            className="self-start"
          >
            Save bank
          </Button>
        )}
      </Section>

      <Section title="QRPH">
        <p className="text-body-sm text-on-surface-variant">Linked: {qrName || "Not linked yet"}</p>
        {requiresApproval && (
          <p className="text-body-sm text-on-surface-variant">
            Replacing your QR code pauses customer payments until we approve the new code.
          </p>
        )}
        {pendingQr ? (
          <div className="flex flex-col gap-stack-sm rounded-lg border border-secondary/40 bg-secondary-container/30 p-stack-md">
            <p className="font-display text-body-md font-bold text-on-surface">
              Use this as your shop&apos;s QR code?
            </p>
            {/* eslint-disable-next-line @next/next/no-img-element -- local object URL preview */}
            <img
              src={pendingQr.previewUrl}
              alt="Selected QRPH photo preview"
              className="mx-auto max-h-48 rounded-lg border border-outline-variant bg-white object-contain p-2"
            />
            <div className="flex flex-wrap gap-stack-sm">
              <Button type="button" size="md" loading={busy.qr} onClick={confirmPendingQr}>
                {busy.qr ? "Saving…" : "Use this QR"}
              </Button>
              <Button
                type="button"
                size="md"
                variant="outline-pill"
                disabled={busy.qr}
                onClick={cancelPendingQr}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <label
            className={`flex min-h-11 cursor-pointer items-center gap-stack-md rounded-lg border border-outline px-stack-md py-stack-sm text-body-md text-on-surface-variant ${
              busy.qr ? "cursor-wait opacity-60" : ""
            }`}
          >
            <Icon name="qr_code_scanner" className="text-primary" />
            {busy.qr ? "Reading QRPH…" : "Re-link QRPH"}
            <input
              ref={qrInputRef}
              type="file"
              accept="image/*"
              disabled={busy.qr}
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void pickQr(f);
              }}
            />
          </label>
        )}
        {note.qr && <Notice tone={note.qr.kind === "ok" ? "ok" : "error"}>{note.qr.text}</Notice>}
      </Section>

      {children}
    </div>
  );
}
