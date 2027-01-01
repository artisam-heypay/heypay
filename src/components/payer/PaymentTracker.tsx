"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { PAYMENT_STEPS, stepState } from "@/lib/payment-steps";
import { bankRefusedPayout } from "@/lib/payment-status";
import type { PaymentStatus } from "@/generated/prisma/client";
import { Icon, Notice } from "@/components/ui";
import { EscrowRefundPanel, type EscrowRefund } from "./EscrowRefundPanel";
import { ProcessingOverlay } from "./ProcessingOverlay";

/** What the overlay shows about the payment it follows. */
export type TrackedPayment = {
  paymentId: string;
  merchantName: string;
  amountPhpDisplay: string;
};

type Tracking = TrackedPayment & {
  status: PaymentStatus;
  /**
   * Why the payment could not be confirmed, as the confirm screen told the payer.
   * The server's failure reason is for admins, so the status poll leaves this be.
   */
  failureReason: string | null;
  /** The shop's bank refused the payout. Read from the status poll. */
  bankRefused?: boolean;
  /** False until the payment is confirmed; nothing to poll before that. */
  following: boolean;
  /**
   * True when the confirm reply was lost in transit and we are polling to find out
   * whether the server took the payment before letting the payer try again.
   */
  reconnecting?: boolean;
  minimized: boolean;
  /**
   * Set once the escrow's deadline has passed with the payment still open: what
   * the payer can do about the crypto held there, and which asset it is.
   */
  escrow?: { asset: string; state: EscrowRefund } | null;
};

type FollowOptions = {
  reconnecting?: boolean;
  /** Called if polling proves the server never took the payment (still QUOTED). */
  onStillQuoted?: () => void;
};

type PaymentTracker = {
  /** Shows the overlay for a payment that is being confirmed. */
  show(payment: TrackedPayment): void;
  /** The payment was confirmed (or may have been): follow its status until it is final. */
  follow(status: PaymentStatus, paymentId?: string, opts?: FollowOptions): void;
  /** The payment could not be confirmed. */
  fail(reason: string, paymentId?: string): void;
  /** Takes the overlay away: the page under it has the payer's next step. */
  hide(paymentId?: string): void;
};

const PaymentTrackerContext = createContext<PaymentTracker | null>(null);

export function usePaymentTracker(): PaymentTracker {
  const tracker = useContext(PaymentTrackerContext);
  if (!tracker) throw new Error("usePaymentTracker needs a PaymentTrackerProvider above it");
  return tracker;
}

const STORAGE_KEY = "heypay:tracked-payment";
const POLL_MS = 2000;
const MISSED_POLLS_BEFORE_NOTICE = 3;
/**
 * How long a payment has to stay unconfirmed before a confirm whose answer was lost
 * counts as never taken: the request may still be on its way, or being worked on.
 */
const STILL_QUOTED_MS = 15_000;
const TERMINAL = new Set<PaymentStatus>(["SETTLED", "FAILED", "REFUNDED", "CANCELLED"]);
// The overlay's result screens. REFUND_PENDING is not final, but it already
// tells the payer the payment failed.
const RESULT = new Set<PaymentStatus>(["SETTLED", "FAILED", "REFUND_PENDING", "REFUNDED"]);
// The crypto has left the wallet and the payout has not finished: the only time
// an escrow deadline can pass with the payment still open.
const AWAITING_PAYOUT = new Set<PaymentStatus>(["STELLAR_CONFIRMED", "PAYOUT_SUBMITTED"]);
/** How soon to ask about the escrow again when it could not be read. */
const ESCROW_RETRY_MS = 30_000;
/** Never ask about the escrow more often than this. */
const ESCROW_MIN_MS = 10_000;
/** About one Stellar ledger: the slack before asking again after the deadline. */
const ESCROW_SLACK_MS = 5_000;

/** What is kept in the tab: the payment followed, and whose payment it is. */
type Saved = Tracking & { ownerId: string };

function remember(tracking: Tracking | null, ownerId: string): void {
  try {
    if (tracking?.following) {
      const saved: Saved = { ...tracking, ownerId };
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be unavailable (private window); tracking then lasts until reload.
  }
}

/**
 * The payment this tab was following, if it was the signed-in payer's. A tab
 * outlives a log out, so another account signing in here must not pick up the
 * last one's payment: it cannot read it, and its overlay would spin forever.
 */
function recall(ownerId: string): Tracking | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const { ownerId: savedOwner, ...tracking } = JSON.parse(raw) as Saved;
    if (savedOwner === ownerId) return tracking;
    sessionStorage.removeItem(STORAGE_KEY);
    return null;
  } catch {
    return null;
  }
}

/**
 * Follows a payment from Confirm until it settles, across the payer's pages.
 * The progress overlay can be minimized to a small bar, so the payer can open
 * their history while the payment is still running; it opens again by itself
 * when the payment settles or fails.
 */
