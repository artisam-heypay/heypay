"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/ui";
import { formatDayTime } from "@/lib/dates";

const REFRESH_MS = 10_000;

/**
 * Keeps a shop's dashboard or sales list up to date while the tab is open,
 * and offers a manual Refresh button so the owner never has to reload the browser.
 */
export function LiveRefresh() {
  const router = useRouter();
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setUpdatedAt(formatDayTime(new Date()));
    const id = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      router.refresh();
      setUpdatedAt(formatDayTime(new Date()));
    }, REFRESH_MS);
    return () => clearInterval(id);
  }, [router]);

  function refreshNow() {
    setRefreshing(true);
    router.refresh();
    setUpdatedAt(formatDayTime(new Date()));
    setTimeout(() => setRefreshing(false), 600);
  }

  return (
    <div className="flex items-center gap-stack-sm">
      {updatedAt && (
        <span className="hidden text-body-sm text-on-surface-variant sm:inline">
          Updated {updatedAt}
        </span>
      )}
      <button
        type="button"
        onClick={refreshNow}
        aria-label="Refresh payments"
        className="inline-flex min-h-11 items-center gap-1 rounded-full border border-outline-variant bg-surface-container-lowest px-stack-md py-1.5 text-body-sm font-medium text-on-surface hover:bg-surface-container-high"
      >
        <Icon name="sync" className={refreshing ? "animate-spin text-lg" : "text-lg"} />
        <span>Refresh</span>
      </button>
    </div>
  );
}
