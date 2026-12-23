// Every GET /api route on the built server: cold time, warm p50/p95, bytes and
// whether the reply is compressed. vp run perf:server (after the two builds)
import { request } from "node:http";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { getRoutes, inProcessPanel } from "./app.ts";
import { percentile, ROOT, round, save, startPanel } from "./lib.ts";

const N = 100;

const inside = await inProcessPanel();
const routes = await getRoutes(inside);
await inside.stop();

const panel = await startPanel();
// node:http, so the reply arrives as sent (fetch would hide the encoding).
const hit = (path: string) =>
  new Promise<{ ms: number; status: number; bytes: number; encoding: string }>(
    (resolve, reject) => {
      const t = performance.now();
      request(
        panel.base + path,
        { headers: { cookie: panel.cookie, "accept-encoding": "gzip, br" } },
        (res) => {
          let bytes = 0;
          res.on("data", (d: Buffer) => (bytes += d.length));
          res.on("end", () =>
            resolve({
              ms: performance.now() - t,
              status: res.statusCode!,
              bytes,
              encoding: res.headers["content-encoding"] ?? "none",
            }),
          );
        },
      )
        .on("error", reject)
        .end();
    },
  );

try {
  const rows = [];
  // Cold first: each route's first request, in order, on a panel that has read nothing.
  const cold = new Map<string, number>();
  for (const path of routes) cold.set(path, (await hit(path)).ms);
  const assets = readdirSync(join(ROOT, "dist/client/assets"))
    .filter((f) => /^index-.*\.(js|css)$/.test(f))
    .map((f) => `/assets/${f}`);
  for (const path of [...routes, "/", ...assets]) {
    const runs = [];
    for (let i = 0; i < N; i++) runs.push(await hit(path));
    const ms = runs.map((r) => r.ms);
    rows.push({
      path: path.replace(/(\/clients\/)[^/]+/, "$1:mac"),
      status: runs.at(-1)!.status,
      coldMs: cold.has(path) ? round(cold.get(path)!) : null,
      p50: round(percentile(ms, 50), 2),
      p95: round(percentile(ms, 95), 2),
      bytes: runs.at(-1)!.bytes,
      encoding: runs.at(-1)!.encoding,
    });
  }
  save("server.json", { date: new Date().toISOString(), requestsPerRoute: N, rows });
  console.table(rows);
} finally {
  await panel.stop();
}
