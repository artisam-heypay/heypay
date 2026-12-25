import { route, json } from "@/lib/http";
import { requireApiKey } from "@/server/merchant/api-keys";
import { getApiCheckout } from "@/server/merchant/checkouts";

export const GET = route(async (req, ctx) =>
  json(await getApiCheckout(await requireApiKey(req), ctx.params.id!)),
);
