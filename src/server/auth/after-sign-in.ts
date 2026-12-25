// src/server/auth/after-sign-in.ts
import "server-only";
import { cookies } from "next/headers";
import type { Role } from "@/generated/prisma/client";
import { dashboardPath, isPayLink, PAY_LINK_COOKIE } from "@/lib/auth-redirect";

/**
 * Where someone goes once signed in: back to the store's payment link that sent
 * them to sign in (kept by proxy.ts), or else their dashboard.
 */
export async function afterSignInPath(role: Role): Promise<string> {
  const store = await cookies();
  const link = store.get(PAY_LINK_COOKIE)?.value;
  if (link === undefined) return dashboardPath(role);
  store.delete(PAY_LINK_COOKIE);
  return role === "PAYER" && isPayLink(link) ? link : dashboardPath(role);
}
