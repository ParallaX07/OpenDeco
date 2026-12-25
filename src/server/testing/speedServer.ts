// A local stand-in for speed.cloudflare.com (`/__down`, `/__up`), so Speed Test tests move real
// bytes over real connections and never leave this computer.

import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { Iface } from "../features/diagnostics/speedIface.ts";

export type SpeedServer = Awaited<ReturnType<typeof startSpeedServer>>;

export const noIface = (): Iface => ({ speedMbps: null, txBytes: () => null });

export async function startSpeedServer() {
  const chunk = Buffer.alloc(16 * 1024);
  let next = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    const down = url.pathname === "/__down";
    const bytes = Number(url.searchParams.get("bytes") ?? 0);
    state.requests.push({ url: req.url!, method: req.method!, headers: req.headers });
    const busy = down && bytes === 0 ? null : down ? "down" : "up";
    if (busy) {
      state.open[busy]++;
      state.peak[busy] = Math.max(state.peak[busy], state.open[busy]);
      res.on("close", () => state.open[busy]--);
    }
    const retry = state.limit(url.pathname, bytes);
    if (retry !== null) {
      res.writeHead(429, { "retry-after": String(retry), "content-length": "0" }).end();
      return;
    }
    if (down) void send(res, bytes);
    else {
      void (async () => {
        for await (const c of req) {
          await pace((c as Buffer).length);
          state.received += (c as Buffer).length;
        }
        res.end("ok");
      })().catch(() => {});
    }
  });

  // One shared line of `rate()` bytes per second. A timer fires late (about 15 ms on
  // Windows); up to MAX_LAG_MS of that is caught up so the line keeps its average
  // rate, and no more, so a long idle gap never turns into a burst.
  const MAX_LAG_MS = 100;
  async function pace(n: number) {
    const rate = state.rate();
    if (!Number.isFinite(rate)) return;
    const now = performance.now();
    next = Math.max(now - MAX_LAG_MS, next) + (n / rate) * 1000;
    if (next - now > 1) await new Promise((r) => setTimeout(r, next - now));
  }

  async function send(res: ServerResponse, bytes: number) {
    res.writeHead(200, { "content-length": String(bytes), "server-timing": "cfReqDur;dur=0" });
    for (let left = bytes; left > 0 && !res.destroyed;) {
      const n = Math.min(left, chunk.length);
      await pace(n);
      if (!res.write(chunk.subarray(0, n)) && !res.destroyed) {
        await new Promise<void>((r) => {
          const done = () => {
            res.off("drain", done).off("close", done);
            r();
          };
          res.on("drain", done).on("close", done);
        });
      }
      left -= n;
    }
    res.end();
  }

  const state = {
    base: "",
    requests: [] as { url: string; method: string; headers: IncomingHttpHeaders }[],
    // Transfer requests in flight, and the most at once.
    open: { down: 0, up: 0 },
    peak: { down: 0, up: 0 },
    // Upload bytes the server has read.
    received: 0,
    rate: (): number => Infinity,
    // retry-after seconds to answer 429 with, or null to serve the request.
    limit: (_path: string, _bytes: number): number | null => null,
    sockets: () =>
      new Promise<number>((r, fail) => server.getConnections((e, n) => (e ? fail(e) : r(n)))),
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  state.base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return state;
}
