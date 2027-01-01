import http from "node:http";
import type { AddressInfo } from "node:net";

export type ReceivedEvent = { headers: http.IncomingHttpHeaders; raw: Buffer };

/** A shop's own server on this machine: it keeps what it is sent and answers `status`. */
export async function startShopServer() {
  const shop = {
    url: "",
    received: [] as ReceivedEvent[],
    status: 200,
    /** Holds every answer back until this resolves. */
    hold: Promise.resolve(),
    stop: () => {
      server.closeAllConnections();
      return new Promise((done) => server.close(done));
    },
  };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      shop.received.push({ headers: req.headers, raw: Buffer.concat(chunks) });
      await shop.hold;
      res.writeHead(shop.status).end();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  shop.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/heypay`;
  return shop;
}
