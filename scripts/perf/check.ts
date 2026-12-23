// The budget gate: exits non-zero when a budget in docs/performance.md is broken.
// vp run perf:check (builds first; `-- --no-build` reuses dist/). Fake Deco only.
//
// No timings from a browser here (Lighthouse, route change, INP): they follow the host's
// CPU and need a Chromium. Run perf:lighthouse and perf:interaction for those.
import { execFileSync } from "node:child_process";
import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import { join } from "node:path";
import { getRoutes, inProcessPanel } from "./app.ts";
import { OUT, percentile, readFullHistory, ROOT, round, sleep, startPanel } from "./lib.ts";

// docs/performance.md "Budgets" is where these are set and amended.
const BUDGET = {
  initialJsGzipKB: 235,
  apiWarmP95Ms: 50,
  idleRssMB: 150,
};
// Reads the Deco on every request by design (a password is never cached), so it costs a
// router round trip: the "from cache" budget does not apply.
const NOT_CACHED = ["/api/wifi/passwords"];
const REQUESTS = 30;
// Node hands memory back a while after the requests stop (about 190 MB right after them,
// 130 MB half a minute later), so idle means this long after, as in perf:memory.
const IDLE_SETTLE_MS = 30_000;

const vp = (...args: string[]) =>
  execFileSync("vp", args, { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });

const failures: string[] = [];
const check = (ok: boolean, line: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${line}`);
  if (!ok) failures.push(line);
};

if (!process.argv.includes("--no-build")) {
  vp("build");
  vp("run", "build:server");
}

// Initial JS per screen (bundle.ts does its own build into a temp folder).
vp("run", "perf:bundle");
const { screens } = JSON.parse(readFileSync(join(OUT, "bundle.json"), "utf8")) as {
  screens: Record<string, { gzipKB: number }>;
};
const bySize = Object.entries(screens).toSorted((a, b) => b[1].gzipKB - a[1].gzipKB);
const over = bySize.filter(([, s]) => s.gzipKB > BUDGET.initialJsGzipKB);
check(
  bySize.length > 0 && over.length === 0,
  `initial JS <= ${BUDGET.initialJsGzipKB} KB gzip: ${bySize.length} screens, largest ${bySize[0]?.[0]} ${bySize[0]?.[1].gzipKB} KB` +
    (over.length ? `, over: ${over.map(([n, s]) => `${n} ${s.gzipKB}`).join(", ")}` : ""),
);

const inside = await inProcessPanel();
const routes = await getRoutes(inside);
await inside.stop();

const panel = await startPanel(undefined, {}, { history: true });
// node:http, so the headers and the body arrive as sent.
const get = (path: string) =>
  new Promise<{ ms: number; status: number; headers: IncomingHttpHeaders; body: string }>(
    (resolve, reject) => {
      const t = performance.now();
      request(
        panel.base + path,
        { headers: { cookie: panel.cookie, "accept-encoding": "gzip" } },
        (res) => {
          const parts: Buffer[] = [];
          res.on("data", (d: Buffer) => parts.push(d));
          res.on("end", () =>
            resolve({
              ms: performance.now() - t,
              status: res.statusCode!,
              headers: res.headers,
              body: (res.headers["content-encoding"] === "gzip"
                ? gunzipSync(Buffer.concat(parts))
                : Buffer.concat(parts)
              ).toString(),
            }),
          );
        },
      )
        .on("error", reject)
        .end();
    },
  );

try {
  const cached = routes.filter((p) => !NOT_CACHED.includes(p));
  for (const p of routes) await get(p);
  const slow: string[] = [];
  let worst = { path: "", p95: 0 };
  for (const path of cached) {
    const ms: number[] = [];
    for (let i = 0; i < REQUESTS; i++) {
      const r = await get(path);
      // A quick error must not pass as a quick answer. No write job exists, so /jobs/1 is 404.
      if (r.status !== (path === "/api/jobs/1" ? 404 : 200)) {
        slow.push(`${path} answered ${r.status}`);
        break;
      }
      ms.push(r.ms);
    }
    const p95 = ms.length ? percentile(ms, 95) : 0;
    if (p95 > worst.p95) worst = { path, p95 };
    if (p95 > BUDGET.apiWarmP95Ms) slow.push(`${path} p95 ${round(p95)} ms`);
  }
  const shown = worst.path.replace(/(\/clients\/)[^/]+/, "$1:mac");
  check(
    cached.length > 0 && slow.length === 0,
    `warm GET /api/* p95 <= ${BUDGET.apiWarmP95Ms} ms: ${cached.length} routes, slowest ${shown} ${round(worst.p95)} ms` +
      (slow.length ? `, broken: ${slow.join(", ")}` : ""),
  );

  if (process.platform === "linux") {
    await readFullHistory(panel);
    await sleep(IDLE_SETTLE_MS);
    const status = readFileSync(`/proc/${panel.child.pid}/status`, "utf8");
    const rss = Number(/VmRSS:\s+(\d+)/.exec(status)![1]) / 1024;
    check(
      rss <= BUDGET.idleRssMB,
      `idle RSS <= ${BUDGET.idleRssMB} MB (30 days of history loaded): ${round(rss)} MB`,
    );
  } else console.log("skip idle RSS: needs /proc (Linux)");

  // What index.html loads before anything renders.
  const html = await get("/");
  const assets = [...html.body.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map(
    (m) => m[1]!,
  );
  const bad: string[] = [];
  for (const path of assets) {
    const r = await get(path);
    const cache = String(r.headers["cache-control"]);
    if (r.status !== 200 || r.headers["content-encoding"] !== "gzip" || !/immutable/.test(cache)) {
      bad.push(`${path} (${r.status}, ${r.headers["content-encoding"] ?? "plain"}, ${cache})`);
    }
  }
  check(
    assets.some((a) => a.endsWith(".js")) && bad.length === 0,
    `entry assets gzip + immutable: ${assets.length} files` +
      (bad.length ? `, broken: ${bad.join(", ")}` : ""),
  );
} finally {
  await panel.stop();
}

if (failures.length) {
  console.error(`perf:check failed: ${failures.length} budget(s)`);
  process.exit(1);
}
console.log("perf:check passed");
