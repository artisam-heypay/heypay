import { route, json, parseBody } from "@/lib/http";
import { requireApiKey } from "@/server/merchant/api-keys";
import { createCheckout, createCheckoutSchema } from "@/server/merchant/checkouts";

export const POST = route(async (req) => {
  const caller = await requireApiKey(req);
  const body = await parseBody(req, createCheckoutSchema);
  const { checkout, created } = await createCheckout(
    caller,
    body,
    req.headers.get("idempotency-key"),
  );
  return json(checkout, created ? 201 : 200);
});
