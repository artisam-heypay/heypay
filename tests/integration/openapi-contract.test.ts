import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import Ajv2020, { type AnySchemaObject, type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  ApiMode,
  PaymentStatus as PrismaPaymentStatus,
  type PaymentStatus,
} from "@/generated/prisma/client";
import { db } from "@/server/db";
import { newPaymentReference } from "@/server/payments/reference";
import { makeMerchant, makePayer, resetDb } from "../helpers/db";
import { qrphFixture } from "../helpers/qrph";

const { redis } = vi.hoisted(() => ({ redis: { current: null as unknown } }));
vi.mock("@/server/redis", async () => {
  const { makeFakeRedis } = await import("../helpers/fake-redis");
  redis.current = makeFakeRedis();
  return { redis: redis.current };
});

import { POST as postCheckout } from "@/app/api/v1/checkouts/route";
import { GET as getCheckout } from "@/app/api/v1/checkouts/[id]/route";
import { GET as listPayments } from "@/app/api/v1/payments/route";
import { GET as getPayment } from "@/app/api/v1/payments/[id]/route";
import { createApiKey, revokeApiKey } from "@/server/merchant/api-keys";
import {
  API_PAYMENT_STATUSES,
  apiPaymentStatus,
  type ApiPaymentStatus,
} from "@/server/merchant/api-payments";
import type { CheckoutStatus } from "@/server/merchant/checkouts";
import { newEventId } from "@/server/webhooks/outbox";
import { buildWebhookBody, EVENT_NAMES } from "@/server/webhooks/payload";
import { signWebhook } from "@/server/webhooks/sign";

type SchemaObj = AnySchemaObject;
type ParameterObj = { name: string; in: string; schema: SchemaObj };
type ResponseObj = { $ref?: string; content?: Record<string, { schema: SchemaObj }> };
type OperationObj = {
  parameters?: Array<ParameterObj | { $ref: string }>;
  requestBody?: { content?: Record<string, { schema: SchemaObj }> };
  responses: Record<string, ResponseObj>;
};
type OpenApiSpec = {
  paths: Record<string, Record<string, OperationObj>>;
  webhooks: Record<string, Record<string, OperationObj>>;
  components: {
    parameters: Record<string, ParameterObj>;
    responses: Record<string, ResponseObj>;
    schemas: Record<string, SchemaObj>;
  };
};

const ROOT = process.cwd();
const SPEC = parseYaml(readFileSync(resolve(ROOT, "public/openapi.yaml"), "utf8")) as OpenApiSpec;
const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
const QRPH = qrphFixture();
const BASE = "http://localhost:3000";
const ORDER = { amountPhp: "120.00", orderRef: "order-12" };

function buildAjv(spec: OpenApiSpec): Ajv2020 {
  // OpenAPI 3.1 uses union types like ["object", "null"] and allOf overrides without repeating type.
  const compiler = new Ajv2020({
    allErrors: true,
    strict: true,
    strictTypes: false,
    allowUnionTypes: true,
  });
  addFormats(compiler);
  for (const [name, schema] of Object.entries(spec.components.schemas)) {
    compiler.addSchema(schema, `#/components/schemas/${name}`);
  }
  return compiler;
}

const ajv = buildAjv(SPEC);

function validatorFor(schema: SchemaObj, compiler: Ajv2020 = ajv): ValidateFunction {
  if (typeof schema.$ref === "string") {
    const fn = compiler.getSchema(schema.$ref);
    if (!fn) throw new Error(`Missing schema ${schema.$ref}`);
    return fn;
  }
  return compiler.compile(schema);
}

function responseSchema(path: string, method: string, status: number): SchemaObj {
  const raw = SPEC.paths[path]?.[method.toLowerCase()]?.responses[String(status)];
  if (!raw) throw new Error(`Spec missing ${method.toUpperCase()} ${path} ${status}`);
  const resolved = raw.$ref
    ? SPEC.components.responses[raw.$ref.replace("#/components/responses/", "")]
    : raw;
  const schema = resolved?.content?.["application/json"]?.schema;
  if (!schema) throw new Error(`Spec missing JSON schema for ${method} ${path} ${status}`);
  return schema;
}

