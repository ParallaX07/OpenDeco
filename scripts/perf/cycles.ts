// Router reads per poll cycle, on the fake Deco. The server has no poller: the open
// screen polls the API and the read layer fetches what has expired. A "fast" cycle
// is one where the 30 s reads expired, a "slow" one where everything did (5 min).
// Wall time is the panel's request gap plus the fake's answer, NOT the M4's.
// vp run perf:cycles (about 2 minutes)
import { FAST_READS } from "../../src/server/features/reads.ts";
import { getRoutes, inProcessPanel } from "./app.ts";
import { round, save, sleep } from "./lib.ts";

const panel = await inProcessPanel();
const { port, reads } = panel.wiring;
const read = port.read.bind(port);
let log: { name: string; bytes: number }[] = [];
const names = new Set<string>();
port.read = async (name, opts) => {
  const value = await read(name, opts);
  names.add(name);
  log.push({ name, bytes: Buffer.byteLength(JSON.stringify(value) ?? "") });
  return value;
};

async function cycle(paths: string[], expired: Iterable<string>) {
  reads.invalidate(...expired);
  log = [];
  const t = performance.now();
  await Promise.all(paths.map(async (p) => panel.get(p)));
  return {
    reads: log.length,
    wallMs: round(performance.now() - t, 0),
    replyBytes: log.reduce((n, r) => n + r.bytes, 0),
    names: log.map((r) => r.name),
  };
}

try {
  const routes = await getRoutes(panel);
  for (const p of routes) await panel.get(p); // warm, and learn the read names
  const mac = routes.find((p) => /\/clients\/[^/]+$/.test(p))!;
  const screens: Record<string, string[]> = {
    "overview screen": ["/api/overview/internet", "/api/clients", "/api/overview/nodes"],
    "clients screen": ["/api/clients", "/api/client-isolation"],
    "client detail": ["/api/clients", mac, `${mac}/access`, `${mac}/meta`],
    ...Object.fromEntries(routes.map((p) => [p.replace(/(\/clients\/)[^/]+/, "$1:mac"), [p]])),
  };
  const rows: Record<string, unknown> = {};
  for (const [label, paths] of Object.entries(screens)) {
    for (const p of paths) await panel.get(p);
    const fast = await cycle(paths, FAST_READS);
    const slow = await cycle(paths, names);
    if (slow.reads > 0) rows[label] = { fast, slow };
  }
  // No screen open: the history loop and the scheduler must not read the Deco.
  log = [];
  await sleep(65_000);
  const idle = { seconds: 65, reads: log.length };
  save("cycles.json", { date: new Date().toISOString(), rows, idle });
  console.table(
    Object.fromEntries(
      Object.entries(rows as Record<string, Record<string, Awaited<ReturnType<typeof cycle>>>>).map(
        ([k, { fast, slow }]) => [
          k,
          {
            fastReads: fast!.reads,
            fastMs: fast!.wallMs,
            fastBytes: fast!.replyBytes,
            slowReads: slow!.reads,
            slowMs: slow!.wallMs,
            slowBytes: slow!.replyBytes,
          },
        ],
      ),
    ),
  );
  console.log("idle", idle);
} finally {
  await panel.stop();
}
