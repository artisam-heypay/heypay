import { createHmac } from "node:crypto";
import dns from "node:dns";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isPublicAddress, parseWebhookUrl, postWebhook } from "@/server/webhooks/send";
import { signWebhook } from "@/server/webhooks/sign";

/** A shop's server, and what it received. */
let server: http.Server;
let origin: string;
let port: number;
let received: { headers: IncomingMessage["headers"]; raw: Buffer }[];
let answer: (res: ServerResponse) => void;

beforeEach(async () => {
  received = [];
  answer = (res) => res.writeHead(200).end("ok");
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      received.push({ headers: req.headers, raw: Buffer.concat(chunks) });
      answer(res);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
  origin = `http://127.0.0.1:${port}`;
  vi.stubEnv("WEBHOOK_ALLOW_LOCAL", "true");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
});

/** Makes every host name resolve to these addresses, one list for each lookup. */
function resolveTo(...answers: string[][]) {
  const asked = vi.fn(
    (_host: string) => answers[Math.min(asked.mock.calls.length, answers.length) - 1]!,
  );
  const isV6 = (address: string) => address.includes(":");
  // With local addresses allowed, the hosts file is read too.
  vi.spyOn(dns.promises, "lookup").mockImplementation((async (host: string) =>
    asked(host).map((address) => ({ address, family: isV6(address) ? 6 : 4 }))) as never);
  const { prototype } = dns.promises.Resolver;
  let found: string[] = [];
  vi.spyOn(prototype, "resolve4").mockImplementation((async (host: string) => {
    found = asked(host);
    return found.filter((a) => !isV6(a));
  }) as never);
  vi.spyOn(prototype, "resolve6").mockImplementation((async () => found.filter(isV6)) as never);
  return asked;
}

describe("signWebhook", () => {
  it("signs the bytes that arrive, so the shop can check them with its own HMAC", async () => {
    const secret = "whsec_" + "ab".repeat(24);
    const body = JSON.stringify({ shop: "Kapé ni Ñoño", amountPhp: "120.00" });
    const at = new Date("2026-12-29T09:00:00.900Z");
    await postWebhook(origin, { "X-HeyPay-Signature": signWebhook(secret, body, at) }, body);

    const { headers, raw } = received[0]!;
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(headers["x-heypay-signature"]))!;
    expect(t).toBe("1798534800");
    const expected = createHmac("sha256", secret).update(`${t}.`).update(raw).digest("hex");
    expect(v1).toBe(expected);
  });
});

describe("postWebhook", () => {
  it("reports the status code the shop's server answered with", async () => {
    expect(await postWebhook(origin, {}, "{}")).toMatchObject({ statusCode: 200, error: null });
    answer = (res) => res.writeHead(503).end("down");
    expect(await postWebhook(origin, {}, "{}")).toMatchObject({ statusCode: 503, error: null });
  });

  it("does not follow a redirect", async () => {
    answer = (res) => res.writeHead(307, { location: `${origin}/internal` }).end();
    const result = await postWebhook(origin, {}, "{}");
    expect(result.statusCode).toBe(307);
    expect(result.error).toBeTruthy();
    expect(received).toHaveLength(1);
  });

  it("says plainly that nobody answered", async () => {
    const closed = `http://127.0.0.1:${port}`;
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    const result = await postWebhook(closed, {}, "{}");
    expect(result).toMatchObject({ statusCode: null, error: "The server refused the connection." });
    server = http.createServer().listen(0);
  });

  it("gives up after 10 seconds on a server that never answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    answer = () => {};
    const sending = postWebhook(origin, {}, "{}");
    await vi.waitFor(() => expect(received).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await sending).toMatchObject({
      statusCode: null,
      error: "No answer within 10 seconds.",
    });
  });

  it("gives up after 10 seconds on a server that drips its headers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let drip: NodeJS.Timeout | undefined;
    answer = (res) => {
      res.socket!.write("HTTP/1.1 200 OK\r\n");
      drip = setInterval(() => res.socket?.write("X-Slow: 1\r\n"), 5);
    };
    const sending = postWebhook(origin, {}, "{}");
    await vi.waitFor(() => expect(received).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await sending).toMatchObject({ statusCode: null });
    clearInterval(drip);
  });

  it("hangs up on a body that drips past 10 seconds, keeping the answer it gave", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let hungUp = false;
    answer = (res) => {
      res.writeHead(200);
      const drip = setInterval(() => res.write("."), 5);
      res.on("close", () => {
        hungUp = true;
        clearInterval(drip);
      });
    };
    const sending = postWebhook(origin, {}, "{}");
    await vi.waitFor(() => expect(received).toHaveLength(1));
    // Let the headers arrive; only setTimeout is faked.
    const wait = await new Promise<NodeJS.Timeout>((r) => {
      const i = setInterval(() => r(i), 100);
    });
    clearInterval(wait);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await sending).toMatchObject({ statusCode: 200, error: null });
    await vi.waitFor(() => expect(hungUp).toBe(true));
  });

  it("stops reading an endless body", async () => {
    let sent = 0;
    answer = (res) => {
      res.writeHead(200);
      const more = () => {
        while (!res.destroyed && res.write(Buffer.alloc(16_384))) sent += 16_384;
      };
      res.on("drain", more);
      more();
    };
    expect(await postWebhook(origin, {}, "{}")).toMatchObject({ statusCode: 200 });
    expect(sent).toBeLessThan(20_000_000);
  });

  it("asks the DNS server itself, never through the threads the whole process shares", async () => {
    vi.stubEnv("WEBHOOK_ALLOW_LOCAL", "");
    const shared = [vi.spyOn(dns, "lookup"), vi.spyOn(dns.promises, "lookup")];
    const failing = Object.assign(new Error("no such name"), { code: "ENOTFOUND" });
    const { prototype } = dns.promises.Resolver;
    const asked = vi.spyOn(prototype, "resolve4").mockRejectedValue(failing);
    vi.spyOn(prototype, "resolve6").mockRejectedValue(failing);
    expect(await postWebhook("https://shop.example/", {}, "{}")).toMatchObject({
      statusCode: null,
      error: "This web address could not be found.",
    });
    expect(asked).toHaveBeenCalledWith("shop.example");
    for (const lookup of shared) expect(lookup).not.toHaveBeenCalled();
  });

  it("connects to the address it checked, asking the DNS only once", async () => {
    const lookup = resolveTo(["127.0.0.1"], ["203.0.113.9"]);
    const result = await postWebhook(`http://shop.example:${port}`, {}, "{}");
    expect(result.statusCode).toBe(200);
    expect(received[0]!.headers.host).toBe(`shop.example:${port}`);
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});

