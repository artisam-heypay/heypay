"use client";
import { useState } from "react";
import { Card, Icon } from "@/components/ui";
import { TurnOnAsset } from "./TurnOnAsset";

export function DepositCard({
  publicKey,
  qrSvg,
  asset = "XLM",
  issuer = null,
  trustlineRequired = false,
  canReceive = true,
  trustlineTxUrl = null,
  onTrustlineEstablished,
}: {
  publicKey: string;
  qrSvg: string;
  asset?: string;
  /**
   * The issuer account this asset must come from. On Stellar an asset is the
   * `code:issuer` pair — a same-named token from any other issuer is a
   * different asset and the deposit will be rejected, so the payer must be
   * able to compare this against what their wallet actually holds.
   */
  issuer?: string | null;
  /** True for issued assets (USDC/USDT), which the network won't deliver untrusted. */
  trustlineRequired?: boolean;
  canReceive?: boolean;
  /** Block-explorer link to the change_trust transaction, when it is known. */
  trustlineTxUrl?: string | null;
  onTrustlineEstablished?: (txUrl: string | null) => void;
}) {
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [issuerStatus, setIssuerStatus] = useState<"idle" | "copied" | "failed">("idle");

  const needsTrustline = trustlineRequired && !canReceive;

  async function copy() {
    try {
      await navigator.clipboard.writeText(publicKey);
      setCopyStatus("copied");
      setTimeout(() => setCopyStatus("idle"), 2000);
    } catch {
      setCopyStatus("failed");
    }
  }

  async function copyIssuer() {
    if (!issuer) return;
    try {
      await navigator.clipboard.writeText(issuer);
      setIssuerStatus("copied");
      setTimeout(() => setIssuerStatus("idle"), 2000);
    } catch {
      setIssuerStatus("failed");
    }
  }

  return (
    <Card>
      <h2 className="font-display text-headline-md">Your HeyPay deposit address</h2>

      {needsTrustline ? (
        // Showing the address before the trustline exists invites a deposit the
        // network will reject, so gate it behind the one-time setup.
        <div className="mt-stack-md rounded-lg bg-surface-container p-stack-md">
          <TurnOnAsset asset={asset} on={false} onTurnedOn={onTrustlineEstablished} />
        </div>
      ) : (
        <>
          <div
            role="img"
            aria-label={`QR code for your ${asset} deposit address`}
            className="mx-auto mt-stack-md w-48 rounded-xl border border-outline-variant p-stack-md [&_svg]:h-full [&_svg]:w-full"
            dangerouslySetInnerHTML={{ __html: qrSvg }}
          />
          <div className="mt-stack-md flex items-center gap-stack-sm rounded-lg bg-surface-container-low px-stack-md py-stack-sm">
            <code className="min-w-0 flex-1 select-all break-all font-mono text-[11px] leading-relaxed text-on-surface sm:text-xs">
              {publicKey}
            </code>
            <button
              type="button"
              onClick={copy}
              aria-label="Copy deposit address"
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container-high"
            >
              <Icon name={copyStatus === "copied" ? "check" : "content_copy"} />
            </button>
          </div>
          <p
            aria-live="polite"
            className={`mt-1 min-h-5 text-body-sm ${
              copyStatus === "failed" ? "text-error" : "text-primary-ink"
            }`}
          >
            {copyStatus === "copied"
              ? "Address copied"
              : copyStatus === "failed"
                ? "Couldn't copy. Select the address above to copy it."
                : ""}
          </p>
          <p className="text-body-sm text-on-surface-variant">
            Waiting for your money. This page updates by itself.
          </p>
          <div className="mt-stack-md flex items-start gap-stack-sm rounded-lg bg-surface-container p-stack-md text-body-sm text-on-surface-variant">
            <Icon name="info" className="text-primary-ink" />
            <span>
              Send only {asset} on the Stellar network. No memo is required.{" "}
              {asset === "XLM"
                ? "Send at least 1 XLM to activate your account."
                : "Keep a little XLM in the wallet to cover network fees."}
            </span>
          </div>
          {trustlineRequired && (
            <div className="mt-stack-md">
              <TurnOnAsset asset={asset} on txUrl={trustlineTxUrl} />
            </div>
          )}
        </>
      )}

      {issuer && (
        <details className="mt-stack-md rounded-lg bg-surface-container p-stack-md">
          <summary className="cursor-pointer font-display text-body-sm font-medium text-on-surface">
            Check that it is the right {asset}
          </summary>
          <p className="mt-stack-sm text-body-sm text-on-surface-variant">
            Accepted {asset} issuer — a {asset} token from any other issuer is a different asset and
            will be rejected:
          </p>
          <div className="mt-1 flex items-center gap-stack-sm">
            <code className="min-w-0 flex-1 select-all break-all font-mono text-xs leading-relaxed">
              {issuer}
            </code>
            <button
              type="button"
              onClick={copyIssuer}
              aria-label="Copy asset issuer"
              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-on-surface-variant hover:bg-surface-container-high"
            >
              <Icon name={issuerStatus === "copied" ? "check" : "content_copy"} />
            </button>
          </div>
          <p
            aria-live="polite"
            className={`mt-1 min-h-5 text-body-sm ${
              issuerStatus === "failed" ? "text-error" : "text-primary-ink"
            }`}
          >
            {issuerStatus === "copied"
              ? "Issuer copied"
              : issuerStatus === "failed"
                ? "Couldn't copy. Select the issuer above to copy it."
                : ""}
          </p>
        </details>
      )}
    </Card>
  );
}