function expectValid(schema: SchemaObj, data: unknown, label: string, compiler: Ajv2020 = ajv) {
  const validate = validatorFor(schema, compiler);
  if (!validate(data)) {
    throw new Error(`${label} failed schema validation: ${compiler.errorsText(validate.errors)}`);
  }
}

function expectResponseValid(path: string, method: string, status: number, body: unknown) {
  expectValid(
    responseSchema(path, method, status),
    body,
    `${method.toUpperCase()} ${path} ${status}`,
  );
}

function paramSchema(path: string, method: string, name: string): SchemaObj {
  const found = (SPEC.paths[path]?.[method.toLowerCase()]?.parameters ?? []).find(
    (p): p is ParameterObj => "name" in p && p.name === name,
  );
  if (!found) throw new Error(`Spec missing parameter ${name} on ${method} ${path}`);
  return found.schema;
}

const ctx = (id?: string) => ({ params: Promise.resolve(id ? { id } : {}) }) as never;

const apiReq = (
  key: string | null,
  path: string,
  opts?: { method?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> },
) => {
  const hasBody = opts?.rawBody !== undefined || opts?.body !== undefined;
  const method = opts?.method ?? (hasBody ? "POST" : "GET");
  const body = opts?.rawBody ?? (opts?.body !== undefined ? JSON.stringify(opts.body) : undefined);
  return new NextRequest(`${BASE}${path}`, {
    method,
    headers: {
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      ...(hasBody ? { "content-type": "application/json" } : {}),
      ...opts?.headers,
    },
    ...(body !== undefined ? { body } : {}),
  });
};

async function makeShop(status: "ACTIVE" | "PENDING_REVIEW" | "SUSPENDED" = "ACTIVE") {
  const { user, merchant } = await makeMerchant({ status });
  await db.merchant.update({ where: { id: merchant.id }, data: { qrphRaw: QRPH } });
  const live = await createApiKey(merchant.id, "LIVE");
  const test = await createApiKey(merchant.id, "TEST");
  return { user, merchant, live: live.key, liveId: live.id, test: test.key };
}

async function callPostCheckout(
  key: string | null,
  body: unknown = ORDER,
  headers?: Record<string, string>,
) {
  const res = await postCheckout(apiReq(key, "/api/v1/checkouts", { body, headers }), ctx());
  return { status: res.status, body: await res.json() };
}

const callGetCheckout = async (key: string | null, id: string) => {
  const res = await getCheckout(apiReq(key, `/api/v1/checkouts/${id}`), ctx(id));
  return { status: res.status, body: await res.json() };
};

const callListPayments = async (key: string | null, query = "") => {
  const res = await listPayments(apiReq(key, `/api/v1/payments${query}`), ctx());
  return { status: res.status, body: await res.json() };
};

const callGetPayment = async (key: string | null, id: string) => {
  const res = await getPayment(apiReq(key, `/api/v1/payments/${id}`), ctx(id));
  return { status: res.status, body: await res.json() };
};

type PaymentOpts = {
  checkoutId?: string | null;
  status: PaymentStatus;
  events?: PaymentStatus[];
  escrow?: { deposit?: string; release?: string; refund?: string } | null;
  settledAt?: Date | null;
};

async function createPayment(merchantId: string, opts: PaymentOpts) {
  const { user } = await makePayer();
  const payment = await db.payment.create({
    data: {
      reference: newPaymentReference(),
      payerId: user.id,
      merchantId,
      checkoutId: opts.checkoutId ?? null,
      amountPhp: "120.00",
      quotedRate: "12.00000000",
      amountAsset: "10.0000000",
      status: opts.status,
      escrowJobId: opts.escrow ? randomBytes(32).toString("hex") : null,
      stellarTxHash: opts.escrow?.deposit ?? null,
      escrowReleaseTxHash: opts.escrow?.release ?? null,
      refundTxHash: opts.escrow?.refund ?? null,
      settledAt: opts.settledAt ?? null,
    },
  });
  for (const toStatus of opts.events ?? []) {
    await db.paymentEvent.create({ data: { paymentId: payment.id, toStatus } });
  }
  return payment;
}

function findRouteFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return findRouteFiles(full);
    return entry.name === "route.ts" ? [full] : [];
  });
}

beforeEach(async () => {
  await resetDb();
  (redis.current as { _reset(): void })._reset();
});

afterEach(() => vi.unstubAllEnvs());

describe("OpenAPI surface and enums", () => {
  it("lists the same methods and paths as src/app/api/v1 in both directions", async () => {
    const v1Root = resolve(ROOT, "src/app/api/v1");
    const handlerRoutes: string[] = [];
    for (const file of findRouteFiles(v1Root)) {
      const seg = relative(v1Root, file)
        .replace(/\\/g, "/")
        .replace(/(?:^|\/)route\.ts$/, "")
        .replace(/\[([^\]]+)\]/g, "{$1}");
      const apiPath = seg ? `/v1/${seg}` : "/v1";
      const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
      for (const method of HTTP_METHODS) {
        if (typeof mod[method] === "function") handlerRoutes.push(`${method} ${apiPath}`);
      }
    }

    const specRoutes = Object.entries(SPEC.paths).flatMap(([path, ops]) =>
      Object.keys(ops)
        .map((m) => m.toUpperCase())
        .filter((m) => (HTTP_METHODS as readonly string[]).includes(m))
        .map((m) => `${m} ${path}`),
    );

    expect(handlerRoutes.sort()).toEqual(specRoutes.sort());
    expect(Object.keys(SPEC.webhooks).sort()).toEqual(Object.values(EVENT_NAMES).sort());
  });

  it("matches CheckoutStatus, PaymentStatus, and Mode enums in both directions", () => {
    const codeCheckoutStatuses = Object.keys({
      OPEN: true,
      PROCESSING: true,
      PAID: true,
      REFUNDED: true,
      FAILED: true,
      EXPIRED: true,
    } satisfies Record<CheckoutStatus, true>);
    const codePaymentStatuses = Object.keys({
      PROCESSING: true,
      PAID: true,
      REFUNDED: true,
      FAILED: true,
    } satisfies Record<ApiPaymentStatus, true>);
    const mappedPaymentStatuses = [
      ...new Set(Object.values(PrismaPaymentStatus).map(apiPaymentStatus)),
    ];

    const specCheckoutStatuses = [...(SPEC.components.schemas.CheckoutStatus!.enum as string[])];
    const specPaymentStatuses = [...(SPEC.components.schemas.PaymentStatus!.enum as string[])];
    const specModes = [...(SPEC.components.schemas.Mode!.enum as string[])];

    expect(specCheckoutStatuses.sort()).toEqual(codeCheckoutStatuses.sort());
    expect(specPaymentStatuses.sort()).toEqual([...API_PAYMENT_STATUSES].sort());
    expect(codePaymentStatuses.sort()).toEqual([...API_PAYMENT_STATUSES].sort());
    expect(mappedPaymentStatuses.sort()).toEqual(specPaymentStatuses.sort());
    expect(specModes.sort()).toEqual(Object.values(ApiMode).sort());
  });
});

