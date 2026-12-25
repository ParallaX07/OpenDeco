// smoke-windows -- unzips opendeco-windows.zip into a path with spaces, "&" and
// parentheses, starts it through "Start Deco Panel.cmd" in demo mode on loopback,
// with no installed Node on PATH, and waits for /api/health. Windows only.
//
//   node --experimental-strip-types scripts/smoke-windows.ts [zip] [port]

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const zip = resolve(
  process.argv[2] ?? join(import.meta.dirname, "..", "dist", "bundle", "opendeco-windows.zip"),
);
const port = Number(process.argv[3] ?? 47793);
const system32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");

// Something else already listening would pass the health check for us.
await new Promise<void>((done, fail) => {
  const probe = createServer()
    .once("error", fail)
    .listen(port, "127.0.0.1", () => probe.close(() => done()));
});

const temp = mkdtempSync(join(tmpdir(), "opendeco smoke & (test)-"));
execFileSync(join(system32, "tar.exe"), ["-xf", zip], { cwd: temp, stdio: "inherit" });
const app = join(temp, "Deco Panel");
writeFileSync(join(app, ".env"), `HOST=127.0.0.1\nPORT=${port}\n`);
writeFileSync(join(app, "start-mode"), "fake\n");

// These win over .env, so none may leak in from this shell.
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^(path|host|port|deco_mode|deco_writes|node_.*|data_dir)$/i.test(name),
  ),
);
const child = spawn(
  join(system32, "cmd.exe"),
  ["/d", "/s", "/c", `""${join(app, "Start Deco Panel.cmd")}" --no-browser"`],
  {
    // Run from elsewhere: the .cmd has to find its own folder.
    cwd: tmpdir(),
    env: { ...env, PATH: system32 },
    // No input, so a "pause" after an error ends at once.
    stdio: ["ignore", "inherit", "inherit"],
    windowsVerbatimArguments: true,
  },
);

let health: unknown;
try {
  for (let i = 0; i < 60 && child.exitCode === null; i++) {
    await sleep(1000);
    try {
      health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
      break;
    } catch {
      // not listening yet
    }
  }
} finally {
  if (child.exitCode === null)
    execFileSync(join(system32, "taskkill.exe"), ["/pid", String(child.pid), "/t", "/f"]);
}
// Windows holds the files for a moment after the processes go.
rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });

if ((health as { decoMode?: string } | undefined)?.decoMode !== "fake") {
  console.error(`smoke test failed: /api/health answered ${JSON.stringify(health)}`);
  process.exit(1);
}
console.log(`smoke test passed: ${JSON.stringify(health)}`);
