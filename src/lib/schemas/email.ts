import { z } from "zod";

/**
 * An email address as HeyPay stores and compares it: trimmed and in lowercase.
 * Sign-up and the invite list both use it, so an address that can be invited is
 * one that can sign up.
 */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email("Enter a valid email address")
  .max(254);

/** The addresses in a list someone typed or pasted, each once, and the entries that are not one. */
export function readEmails(list: string): { emails: string[]; invalid: string[] } {
  const emails = new Set<string>();
  const invalid: string[] = [];
  for (const entry of list.split(/[\s,;]+/).filter(Boolean)) {
    const email = emailSchema.safeParse(entry);
    if (email.success) emails.add(email.data);
    else invalid.push(entry);
  }
  return { emails: [...emails], invalid };
}
