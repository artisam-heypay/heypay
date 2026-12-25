"use client";
import { useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/admin/ConfirmDialog";

const TO_MERCHANT = {
  role: "MERCHANT",
  label: "Make merchant",
  body: "They will run a shop here instead of paying with crypto. Ask them first. Cancel if they sent money to this account's wallet or gave its address to anyone: once they start a shop, they cannot use money that arrives there.",
} as const;
const TO_PAYER = {
  role: "PAYER",
  label: "Make payer",
  body: "They will pay shops with crypto instead of running a shop here.",
} as const;

/** Puts right an account whose owner signed up as the wrong kind. Only for one nobody has used. */
export function UserRoleControl({
  id,
  role,
  username,
}: {
  id: string;
  role: "PAYER" | "MERCHANT";
  username: string;
}) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const to = role === "PAYER" ? TO_MERCHANT : TO_PAYER;

  function change() {
    setError(null);
    start(async () => {
      const res = await fetch(`/api/admin/users/${id}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: to.role }),
      }).catch(() => null);
      if (res?.ok) {
        router.refresh();
      } else {
        const refused = (await res?.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setError(refused?.error?.message ?? "Update failed");
      }
      setAsking(false);
    });
  }

  return (
    <div className="flex items-center gap-stack-sm">
      <button
        type="button"
        onClick={() => setAsking(true)}
        aria-label={`${to.label}: ${username}`}
        className="shrink-0 rounded-lg bg-primary/10 px-stack-md py-2 text-label-md uppercase text-primary hover:bg-primary/20"
      >
        {to.label}
      </button>
      {error ? (
        <span className="text-body-sm text-error" role="alert">
          {error}
        </span>
      ) : null}
      {asking
        ? createPortal(
            <ConfirmDialog
              open
              title={`${to.label}: ${username}`}
              body={to.body}
              confirmLabel={to.label}
              pending={pending}
              onCancel={() => setAsking(false)}
              onConfirm={change}
            />,
            document.body,
          )
        : null}
    </div>
  );
}