describe("POST /v1/checkouts", () => {
  it("matches Checkout for 201 and 200 Idempotency-Key replay", async () => {
    const { live, test } = await makeShop();
    const idem = { "idempotency-key": "idem-order-12" };

    const created = await callPostCheckout(live, ORDER, idem);
    expect(created.status).toBe(201);
    expectResponseValid("/v1/checkouts", "post", 201, created.body);

    const replay = await callPostCheckout(live, ORDER, idem);
    expect(replay.status).toBe(200);
    expect(replay.body.id).toBe(created.body.id);
    expectResponseValid("/v1/checkouts", "post", 200, replay.body);

    const testCreated = await callPostCheckout(test, ORDER);
    expect(testCreated.status).toBe(201);
    expectResponseValid("/v1/checkouts", "post", 201, testCreated.body);
  });

  it.each([
    ["zero amount", { amountPhp: "0", orderRef: "o1" }],
    ["negative amount", { amountPhp: "-5", orderRef: "o1" }],
    ["too many decimals", { amountPhp: "1.234", orderRef: "o1" }],
    ["non-numeric amount", { amountPhp: "abc", orderRef: "o1" }],
    ["missing orderRef", { amountPhp: "20.00" }],
  ])("matches Error for 400 on %s", async (_name, body) => {
    const { live } = await makeShop();
    const res = await callPostCheckout(live, body);
    expect(res.status).toBe(400);
    expectResponseValid("/v1/checkouts", "post", 400, res.body);
  });

  it("matches Error for 400 on bad JSON and over the pilot limit", async () => {
    const { live } = await makeShop();
    const raw = await postCheckout(
      apiReq(live, "/api/v1/checkouts", { method: "POST", rawBody: "{bad json" }),
      ctx(),
    );
    expect(raw.status).toBe(400);
    expectResponseValid("/v1/checkouts", "post", 400, await raw.json());

    vi.stubEnv("PILOT_MAX_PAYMENT_PHP", "250");
    const over = await callPostCheckout(live, { amountPhp: "250.01", orderRef: "o1" });
    expect(over.status).toBe(400);
    expectResponseValid("/v1/checkouts", "post", 400, over.body);
  });

  it("matches Error for 401 with no key and with a revoked key", async () => {
    const { merchant, live, liveId } = await makeShop();
    const missing = await callPostCheckout(null);
    expect(missing.status).toBe(401);
    expectResponseValid("/v1/checkouts", "post", 401, missing.body);

    await revokeApiKey(merchant.id, liveId);
    const revoked = await callPostCheckout(live);
    expect(revoked.status).toBe(401);
    expectResponseValid("/v1/checkouts", "post", 401, revoked.body);
  });

  it("matches Error for 403 when the shop owner cannot use the API", async () => {
    const { user, live } = await makeShop();
    await db.user.update({ where: { id: user.id }, data: { isActive: false } });
    const res = await callPostCheckout(live);
    expect(res.status).toBe(403);
    expectResponseValid("/v1/checkouts", "post", 403, res.body);
  });

  it("matches Error for 409 on reused Idempotency-Key and missing QR code", async () => {
    const { merchant, live } = await makeShop();
    const idem = { "idempotency-key": "idem-conflict" };
    expect((await callPostCheckout(live, ORDER, idem)).status).toBe(201);

    const reused = await callPostCheckout(live, { ...ORDER, orderRef: "other-order" }, idem);
    expect(reused.status).toBe(409);
    expectResponseValid("/v1/checkouts", "post", 409, reused.body);

    await db.merchant.update({ where: { id: merchant.id }, data: { qrphRaw: "" } });
    const noQr = await callPostCheckout(live, ORDER);
    expect(noQr.status).toBe(409);
    expectResponseValid("/v1/checkouts", "post", 409, noQr.body);
  });

  it("matches Error for 429 after exceeding the rate limit", async () => {
    const { live } = await makeShop();
    // The key earns two requests a second back, so a slow run needs a few more than 120.
    let limited = await callPostCheckout(live);
    for (let i = 0; i < 300 && limited.status !== 429; i++) limited = await callPostCheckout(live);
    expect(limited.status).toBe(429);
    expectResponseValid("/v1/checkouts", "post", 429, limited.body);
  });
});

