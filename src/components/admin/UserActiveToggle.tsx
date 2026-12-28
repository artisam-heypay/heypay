"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/admin/ConfirmDialog";

export function UserActiveToggle({
  id,
  isActive,
  username,
}: {
  id: string;
  isActive: boolean;
  username: string;
}) {
  const router = useRouter();
  const [active, setActive] = useState(isActive);
  const [confirmDeactivate, setConfirmDeactivate] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function toggle() {
    setError(null);
    start(async () => {
      const res = await fetch(`/api/admin/users/${id}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !active }),
      }).catch(() => null);
      if (!res) {
        setError("No connection. Check the status before you try again.");
        setConfirmDeactivate(false);
        return;
      }
      if (!res.ok) {
        const refused = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        setError(refused?.error?.message ?? "Update failed");
        setConfirmDeactivate(false);
        return;
      }
      const body = await res.json();
      setActive(body.isActive);
      setConfirmDeactivate(false);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-stack-sm">
      <button
        type="button"
        onClick={() => (active ? setConfirmDeactivate(true) : toggle())}
        disabled={pending}
        aria-label={`${active ? "Deactivate" : "Activate"} ${username}`}
        className={`inline-flex min-h-11 items-center whitespace-nowrap rounded-lg border px-stack-md py-2 text-label-md uppercase disabled:opacity-50 ${
          active
            ? "border-error/40 bg-error/5 text-error hover:bg-error/15"
            : "border-primary-ink/40 bg-primary/5 text-primary-ink hover:bg-primary/15"
        }`}
      >
        {active ? "Deactivate" : "Activate"}
      </button>
      {error ? (
        <span className="text-body-sm text-error" role="alert">
          {error}
        </span>
      ) : null}
      <ConfirmDialog
        open={confirmDeactivate}
        tone="error"
        pending={pending}
        title={`Deactivate ${username}?`}
        body="They won't be able to sign in until you activate them again."
        confirmLabel="Deactivate user"
        onCancel={() => setConfirmDeactivate(false)}
        onConfirm={toggle}
      />
    </div>
  );
}