export function PaymentTrackerProvider({
  userId,
  children,
}: {
  /** The signed-in payer; a payment saved in the tab is picked up only for them. */
  userId: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [tracking, setTracking] = useState<Tracking | null>(null);
  const [restored, setRestored] = useState(false);
  const [offline, setOffline] = useState(false);
  const onStillQuotedRef = useRef<{ paymentId: string; fn: () => void } | null>(null);

  // Pick a payment back up after a full page load. Done in an effect, so the
  // first client render matches the server's.
  useEffect(() => {
    const saved = recall(userId);
    if (saved) setTracking(saved);
    setRestored(true);
  }, [userId]);

  useEffect(() => {
    if (restored) remember(tracking, userId);
  }, [tracking, restored, userId]);

  const paymentId = tracking?.following ? tracking.paymentId : null;
  const status = tracking?.status;
  const minimized = tracking?.minimized ?? false;
  const reconnecting = tracking?.reconnecting ?? false;
  const done = status !== undefined && TERMINAL.has(status);

  useEffect(() => {
    if (!paymentId || done) {
      setOffline(false);
      return;
    }
    let busy = false;
    let stopped = false;
    let missed = 0;
    let quotedSince: number | null = null;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const res = await fetch(`/api/payments/${paymentId}`);
        if (stopped) return;
        // Not this payer's payment, or gone: there is nothing to follow.
        if (res.status === 403 || res.status === 404) {
          setTracking((t) => (t?.paymentId === paymentId ? null : t));
          return;
        }
        if (!res.ok) {
          missed += 1;
          if (missed >= MISSED_POLLS_BEFORE_NOTICE) setOffline(true);
          return;
        }
        missed = 0;
        setOffline(false);
        const { payment } = (await res.json()) as {
          payment: { status: PaymentStatus; failureReason?: string | null };
        };
        if (payment.status === "QUOTED") {
          quotedSince ??= Date.now();
          if (Date.now() - quotedSince < STILL_QUOTED_MS) return;
          // The dropped confirm never reached the server: back to Confirm.
          setTracking((t) => (t?.paymentId === paymentId ? null : t));
          if (onStillQuotedRef.current?.paymentId === paymentId) {
            const fn = onStillQuotedRef.current.fn;
            onStillQuotedRef.current = null;
            fn();
          }
          return;
        }
        setTracking((t) =>
          t?.paymentId === paymentId
            ? {
                ...t,
                status: payment.status,
                reconnecting: false,
                bankRefused: bankRefusedPayout(payment.failureReason),
                // A result is worth the full screen again.
                minimized: RESULT.has(payment.status) ? false : t.minimized,
              }
            : t,
        );
      } catch {
        missed += 1;
        if (!stopped && missed >= MISSED_POLLS_BEFORE_NOTICE) setOffline(true);
      } finally {
        busy = false;
      }
    };
    void tick();
    const id = setInterval(tick, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(id);
    };
  }, [paymentId, done]);

  // Reading the escrow asks the Soroban RPC, so it is not part of the status poll
  // above. Ask once the payout is under way, then again when the deadline is due.
  // When it has passed, either the payer can take the crypto back (the overlay
  // opens and offers it) or the bank transfer is still in progress and cannot be
  // stopped (the overlay says so, and keeps asking for its result).
  const awaitingPayout = status !== undefined && AWAITING_PAYOUT.has(status);
  // A payment cancelled at the deadline waits in REFUND_PENDING for the payer to
  // take the crypto back, so the escrow is watched there too. Keyed by status, so
  // a move between the two asks again at once.
  const escrowWatch = awaitingPayout || status === "REFUND_PENDING" ? status : null;
  useEffect(() => {
    if (!paymentId || !escrowWatch) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      let again: number | null = ESCROW_RETRY_MS;
      try {
        const res = await fetch(`/api/payments/${paymentId}?escrow=1`);
        if (stopped) return;
        if (res.ok) {
          const { payment } = (await res.json()) as {
            payment: { asset: string; escrowed?: boolean; escrowRefund?: EscrowRefund | null };
          };
          const refund = payment.escrowRefund ?? null;
          const pastDeadline = refund !== null && (refund.available || refund.waitingOnPayout);
          setTracking((t) =>
            t?.paymentId === paymentId
              ? {
                  ...t,
                  escrow: pastDeadline ? { asset: payment.asset, state: refund } : null,
                  // A refund the payer can take is worth the full screen.
                  minimized: refund?.available ? false : t.minimized,
                }
              : t,
          );
          if (!payment.escrowed || refund?.available) {
            again = null; // nothing held in the escrow, or nothing more to wait for
          } else if (refund && !refund.waitingOnPayout) {
            again = refund.secondsUntilAvailable * 1000 + ESCROW_SLACK_MS;
          }
        }
      } catch {
        // transient: ask again later
      }
      if (!stopped && again !== null) timer = setTimeout(ask, Math.max(again, ESCROW_MIN_MS));
    };
    void ask();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [paymentId, escrowWatch]);

  // While minimized the payer is on another page, e.g. their history; keep its
  // server-rendered rows in step with the payment.
  useEffect(() => {
    if (minimized && status) router.refresh();
  }, [minimized, status, router]);

  const tracker = useMemo<PaymentTracker>(
    () => ({
      show: (payment) => {
        onStillQuotedRef.current = null;
        setOffline(false);
        setTracking({
          ...payment,
          status: "AUTHORIZED",
          failureReason: null,
          following: false,
          reconnecting: false,
          minimized: false,
        });
      },
      follow: (next, pid, opts) => {
        if (opts?.onStillQuoted && pid) {
          onStillQuotedRef.current = { paymentId: pid, fn: opts.onStillQuoted };
        }
        setTracking((t) => {
          if (!t || (pid && t.paymentId !== pid)) return t;
          return {
            ...t,
            status: next,
            following: true,
            reconnecting: Boolean(opts?.reconnecting),
          };
        });
      },
      fail: (reason, pid) =>
        setTracking((t) => {
          if (!t || (pid && t.paymentId !== pid)) return t;
          return {
            ...t,
            status: "FAILED",
            failureReason: reason,
            reconnecting: false,
            minimized: false,
          };
        }),
      hide: (pid) =>
        setTracking((t) => {
          if (!t || (pid && t.paymentId !== pid)) return null;
          return null;
        }),
    }),
    [],
  );

  const minimize = useCallback(() => {
    setTracking((t) => (t ? { ...t, minimized: true } : t));
    // The confirm page behind the overlay has nothing left to do.
    if (pathname.startsWith("/payer/pay/")) router.push("/payer/transactions");
  }, [pathname, router]);

  const dismiss = useCallback(() => {
    setTracking(null);
    router.refresh();
  }, [router]);

  const escrow = escrowWatch ? (tracking?.escrow ?? null) : null;
  // Refundable while the payout is still open: the payment looks stopped, not failed.
  const expired = Boolean(escrow?.state.available) && awaitingPayout;

  const connectionNotice = reconnecting ? (
    <Notice tone="error">
      We lost the connection. We&apos;re checking your payment, so don&apos;t pay again yet.
    </Notice>
  ) : offline ? (
    <Notice tone="error">No connection. Your payment keeps going.</Notice>
  ) : null;

  return (
    <PaymentTrackerContext.Provider value={tracker}>
      {children}
      {tracking &&
        (tracking.minimized ? (
          <MinimizedPayment
            status={tracking.status}
            merchantName={tracking.merchantName}
            amountPhpDisplay={tracking.amountPhpDisplay}
            refundable={expired}
            onExpand={() => setTracking((t) => (t ? { ...t, minimized: false } : t))}
          />
        ) : (
          <ProcessingOverlay
            status={tracking.status}
            merchantName={tracking.merchantName}
            amountPhpDisplay={tracking.amountPhpDisplay}
            failureReason={tracking.failureReason}
            bankRefused={tracking.bankRefused}
            onMinimize={minimize}
            onDismiss={dismiss}
            expired={expired}
            notice={
              escrow ? (
                <EscrowRefundPanel
                  paymentId={tracking.paymentId}
                  asset={escrow.asset}
                  state={escrow.state}
                  onRefunded={() =>
                    // Show the refund at once; the status poll confirms it.
                    setTracking((t) => (t ? { ...t, escrow: null, status: "REFUND_PENDING" } : t))
                  }
                />
              ) : (
                connectionNotice
              )
            }
          />
        ))}
    </PaymentTrackerContext.Provider>
  );
}

