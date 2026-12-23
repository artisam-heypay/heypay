import { z } from "zod";
import { dec } from "@/lib/money";

/** A peso amount in a request body, as a string or a number, read as a Decimal. */
export const phpAmountSchema = z
  .union([z.string(), z.number()])
  .refine((v) => {
    if (typeof v === "string") {
      const trimmed = v.trim();
      if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed)) return false;
    } else if (!Number.isFinite(v) || v <= 0) {
      return false;
    }
    try {
      const d = dec(v);
      return d.isFinite() && d.greaterThan(0) && d.decimalPlaces() <= 2 && d.lte("1000000000");
    } catch {
      return false;
    }
  }, "amount must be a positive peso amount with at most 2 decimal places")
  .transform((v) => dec(typeof v === "string" ? v.trim() : v));
