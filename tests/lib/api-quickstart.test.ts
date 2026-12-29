import { execFile, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { lexer, type Tokens } from "marked";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import ApiDocsPage from "@/app/docs/api/page";
import { Markdown } from "@/components/docs/Markdown";
import { newEventId, RETRY_AFTER_MS } from "@/server/webhooks/outbox";
import { signWebhook } from "@/server/webhooks/sign";

const SECRET = "whsec_" + "5e".repeat(24);
const KEY = "hp_test_" + "a1".repeat(24);
const spec = parse(readFileSync("public/openapi.yaml", "utf8"));
const blocks = lexer(readFileSync("docs/api/quickstart.md", "utf8")).filter(
  (t): t is Tokens.Code => t.type === "code",
);

/** The code under a title such as "webhook.mjs", exactly as a reader copies it. */
const snippets = (title: string) =>
  blocks.filter((b) => b.lang?.split(" ").slice(1).join(" ") === title).map((b) => b.text);
const snippet = (title: string): string => {
  const [only, ...more] = snippets(title);
  if (only === undefined || more.length > 0) throw new Error(`Expected one snippet: ${title}`);
  return only;
};

const ajv = new Ajv2020({ strict: false });
addFormats(ajv);
ajv.addSchema(spec, "spec");
function expectValid(schema: string, value: unknown) {
  const validate = ajv.getSchema(`spec#/components/schemas/${schema}`)!;
  expect(validate(value), JSON.stringify(validate.errors)).toBe(true);
}

let dir: string;
/** Only these: a key or secret of the machine that runs the test must not reach a snippet. */
const environment = (more: Record<string, string>): NodeJS.ProcessEnv => ({
  NODE_ENV: "test",
  PATH: process.env.PATH!,
  ...more,
});
const run = (file: string, args: string[], env: Record<string, string>) =>
  new Promise<string>((resolve, reject) =>
    execFile(file, args, { cwd: dir, env: environment(env) }, (err, out) =>
      err ? reject(err) : resolve(out),
    ),
  );

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "heypay-quickstart-"));
  for (const { lang = "" } of blocks) {
    const title = lang.split(" ")[1] ?? "";
    if (title.endsWith(".mjs")) writeFileSync(join(dir, title), snippet(title));
  }
  writeFileSync(
    join(dir, ".env"),
    snippet(".env").replace("hp_test_replace_me", KEY).replace("whsec_replace_me", SECRET),
  );
});
afterAll(() => rmSync(dir, { recursive: true }));

type Sent = { url: string; method: string; headers: Record<string, string>; body?: string };

/** What the spec says about the request, looked up by its method and path. */
function expectInSpec({ url, method, headers, body }: Sent) {
  const { origin, pathname } = new URL(url);
  expect(origin).toBe(spec.servers[0].url);
  const path = Object.keys(spec.paths).find((p) =>
    new RegExp(`^${p.replace(/\{\w+\}/g, "[^/]+")}$`).test(pathname),
  );
  const operation = spec.paths[path!]?.[method.toLowerCase()];
  expect(operation, `${method} ${pathname}`).toBeDefined();
  const known = (operation.parameters ?? []).map((p: { name: string }) => p.name.toLowerCase());
  for (const name of Object.keys(headers)) {
    expect([...known, "authorization", "content-type"]).toContain(name.toLowerCase());
  }
  expect(headers.Authorization).toBe(`Bearer ${KEY}`);
  if (method === "POST") {
    expect(headers["Content-Type"]).toBe("application/json");
    const sent = JSON.parse(body!);
    expectValid("NewCheckout", sent);
    const fields = Object.keys(spec.components.schemas.NewCheckout.properties);
    for (const name of Object.keys(sent)) expect(fields).toContain(name);
  }
}

/** Runs a Terminal snippet with a `curl` that only writes down what it was asked. */
async function curls(script: string): Promise<Sent> {
  const bin = join(dir, "curl");
  writeFileSync(bin, `#!/bin/sh\nfor a in "$@"; do printf '%s\\0' "$a"; done\n`);
  chmodSync(bin, 0o755);
  const args = (await run("sh", ["-c", script], { PATH: `${dir}:${process.env.PATH}` })).split(
    "\0",
  );
  const sent: Sent = { url: args[0]!, method: "GET", headers: {} };
  for (let i = 1; i < args.length - 1; i += 2) {
    const value = args[i + 1]!;
    if (args[i] === "-d") Object.assign(sent, { method: "POST", body: value });
    else if (args[i] === "-H") {
      const [name, ...rest] = value.split(": ");
      sent.headers[name!] = rest.join(": ");
    } else throw new Error(`Unexpected curl option ${args[i]}`);
  }
  return sent;
}