describe("GET /v1/checkouts/{id}", () => {
  const statusSetup: Array<[CheckoutStatus, PaymentOpts | "expired" | null]> = [
    ["OPEN", null],
    [
      "PROCESSING",
      {
        status: "PAYOUT_SUBMITTED",
        events: ["AUTHORIZED", "PAYOUT_SUBMITTED"],
        escrow: { deposit: "DEPHASH" },
      },
    ],
    [
      "PAID",
      {
        status: "SETTLED",
        events: ["AUTHORIZED", "SETTLED"],
        escrow: { deposit: "DEPHASH", release: "RELHASH" },
        settledAt: new Date(),
      },
    ],
    [
      "REFUNDED",
      {
        status: "REFUNDED",
        events: ["AUTHORIZED", "REFUND_PENDING", "REFUNDED"],
        escrow: { deposit: "DEPHASH", refund: "REFHASH" },
      },
    ],
    [
      "FAILED",
      {
        status: "FAILED",
        events: ["AUTHORIZED", "REFUND_PENDING", "FAILED"],
        escrow: { deposit: "DEPHASH" },
      },
    ],
    ["EXPIRED", "expired"],
  ];

  it.each(statusSetup)("matches Checkout in status %s", async (expectedStatus, setup) => {
    const { merchant, live } = await makeShop();
    const { body: created } = await callPostCheckout(live);
    if (setup === "expired") {
      await db.checkout.update({ where: { id: created.id }, data: { expiresAt: new Date(0) } });
    } else if (setup) {
      await createPayment(merchant.id, { ...setup, checkoutId: created.id });
    }

    const res = await callGetCheckout(live, created.id);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe(expectedStatus);
    expectResponseValid("/v1/checkouts/{id}", "get", 200, res.body);
  });

  it("matches Error for 404 on an unknown checkout", async () => {
    const { live } = await makeShop();
    const res = await callGetCheckout(live, "chk_00000000000000000000");
    expect(res.status).toBe(404);
    expectResponseValid("/v1/checkouts/{id}", "get", 404, res.body);
  });
});

describe("GET /v1/payments and GET /v1/payments/{id}", () => {
  it("matches PaymentPage, Payment, filters, paging, counter payment, no escrow, and errors", async () => {
    const { merchant, live } = await makeShop();
    const c1 = (await callPostCheckout(live, { amountPhp: "50.00", orderRef: "ref-a" })).body;
    const c2 = (await callPostCheckout(live, { amountPhp: "50.00", orderRef: "ref-b" })).body;
    const c3 = (await callPostCheckout(live, { amountPhp: "50.00", orderRef: "ref-c" })).body;
    const c4 = (await callPostCheckout(live, { amountPhp: "50.00", orderRef: "ref-d" })).body;

    const processing = await createPayment(merchant.id, {
      checkoutId: c1.id,
      status: "PAYOUT_SUBMITTED",
      escrow: { deposit: "DEP1" },
    });
    const paid = await createPayment(merchant.id, {
      checkoutId: c2.id,
      status: "SETTLED",
      escrow: { deposit: "DEP2", release: "REL2" },
      settledAt: new Date(),
    });
    const refunded = await createPayment(merchant.id, {
      checkoutId: c3.id,
      status: "REFUNDED",
      escrow: { deposit: "DEP3", refund: "REF3" },
    });
    const failedNoEscrow = await createPayment(merchant.id, {
      checkoutId: c4.id,
      status: "FAILED",
      escrow: null,
    });
    const counter = await createPayment(merchant.id, {
      checkoutId: null,
      status: "SETTLED",
      escrow: null,
      settledAt: new Date(),
    });

    const all = await callListPayments(live);
    expect(all.status).toBe(200);
    expectResponseValid("/v1/payments", "get", 200, all.body);
    const items = all.body.data as Array<{
      id: string;
      checkoutId: string | null;
      orderRef: string | null;
      escrow: unknown;
    }>;
    expect(items.find((p) => p.id === counter.id)).toMatchObject({
      checkoutId: null,
      orderRef: null,
      escrow: null,
    });
    expect(items.find((p) => p.id === failedNoEscrow.id)?.escrow).toBeNull();

    for (const [query, expectedIds] of [
      ["?status=PROCESSING", [processing.id]],
      ["?status=PAID", [counter.id, paid.id]],
      ["?status=REFUNDED", [refunded.id]],
      ["?status=FAILED", [failedNoEscrow.id]],
      ["?orderRef=ref-b", [paid.id]],
    ] as const) {
      const res = await callListPayments(live, query);
      expect(res.status).toBe(200);
      expectResponseValid("/v1/payments", "get", 200, res.body);
      expect((res.body.data as Array<{ id: string }>).map((p) => p.id).sort()).toEqual(
        [...expectedIds].sort(),
      );
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await callListPayments(live, `?limit=2${cursor ? `&cursor=${cursor}` : ""}`);
      expect(page.status).toBe(200);
      expectResponseValid("/v1/payments", "get", 200, page.body);
      seen.push(...(page.body.data as Array<{ id: string }>).map((p) => p.id));
      cursor = page.body.nextCursor;
    } while (cursor !== null);
    expect(seen).toHaveLength(5);

    const bad = await callListPayments(live, "?status=NOPE");
    expect(bad.status).toBe(400);
    expectResponseValid("/v1/payments", "get", 400, bad.body);

    for (const id of [paid.id, counter.id, failedNoEscrow.id]) {
      const one = await callGetPayment(live, id);
      expect(one.status).toBe(200);
      expectResponseValid("/v1/payments/{id}", "get", 200, one.body);
    }

    const missing = await callGetPayment(live, "nonexistent-payment-id");
    expect(missing.status).toBe(404);
    expectResponseValid("/v1/payments/{id}", "get", 404, missing.body);
  });
});

