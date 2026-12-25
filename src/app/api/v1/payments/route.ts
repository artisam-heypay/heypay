import { route, json, parseQuery } from "@/lib/http";
import { requireApiKey } from "@/server/merchant/api-keys";
import { apiPaymentsQuery, listApiPayments } from "@/server/merchant/api-payments";

export const GET = route(async (req) => {
  const caller = await requireApiKey(req);
  return json(await listApiPayments(caller, parseQuery(req, apiPaymentsQuery)));
});