/** Runs a Node snippet with a `fetch` that writes down the request and gives `answer`. */
async function fetches(command: string, answer: { status: number; body: unknown }) {
  writeFileSync(
    join(dir, "stub.mjs"),
    `globalThis.fetch = async (url, { method = "GET", headers, body }) => {
       console.log(JSON.stringify({ url: String(url), method, headers, body }));
       return Response.json(${JSON.stringify(answer.body)}, { status: ${answer.status} });
     };`,
  );
  const [node, ...args] = command.split(" ");
  expect(node).toBe("node");
  const out = await run(process.execPath, ["--import", "./stub.mjs", ...args], {});
  const [sent, ...printed] = out.trim().split("\n");
  return { sent: JSON.parse(sent!) as Sent, printed: printed.join("\n") };
}

describe("the quick start's requests", () => {
  const terminal = snippets("Terminal");
  const command = (file: string) =>
    terminal.find((t) => t.startsWith("node ") && t.includes(file))!;
  const answer = JSON.parse(snippet("Answer"));

  it("shows an answer the API can give", () => expectValid("Checkout", answer));

  it("creates a checkout with curl and with Node, as one request", async () => {
    const [first] = terminal;
    const byCurl = await curls(first!);
    const { sent, printed } = await fetches(command("create-checkout"), {
      status: 201,
      body: answer,
    });
    expectInSpec(byCurl);
    expectInSpec(sent);
    expect(sent.headers).toEqual(byCurl.headers);
    expect(byCurl.headers["Idempotency-Key"]).toBe("order-1042");
    expect(JSON.parse(sent.body!)).toEqual(JSON.parse(byCurl.body!));
    expect(printed).toBe(`${answer.id} OPEN ${answer.payUrl}`);
  });

  it("asks about a checkout with curl and with Node, as one request", async () => {
    const byCurl = await curls(terminal.find((t) => t.includes("curl") && t !== terminal[0])!);
    const { sent, printed } = await fetches(command("check-order"), { status: 200, body: answer });
    expectInSpec(byCurl);
    expectInSpec(sent);
    expect(sent.url).toBe(byCurl.url);
    expect(printed).toBe("1042 20.00 OPEN");
  });

  it("sends nothing when a shop imports the files", async () => {
    writeFileSync(
      join(dir, "shop.mjs"),
      `import { createCheckout } from "./create-checkout.mjs";
       import { getCheckout } from "./check-order.mjs";
       console.log(typeof createCheckout, typeof getCheckout);`,
    );
    const out = await run(process.execPath, ["--import", "./stub.mjs", "shop.mjs"], {});
    expect(out.trim()).toBe("function function");
  });

  it("stops with HeyPay's own words when the request is refused", async () => {
    const body = { error: { code: "UNAUTHORIZED", message: "This API key is not valid." } };
    const refused = { status: 401, body };
    for (const file of ["create-checkout", "check-order"]) {
      await expect(fetches(command(file), refused)).rejects.toThrow(
        "HeyPay answered 401: This API key is not valid.",
      );
    }
  });
});

