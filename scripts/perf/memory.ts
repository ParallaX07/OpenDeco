// RSS and CPU of the built server (the fake Deco runs inside it): idle after every
// route was hit once, then under load. Linux only (/proc). vp run perf:memory
import { readFileSync } from "node:fs";
import { getRoutes, inProcessPanel } from "./app.ts";
import { readFullHistory, round, save, sleep, startPanel } from "./lib.ts";

const inside = await inProcessPanel();
const routes = await getRoutes(inside);
await inside.stop();

const panel = await startPanel(undefined, {}, { history: true });
const pid = panel.child.pid!;
const rssMB = () =>
  Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))![1]) / 1024;
// utime + stime in clock ticks (100 per second on Linux).
const cpuS = () => {
  const f = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ");
  return (Number(f[11]) + Number(f[12])) / 100;
};
const hit = (path: string) =>
  fetch(panel.base + path, { headers: { cookie: panel.cookie } }).then((r) => r.arrayBuffer());

async function measure(seconds: number, load: number) {
  const until = Date.now() + seconds * 1000;
  const cpu = cpuS();
  const t = performance.now();
  let requests = 0;
  let peak = rssMB();
  const workers = Array.from({ length: load }, async (_, w) => {
    for (let i = w; Date.now() < until; i++, requests++) await hit(routes[i % routes.length]!);
  });
  while (Date.now() < until) {
    await sleep(500);
    peak = Math.max(peak, rssMB());
  }
  await Promise.all(workers);
  const wall = (performance.now() - t) / 1000;
  return {
    seconds,
    concurrency: load,
    requestsPerSecond: round(requests / wall, 0),
    rssEndMB: round(rssMB()),
    rssPeakMB: round(peak),
    cpuPercent: round(((cpuS() - cpu) / wall) * 100),
  };
}

try {
  for (const p of routes) await hit(p);
  await readFullHistory(panel);
  await sleep(30_000);
  const idle = await measure(60, 0);
  const load = await measure(30, 8);
  await sleep(30_000);
  const after = await measure(30, 0);
  const result = { date: new Date().toISOString(), node: process.version, idle, load, after };
  save("memory.json", result);
  console.table({ idle, load, after });
} finally {
  await panel.stop();
}