describe("webhooks", () => {
  it("matches every webhook event schema, signature pattern, and event id pattern", async () => {
    const { merchant, live } = await makeShop();
    const delivery = (
      type: "PAYMENT_PAID" | "PAYMENT_REFUNDED" | "PAYMENT_FAILED" | "TEST",
      paymentId: string | null,
    ) => ({ id: newEventId(), type, merchantId: merchant.id, paymentId, createdAt: new Date() });

    const paidPayment = await createPayment(merchant.id, {
      checkoutId: (await callPostCheckout(live)).body.id,
      status: "SETTLED",
      events: ["AUTHORIZED", "SETTLED"],
      escrow: { deposit: "DEP_PAID", release: "REL_PAID" },
      settledAt: new Date(),
    });
    const refundedPayment = await createPayment(merchant.id, {
      checkoutId: (await callPostCheckout(live)).body.id,
      status: "REFUNDED",
      events: ["AUTHORIZED", "REFUND_PENDING", "REFUNDED"],
      escrow: { deposit: "DEP_REFUNDED", refund: "REF_REFUNDED" },
    });
    const failedPayment = await createPayment(merchant.id, {
      checkoutId: (await callPostCheckout(live)).body.id,
      status: "FAILED",
      events: ["AUTHORIZED", "FAILED"],
      escrow: null,
    });
    const counterPayment = await createPayment(merchant.id, {
      checkoutId: null,
      status: "SETTLED",
      escrow: null,
      settledAt: new Date(),
    });

    const cases = [
      ["payment.paid", delivery("PAYMENT_PAID", paidPayment.id), "PAID"],
      ["payment.paid", delivery("PAYMENT_PAID", counterPayment.id), null],
      ["payment.refunded", delivery("PAYMENT_REFUNDED", refundedPayment.id), "REFUNDED"],
      ["payment.failed", delivery("PAYMENT_FAILED", failedPayment.id), "OPEN"],
      ["webhook.test", delivery("TEST", null), undefined],
    ] as const;

    const eventIdSchema = SPEC.components.parameters.EventId!.schema;
    const sigSchema = SPEC.components.parameters.Signature!.schema;

    for (const [eventName, d, expectedCheckoutStatus] of cases) {
      expectValid(eventIdSchema, d.id, "X-HeyPay-Event-Id");
      const raw = await buildWebhookBody(d);
      const parsed = JSON.parse(raw) as { data: { checkoutStatus?: string | null } };
      const schema =
        SPEC.webhooks[eventName]!.post!.requestBody!.content!["application/json"]!.schema;
      expectValid(schema, parsed, `webhook ${eventName}`);
      if (expectedCheckoutStatus !== undefined) {
        expect(parsed.data.checkoutStatus).toBe(expectedCheckoutStatus);
      }
      expectValid(sigSchema, signWebhook("whsec_" + "ab".repeat(24), raw), "X-HeyPay-Signature");
    }
  });
});