describe("the quick start's webhook server", () => {
  const paid = JSON.parse(snippet("payment.paid"));
  let server: ChildProcess;
  let port: number;
  let printed: string;

  const start = async (env: Record<string, string> = {}) => {
    printed = "";
    server = spawn(process.execPath, ["--env-file=.env", "webhook.mjs"], {
      cwd: dir,
      env: environment({ PORT: String(port), ...env }),
    });
    server.stderr!.on("data", (d) => (printed += d));
    await new Promise<void>((ready) =>
      server.stdout!.on("data", (d) => {
        printed += d;
        if (printed.includes("Listening")) ready();
      }),
    );
  };
  const stop = async () => {
    const gone = new Promise((done) => server.once("exit", done));
    server.kill();
    await gone;
  };
  beforeAll(() => {
    port = 20_000 + (process.pid % 20_000);
  });
  beforeEach(async () => {
    await start();
    return stop;
  });

  const minutes = (n: number) => new Date(Date.now() + n * 60_000);
  const post = async (
    event: unknown,
    {
      sign = (body: string): string | undefined => signWebhook(SECRET, body),
      sent = (body: string) => body,
      path = "/heypay",
    } = {},
  ) => {
    const body = JSON.stringify(event);
    const signature = sign(body);
    const res = await fetch(`http://localhost:${port}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-HeyPay-Event-Id": (event as { id: string }).id,
        ...(signature === undefined ? {} : { "X-HeyPay-Signature": signature }),
      },
      body: sent(body),
    });
    return res.status;
  };
  const about = (over: object, data: object = {}, payment: object = {}) => ({
    ...paid,
    id: newEventId(),
    ...over,
    data: { ...paid.data, ...data, payment: { ...paid.data.payment, ...payment } },
  });
  const count = (text: string) => printed.split(text).length - 1;

  it("shows an event HeyPay can send", () => expectValid("PaymentPaidEvent", paid));

  it("marks the order paid once, however often the event comes", async () => {
    expect(await post(paid)).toBe(204);
    expect(await post(paid)).toBe(204);
    expect(count("Order 1042 is PAID")).toBe(1);
  });

  it("knows a repeated event by its signed id, whatever the header says", async () => {
    const test = {
      id: newEventId(),
      type: "webhook.test",
      createdAt: paid.createdAt,
      mode: "TEST",
      data: { message: "This is a test event from HeyPay." },
    };
    expectValid("TestEvent", test);
    const body = JSON.stringify(test);
    for (const id of [test.id, newEventId()]) {
      const res = await fetch(`http://localhost:${port}/heypay`, {
        method: "POST",
        headers: { "X-HeyPay-Event-Id": id, "X-HeyPay-Signature": signWebhook(SECRET, body) },
        body,
      });
      expect(res.status).toBe(204);
    }
    expect(count(test.data.message)).toBe(1);
  });

  it.each<[string, Parameters<typeof post>[1]]>([
    ["a changed body", { sent: (b) => b.replace("20.00", "20.01") }],
    ["the same JSON in other bytes", { sent: (b) => b + "\n" }],
    ["another secret", { sign: (b) => signWebhook(SECRET.replace("5e", "5f"), b) }],
    ["a message of 6 minutes ago", { sign: (b) => signWebhook(SECRET, b, minutes(-6)) }],
    ["a message of 6 minutes ahead", { sign: (b) => signWebhook(SECRET, b, minutes(6)) }],
    ["a header that makes no sense", { sign: () => "t=now,v1=yes" }],
    ["an empty header", { sign: () => "" }],
    ["no header", { sign: () => undefined }],
    ["a v1 that is too short", { sign: (b) => signWebhook(SECRET, b).slice(0, -2) }],
    ["a v1 that is too long", { sign: (b) => signWebhook(SECRET, b) + "00" }],
    [
      "a new time on an old signature",
      {
        sign: (b) =>
          signWebhook(SECRET, b, minutes(-6)).replace(
            /t=\d+/,
            `t=${Math.floor(Date.now() / 1000)}`,
          ),
      },
    ],
  ])("refuses %s, and still takes the real event", async (_, tampering) => {
    expect(await post(paid, tampering)).toBe(401);
    expect(count("Order 1042")).toBe(0);
    expect(await post(paid)).toBe(204);
    expect(count("Order 1042 is PAID")).toBe(1);
  });

  it.each([-4, 4])("takes a message whose clock is %i minutes off", async (off) => {
    expect(await post(paid, { sign: (b) => signWebhook(SECRET, b, minutes(off)) })).toBe(204);
    expect(count("Order 1042 is PAID")).toBe(1);
  });

  it.each([
    ["another checkout", about({}, {}, { checkoutId: "chk_" + "0".repeat(20) })],
    ["another amount", about({}, {}, { amountPhp: "1.00" })],
    ["another mode", about({ mode: "TEST" })],
    ["an unknown order", about({}, {}, { orderRef: "9999" })],
    ["the counter", about({}, { checkoutStatus: null }, { checkoutId: null, orderRef: null })],
  ])("does not mark the order for a payment of %s", async (_, event) => {
    expectValid("PaymentPaidEvent", event);
    expect(await post(event)).toBe(204);
    expect(printed).toContain("is not for an order here");
    expect(count("Order 1042 is")).toBe(0);
  });

  it("waits for another try after a failed one, and ignores that event when it comes late", async () => {
    const failed = (checkoutStatus: string) =>
      about({ type: "payment.failed" }, { checkoutStatus }, { status: "FAILED" });
    expect(await post(failed("OPEN"))).toBe(204);
    expect(count("Order 1042 is")).toBe(0);
    expect(await post(paid)).toBe(204);
    expect(await post(failed("OPEN"))).toBe(204);
    expect(await post(failed("FAILED"))).toBe(204);
    expect(printed.match(/Order 1042 is \w+/g)).toEqual(["Order 1042 is PAID"]);
  });

  it.each(["FAILED", "REFUNDED"])("takes a payment that comes after %s", async (status) => {
    const type = `payment.${status.toLowerCase()}`;
    expect(await post(about({ type }, { checkoutStatus: status }, { status }))).toBe(204);
    expect(await post(paid)).toBe(204);
    expect(printed.match(/Order 1042 is \w+/g)).toEqual([
      `Order 1042 is ${status}`,
      "Order 1042 is PAID",
    ]);
  });

  it("hangs up on a body far too long to be from HeyPay, and stays up", async () => {
    const huge = { sent: () => "x".repeat(5_000_000) };
    await expect(post(paid, huge)).rejects.toThrow("fetch failed");
    expect(await post(paid)).toBe(204);
  });

  it("never takes a refund for a payment", async () => {
    const refunded = about(
      { type: "payment.refunded" },
      { checkoutStatus: "REFUNDED" },
      { status: "REFUNDED" },
    );
    expect(await post(refunded)).toBe(204);
    expect(printed).toContain("Order 1042 is REFUNDED");
    expect(count("PAID")).toBe(0);
  });

  it("has nothing at another address", async () => {
    expect(await post(paid, { path: "/" })).toBe(404);
  });

  it("takes nothing while no secret is set, so that HeyPay tries again", async () => {
    await stop();
    await start({ HEYPAY_WEBHOOK_SECRET: "" });
    expect(await post(paid, { sign: (b) => signWebhook("", b) })).toBe(500);
    expect(count("Order 1042")).toBe(0);
  });
});