describe("addresses HeyPay will not send to", () => {
  const REFUSED = "This address is not on the public internet.";

  it.each([
    ["one private address", ["10.0.0.5"]],
    ["loopback", ["127.0.0.1"]],
    ["the cloud metadata address", ["169.254.169.254"]],
    ["a public and a private address together", ["93.184.215.14", "192.168.1.1"]],
    ["IPv6 loopback", ["::1"]],
    ["IPv4 written as IPv6", ["::ffff:127.0.0.1"]],
  ])("refuses a name that resolves to %s", async (_what, addresses) => {
    vi.stubEnv("WEBHOOK_ALLOW_LOCAL", "");
    resolveTo(addresses);
    const result = await postWebhook(`https://shop.example:${port}`, {}, "{}");
    expect(result).toMatchObject({ statusCode: null, error: REFUSED });
    expect(received).toHaveLength(0);
  });

  it.each([
    "https://127.0.0.1/",
    "https://2130706433/", // 127.0.0.1 as one number
    "https://0177.0.0.1/", // octal
    "https://0x7f.1/", // hex, shortened
    "https://10.1.2.3/",
    "https://169.254.169.254/latest/meta-data",
    "https://0.0.0.0/",
    "https://[::1]/",
    "https://[::]/",
    "https://[::ffff:10.0.0.1]/",
    "https://[::ffff:8.8.8.8]/",
    "https://[::127.0.0.1]/",
    "https://[64:ff9b::a00:1]/", // NAT64 of 10.0.0.1
    "https://[2002:a00:1::]/", // 6to4 of 10.0.0.1
    "https://[fd12:3456::1]/",
    "https://[fe80::1]/",
    "https://[ff02::1]/",
    "http://shop.example/",
    "ftp://shop.example/",
    "https://user:pass@shop.example/",
    "https://user@shop.example/",
    "https://shop.example:22/",
    "https://shop.example:80/",
    "https://shop.example:1023/",
    "shop.example",
    "",
  ])("refuses %s when it is saved and when it is sent", async (raw) => {
    vi.stubEnv("WEBHOOK_ALLOW_LOCAL", "");
    expect(() => parseWebhookUrl(raw)).toThrow();
    const lookup = resolveTo(["93.184.215.14"]);
    const connect = vi.spyOn(http, "request");
    expect(await postWebhook(raw, {}, "{}")).toMatchObject({ statusCode: null });
    expect(lookup).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([
    "https://shop.example/heypay?token=1",
    "https://shop.example:443/",
    "https://shop.example:8443/",
    "https://8.8.8.8/",
    "https://[2606:4700:4700::1111]/",
  ])("accepts %s", (raw) => {
    vi.stubEnv("WEBHOOK_ALLOW_LOCAL", "");
    expect(parseWebhookUrl(raw).protocol).toBe("https:");
  });

  it.each([
    ["0.255.255.255", false],
    ["1.1.1.1", true],
    ["100.63.255.255", true],
    ["100.64.0.0", false],
    ["100.127.255.255", false],
    ["100.128.0.0", true],
    ["172.15.255.255", true],
    ["172.16.0.0", false],
    ["172.31.255.255", false],
    ["172.32.0.0", true],
    ["192.0.0.170", false],
    ["198.19.255.255", false],
    ["223.255.255.255", true],
    ["224.0.0.1", false],
    ["255.255.255.255", false],
    ["2001:4860:4860::8888", true],
    ["2001:0:1::", false],
    ["2001:db8::1", false],
    ["fc00::1", false],
    ["not an address", false],
  ])("%s is public: %s", (address, expected) => {
    expect(isPublicAddress(address)).toBe(expected);
  });

  it("ignores WEBHOOK_ALLOW_LOCAL on mainnet", async () => {
    expect((await postWebhook(origin, {}, "{}")).statusCode).toBe(200);
    vi.stubEnv("STELLAR_NETWORK", "mainnet");
    vi.stubEnv("STELLAR_NETWORK_PASSPHRASE", "");
    expect(() => parseWebhookUrl(origin)).toThrow();
    expect(() => parseWebhookUrl(`https://127.0.0.1:${port}`)).toThrow();
    resolveTo(["127.0.0.1"]);
    const result = await postWebhook(`https://shop.example:${port}`, {}, "{}");
    expect(result).toMatchObject({ statusCode: null, error: REFUSED });
    expect(received).toHaveLength(1);
  });
});