describe("request limits", () => {
  const props = SPEC.components.schemas.NewCheckout!.properties as Record<string, SchemaObj>;
  const orderRefMin = props.orderRef!.minLength as number;
  const orderRefMax = props.orderRef!.maxLength as number;
  const expMin = props.expiresInMinutes!.minimum as number;
  const expMax = props.expiresInMinutes!.maximum as number;
  const expDefault = props.expiresInMinutes!.default as number;
  const idem = paramSchema("/v1/checkouts", "post", "Idempotency-Key");
  const idemMin = idem.minLength as number;
  const idemMax = idem.maxLength as number;

  const limit = paramSchema("/v1/payments", "get", "limit");
  const limitMin = limit.minimum as number;
  const limitMax = limit.maximum as number;
  const limitDefault = limit.default as number;
  const queryOrderRefMax = paramSchema("/v1/payments", "get", "orderRef").maxLength as number;
  const queryCursorMax = paramSchema("/v1/payments", "get", "cursor").maxLength as number;

  it.each([
    ["orderRef empty", { amountPhp: "10.00", orderRef: "" }, undefined, 400],
    ["orderRef min", { amountPhp: "10.00", orderRef: "a".repeat(orderRefMin) }, undefined, 201],
    ["orderRef max", { amountPhp: "10.00", orderRef: "a".repeat(orderRefMax) }, undefined, 201],
    [
      "orderRef over max",
      { amountPhp: "10.00", orderRef: "a".repeat(orderRefMax + 1) },
      undefined,
      400,
    ],
    ["expiresInMinutes below min", { ...ORDER, expiresInMinutes: expMin - 1 }, undefined, 400],
    ["expiresInMinutes min", { ...ORDER, expiresInMinutes: expMin }, undefined, 201],
    ["expiresInMinutes max", { ...ORDER, expiresInMinutes: expMax }, undefined, 201],
    ["expiresInMinutes above max", { ...ORDER, expiresInMinutes: expMax + 1 }, undefined, 400],
    ["expiresInMinutes non-int", { ...ORDER, expiresInMinutes: expMin + 0.5 }, undefined, 400],
    ["amountPhp zero", { amountPhp: "0", orderRef: "o" }, undefined, 400],
    ["amountPhp 0.01", { amountPhp: "0.01", orderRef: "o" }, undefined, 201],
    ["amountPhp whole", { amountPhp: "20", orderRef: "o" }, undefined, 201],
    ["amountPhp 1 decimal", { amountPhp: "20.5", orderRef: "o" }, undefined, 201],
    ["amountPhp 2 decimals", { amountPhp: "20.55", orderRef: "o" }, undefined, 201],
    ["amountPhp 3 decimals", { amountPhp: "20.555", orderRef: "o" }, undefined, 400],
    ["amountPhp 2 decimals number", { amountPhp: 20.55, orderRef: "o" }, undefined, 201],
    ["amountPhp 3 decimals number", { amountPhp: 20.555, orderRef: "o" }, undefined, 400],
    ["Idempotency-Key empty", ORDER, { "idempotency-key": "" }, 400],
    ["Idempotency-Key min", ORDER, { "idempotency-key": "k".repeat(idemMin) }, 201],
    ["Idempotency-Key max", ORDER, { "idempotency-key": "k".repeat(idemMax) }, 201],
    ["Idempotency-Key over max", ORDER, { "idempotency-key": "k".repeat(idemMax + 1) }, 400],
  ] as Array<[string, Record<string, unknown>, Record<string, string> | undefined, number]>)(
    "applies POST /v1/checkouts limit for %s",
    async (_name, body, headers, expected) => {
      const { live } = await makeShop();
      const res = await callPostCheckout(live, body, headers);
      expect(res.status).toBe(expected);
      expectResponseValid("/v1/checkouts", "post", expected, res.body);
    },
  );

  it("applies default expiresInMinutes and the mainnet pilot cap", async () => {
    const { live } = await makeShop();
    const res = await callPostCheckout(live, ORDER);
    expect(res.status).toBe(201);
    const diffMs = Date.parse(res.body.expiresAt) - Date.parse(res.body.createdAt);
    expect(Math.abs(diffMs - expDefault * 60_000)).toBeLessThan(5_000);

    vi.stubEnv("STELLAR_NETWORK", "mainnet");
    vi.stubEnv("STELLAR_NETWORK_PASSPHRASE", "Public Global Stellar Network ; September 2015");
    vi.stubEnv("PILOT_INVITE_ONLY", "false");
    expect((await callPostCheckout(live, { amountPhp: "250.00", orderRef: "at-cap" })).status).toBe(
      201,
    );
    expect(
      (await callPostCheckout(live, { amountPhp: "250.01", orderRef: "over-cap" })).status,
    ).toBe(400);
  });

  it.each([
    ["limit below min", `?limit=${limitMin - 1}`, 400],
    ["limit min", `?limit=${limitMin}`, 200],
    ["limit max", `?limit=${limitMax}`, 200],
    ["limit above max", `?limit=${limitMax + 1}`, 400],
    ["limit non-int", "?limit=1.5", 400],
    ["orderRef empty", "?orderRef=", 400],
    ["orderRef max", `?orderRef=${"a".repeat(queryOrderRefMax)}`, 200],
    ["orderRef over max", `?orderRef=${"a".repeat(queryOrderRefMax + 1)}`, 400],
    ["cursor empty", "?cursor=", 400],
    ["cursor max", `?cursor=${"a".repeat(queryCursorMax)}`, 200],
    ["cursor over max", `?cursor=${"a".repeat(queryCursorMax + 1)}`, 400],
  ])("applies GET /v1/payments limit for %s", async (_name, query, expected) => {
    const { live } = await makeShop();
    const res = await callListPayments(live, query);
    expect(res.status).toBe(expected);
    expectResponseValid("/v1/payments", "get", expected, res.body);
  });

  it("applies the default page size on GET /v1/payments", async () => {
    const { merchant, live } = await makeShop();
    const { user } = await makePayer();
    await db.payment.createMany({
      data: Array.from({ length: limitDefault + 1 }, () => ({
        reference: newPaymentReference(),
        payerId: user.id,
        merchantId: merchant.id,
        amountPhp: "10.00",
        quotedRate: "10.00000000",
        amountAsset: "1.0000000",
        status: "SETTLED" as const,
      })),
    });

    const page = await callListPayments(live);
    expect(page.status).toBe(200);
    expectResponseValid("/v1/payments", "get", 200, page.body);
    expect(page.body.data).toHaveLength(limitDefault);
    expect(page.body.nextCursor).not.toBeNull();
  });
});

describe("validator control", () => {
  it("fails when a required field is dropped, an unknown field is added, or the spec drifts", async () => {
    const { live } = await makeShop();
    const { body: checkout } = await callPostCheckout(live);
    const validate = validatorFor(responseSchema("/v1/checkouts", "post", 201));

    expect(validate(checkout)).toBe(true);

    const { orderRef: _dropped, ...missingRequired } = checkout;
    expect(validate(missingRequired)).toBe(false);
    expect(validate({ ...checkout, unexpectedField: true })).toBe(false);

    const driftedSpec = structuredClone(SPEC);
    const driftedCheckout = driftedSpec.components.schemas.Checkout!;
    (driftedCheckout.properties as Record<string, SchemaObj>).undocumentedField = {
      type: "string",
    };
    (driftedCheckout.required as string[]).push("undocumentedField");
    const driftedAjv = buildAjv(driftedSpec);
    const validateDrifted = validatorFor({ $ref: "#/components/schemas/Checkout" }, driftedAjv);
    expect(validateDrifted(checkout)).toBe(false);
  });
});
