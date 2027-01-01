// src/lib/client/money-request.ts
//
// For the requests that move money. When one of them gets no proper answer, the
// server may still have done it, so that is never shown as a failure: the screen
// asks again under the same id, or follows what the server has recorded.

type ErrorBody = {
  error?: { code?: string; message?: string; details?: { reason?: string } };
} | null;

export type MoneyReply<T> =
  | { outcome: "done"; body: T }
  /** HeyPay answered no. `reason` names why, when the refusal is about this request. */
  | { outcome: "refused"; code?: string; message: string; reason?: string }
  /** No answer, or one HeyPay did not write: it may have gone through. */
  | { outcome: "unknown" };

/** Whether an error response leaves open if the server did what it was asked. */
export function outcomeUnknown(status: number, body: unknown): boolean {
  return status >= 500 || typeof (body as ErrorBody)?.error?.message !== "string";
}

export async function postMoneyRequest<T>(path: string, request: unknown): Promise<MoneyReply<T>> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    });
    const body: unknown = await res.json();
    if (res.ok) return { outcome: "done", body: body as T };
    if (outcomeUnknown(res.status, body)) return { outcome: "unknown" };
    const { code, message, details } = (body as NonNullable<ErrorBody>).error!;
    return { outcome: "refused", code, message: message!, reason: details?.reason };
  } catch {
    return { outcome: "unknown" };
  }
}

/** Names one confirmed request, so that the server does it once however often it is asked. */
export function makeRequestId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // Browsers leave randomUUID out on pages that are not served over HTTPS.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}