/** The minimized overlay: a bar above the page that opens the progress again. */
function MinimizedPayment({
  status,
  merchantName,
  amountPhpDisplay,
  refundable,
  onExpand,
}: {
  status: PaymentStatus;
  merchantName: string;
  amountPhpDisplay: string;
  /** The escrow's deadline has passed: the payer can take their crypto back. */
  refundable: boolean;
  onExpand: () => void;
}) {
  const step = PAYMENT_STEPS.find((s) => stepState(s.key, status) === "active");
  return (
    <button
      type="button"
      onClick={onExpand}
      aria-label="Show payment progress"
      className="fixed inset-x-margin-mobile bottom-20 z-40 flex min-h-11 items-center gap-stack-sm rounded-2xl bg-surface-container-lowest p-stack-md text-left shadow-xl ring-1 ring-outline-variant lg:inset-x-auto lg:bottom-6 lg:right-6 lg:w-80"
    >
      {refundable ? (
        <Icon name="schedule" className="shrink-0 text-error" />
      ) : (
        <span className="h-6 w-6 shrink-0 animate-spin rounded-full border-2 border-surface-container-high border-t-primary" />
      )}
      <span className="min-w-0 flex-1" aria-live="polite">
        <span className="block truncate font-display text-body-md font-bold">
          {amountPhpDisplay} to {merchantName}
        </span>
        <span className="block truncate text-body-sm text-on-surface-variant">
          {refundable
            ? "Not completed in time. Tap to refund."
            : (step?.label ?? "Processing payment…")}
        </span>
      </span>
      <Icon name="open_in_full" className="shrink-0 text-on-surface-variant" />
    </button>
  );
}
