import { route, json } from "@/lib/http";
import { requireApiKey } from "@/server/merchant/api-keys";
import { getApiPayment } from "@/server/merchant/api-payments";

export const GET = route(async (req, ctx) =>
  json(await getApiPayment(await requireApiKey(req), ctx.params.id!)),
);
