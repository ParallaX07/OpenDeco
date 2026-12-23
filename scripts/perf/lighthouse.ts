// Lighthouse (performance only) for the main screens of the built panel on the fake
// Deco. vp run perf:lighthouse [-- <name filter>] (needs Chrome; `vp dlx` fetches Lighthouse)
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { OUT, round, save, startPanel } from "./lib.ts";

const run = promisify(execFile);
const only = process.argv.slice(2).find((a) => a !== "--");

const panel = await startPanel();
const tmp = mkdtempSync(join(tmpdir(), "deco-lh-"));
// A file, so the session cookie is not on a command line.
const headers = join(tmp, "headers.json");
writeFileSync(headers, JSON.stringify({ Cookie: panel.cookie }), { mode: 0o600 });
mkdirSync(join(OUT, "lighthouse"), { recursive: true });

const api = async (path: string) =>
  (await fetch(panel.base + path, { headers: { cookie: panel.cookie } })).json();
const { nodes } = (await api("/api/overview/nodes")) as { nodes: { id: string }[] };
const pages: Record<string, string> = {
  overview: "/",
  clients: "/clients",
  node: `/nodes/${encodeURIComponent(nodes[0]!.id)}`,
  more: "/more",
  "wifi-settings": "/more/wifi-settings",
  "network-diagnostics": "/more/network-diagnostics",
  "connection-history": "/more/connection-history",
  "monthly-report": "/more/monthly-report",
};
const profiles: Record<string, string[]> = {
  // Lighthouse's default: slow 4G and a 4x slower CPU, simulated.
  mobile: [],
  // The budget's setting: the same slow CPU on a LAN Wi-Fi link.
  "lan-phone": [
    "--throttling.rttMs=10",
    "--throttling.throughputKbps=30000",
    "--throttling.cpuSlowdownMultiplier=4",
  ],
  desktop: ["--preset=desktop"],
};

try {
  const rows = [];
  for (const [page, path] of Object.entries(pages)) {
    if (only && !page.includes(only)) continue;
    // Warm the server's read cache: the budget is for a screen with cached data.
    const warm = ["overview/internet", "overview/nodes", "clients", "nodes", "wifi", "report"];
    for (const p of warm.map((w) => `/api/${w}`)) {
      await api(p);
    }
    for (const [profile, flags] of Object.entries(profiles)) {
      const out = join(OUT, "lighthouse", `${page}.${profile}.json`);
      await run(
        "vp",
        [
          "dlx",
          "lighthouse",
          panel.base + path,
          "--only-categories=performance",
          "--output=json",
          `--output-path=${out}`,
          `--extra-headers=${headers}`,
          "--chrome-flags=--headless=new --no-sandbox",
          "--quiet",
          ...flags,
        ],
        {
          env: { ...process.env, CHROME_PATH: process.env.CHROME_PATH ?? "/usr/bin/google-chrome" },
          maxBuffer: 32 * 1024 * 1024,
        },
      );
      // The report repeats the request headers: drop the cookie before keeping it.
      const report = JSON.parse(readFileSync(out, "utf8"));
      report.configSettings.extraHeaders = null;
      writeFileSync(out, JSON.stringify(report));
      const n = (id: string) => report.audits[id]?.numericValue as number | undefined;
      const row = {
        page,
        profile,
        finalPath: new URL(report.finalDisplayedUrl).pathname.split("/").slice(0, 3).join("/"),
        score: Math.round(report.categories.performance.score * 100),
        fcpMs: round(n("first-contentful-paint")!, 0),
        lcpMs: round(n("largest-contentful-paint")!, 0),
        tbtMs: round(n("total-blocking-time")!, 0),
        cls: round(n("cumulative-layout-shift")!, 3),
        kb: round(n("total-byte-weight")! / 1024, 0),
        lighthouse: report.lighthouseVersion as string,
      };
      console.log(JSON.stringify(row));
      rows.push(row);
    }
  }
  save("lighthouse.json", { date: new Date().toISOString(), rows });
  console.table(rows);
} finally {
  rmSync(tmp, { recursive: true, force: true });
  await panel.stop();
}