describe("the page at /docs/api", () => {
  const html = renderToStaticMarkup(createElement(ApiDocsPage));

  it("tells how often HeyPay really tries", () => {
    expect(RETRY_AFTER_MS.map((ms) => ms / 1000)).toEqual([30, 120, 600, 3600, 21600]);
    expect(html).toContain("HeyPay tries 6 times.");
    expect(html).toContain("30 seconds, then 2 minutes, 10 minutes, 1 hour, and 6 hours");
  });

  it("names every endpoint, status, event and field of the OpenAPI file", () => {
    const has = (name: string) =>
      expect(html).toMatch(new RegExp(`>(?:[\\w.]+\\.)?${name}</code>`));
    for (const [path, methods] of Object.entries<object>(spec.paths)) {
      for (const [method, op] of Object.entries(methods)) {
        expect(html).toContain(`${method.toUpperCase()}</strong> ${path}</p>`);
        Object.keys(op.responses).forEach(has);
        for (const { name } of op.parameters ?? []) has(name);
      }
    }
    Object.keys(spec.webhooks).forEach(has);
    type Schema = { properties?: Record<string, Schema> };
    const fieldsOf = ({ properties = {} }: Schema): void =>
      Object.entries(properties).forEach(([name, field]) =>
        field.properties ? fieldsOf(field) : has(name),
      );
    Object.values<Schema>(spec.components.schemas).forEach(fieldsOf);
  });

  it("has one title, no skipped heading level, and no link to a missing place", () => {
    const levels = [...html.matchAll(/<h([1-6])[ >]/g)].map((m) => Number(m[1]));
    expect(levels.filter((l) => l === 1)).toHaveLength(1);
    levels.forEach((l, i) => expect(l).toBeLessThanOrEqual((levels[i - 1] ?? 0) + 1));
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const [, target] of html.matchAll(/ (?:href="#|commandfor=")([^"]+)"/g)) {
      expect(ids).toContain(target);
    }
  });

  it("shows what the files say as text, never as HTML", () => {
    const show = (markdown: string) =>
      renderToStaticMarkup(createElement(Markdown, { tokens: lexer(markdown) }));
    const attack = '<img src=x onerror="alert(1)">';
    expect(show(`\`${attack}\``)).toContain("&lt;img src=x");
    expect(show("```js a.mjs\n" + attack + "\n```")).not.toContain("<img");
    expect(() => show(attack)).toThrow("cannot show markdown of type");
    expect(() => show("[a](javascript:alert)")).toThrow("cannot link to");
  });
});
