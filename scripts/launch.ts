// launch -- the double-click start: runs setup the first time, then the panel in
// this same process, and opens the browser.
//
//   node dist/server/launch.mjs [--no-browser]

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { localHostNets } from "../src/server/hostNets.ts";
import { limits } from "../src/server/limits.ts";
import { fallbackHost, isPrivateV4, modeFromStartMode } from "../src/server/setup/choices.ts";
import { Cancelled } from "../src/server/setup/prompt.ts";
import { installDir, setupHere } from "../src/server/setup/run.ts";
import { START_MODE_FILE } from "../src/server/setup/wizard.ts";

const browser = !process.argv.includes("--no-browser");

function fail(message: string): never {
  console.error(`\n${message}`);
  process.exit(1);
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

function openBrowser(url: string): void {
  if (!browser) return;
  // rundll32, not `cmd /c start`: no shell reads the address.
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : [undefined, []];
  if (command === undefined) return;
  execFile(command, args as string[], { windowsHide: true }, (err) => {
    if (err) console.log(`Open ${url} in your browser.`);
  });
}

// The mode of the panel answering there, if one is.
async function runningMode(url: string): Promise<string | undefined> {
  try {
    const res = await fetch(`${url}/api/health`, {
      signal: AbortSignal.timeout(limits.launchHealthTimeoutMs),
    });
    const body = (await res.json()) as { ok?: unknown; decoMode?: unknown };
    return body.ok === true && typeof body.decoMode === "string" ? body.decoMode : undefined;
  } catch {
    return undefined;
  }
}

const install = installDir(import.meta.dirname);
process.chdir(install);

if (!existsSync(".env") || !existsSync(START_MODE_FILE)) {
  try {
    await setupHere({ folder: install, install, docker: false });
  } catch (err) {
    if (err instanceof Cancelled) fail("Stopped before the setup was done.");
    fail(`Setup failed: ${messageOf(err)}`);
  }
  // The wizard may have read piped answers: let go of the input.
  process.stdin.pause();
}

const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);
const file = parseEnv(read(".env") ?? "");
process.env.NODE_ENV = "production";
process.env.DECO_MODE ??= modeFromStartMode(read(START_MODE_FILE));

let host = (process.env.HOST ?? file.HOST ?? "").trim();
const port = (process.env.PORT ?? file.PORT ?? "47780").trim();
if (process.platform === "darwin" && process.env.DECO_MODE === "live") {
  fail("Only the demo is supported on a Mac. Run setup again and choose the demo.");
}

// Started with the computer, the panel can be here before the network is.
const waitUntil = Date.now() + limits.launchAddressWaitMs;
let moved: string | undefined;
for (let told = false; isPrivateV4(host); told = true) {
  const nets = localHostNets();
  moved = fallbackHost(host, nets);
  if (moved !== undefined || nets.some((n) => n.ip === host) || Date.now() >= waitUntil) break;
  if (!told) console.log(`Waiting for this computer to get its address ${host}...`);
  await sleep(limits.launchAddressGapMs);
}
if (moved !== undefined) {
  console.log(`This computer's address changed from ${host} to ${moved}: using ${moved} for now.`);
  console.log(`Run setup again to save it, and reserve it in the Deco app (Address Reservation).`);
  host = process.env.HOST = moved;
}
// Every address: this computer reaches it on loopback (Windows cannot open 0.0.0.0).
const reach = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host;
const url = `http://${reach.includes(":") ? `[${reach}]` : reach}:${port}`;

const running = host === "" ? undefined : await runningMode(url);
if (running !== undefined) {
  if (running !== process.env.DECO_MODE) {
    const name = (mode: string | undefined) => (mode === "live" ? "your real Deco" : "the demo");
    fail(
      `The panel is already running with ${name(running)}, but you chose ${name(process.env.DECO_MODE)}. ` +
        "Stop it first (Ctrl+C in its window), then start again.",
    );
  }
  console.log(`Deco Panel is already running at ${url}`);
  openBrowser(url);
  process.exit(0);
}

// Registered before the server's own handler, which only logs the stack.
process.on("uncaughtException", (err: NodeJS.ErrnoException) => {
  // Windows answers EACCES for a port it has reserved.
  if (err.code === "EADDRINUSE" || err.code === "EACCES") {
    // WSL with mirrored networking holds ports 44620-48715 while it runs.
    const wsl =
      process.platform === "win32"
        ? " If Docker Desktop or WSL is running, it may be holding the port: PORT=8780 avoids it."
        : "";
    fail(`Port ${port} is already in use. Set a different PORT in the .env file.${wsl}`);
  }
});

console.log(
  `Starting Deco Panel (${process.env.DECO_MODE === "live" ? "your real Deco" : "demo"})...`,
);
try {
  // Computed so it stays a separate file, run in this process: its signal
  // handlers release the Deco session when the window is closed.
  await import(pathToFileURL(join(import.meta.dirname, "index.mjs")).href);
} catch (err) {
  fail(`Deco Panel could not start: ${messageOf(err)}`);
}

const deadline = Date.now() + limits.launchStartTimeoutMs;
let up = false;
while (!(up = (await runningMode(url)) !== undefined) && Date.now() < deadline)
  await sleep(limits.launchHealthGapMs);
if (up) {
  console.log(`\nDeco Panel is running at ${url}`);
  console.log("Keep this window open while you use it. Close it with Ctrl+C.");
  openBrowser(url);
} else console.log(`\nDeco Panel has not answered at ${url} yet. Keep this window open.`);
