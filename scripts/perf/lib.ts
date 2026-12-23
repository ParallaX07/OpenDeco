// Shared by the perf scripts. They only ever run the fake Deco: nothing here can
// reach a router, and every run uses its own temp database (never ./data's).
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { hashPassword } from "../../src/server/auth/password.ts";
import { CSRF_HEADER } from "../../src/shared/schemas/auth.ts";

if (process.env.DECO_MODE === "live") {
  console.error("perf scripts run against the fake Deco only; unset DECO_MODE=live");
  process.exit(1);
}

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const OUT = join(ROOT, "data", "perf"); // git-ignored

export function save(name: string, data: unknown): void {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, name), JSON.stringify(data, null, 2));
  console.log(`saved data/perf/${name}`);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const round = (n: number, d = 1) => Number(n.toFixed(d));
export const percentile = (xs: number[], p: number) =>
  xs.toSorted((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)]!;

export type Panel = { base: string; cookie: string; child: ChildProcess; stop(): Promise<void> };

// The production build (`vp build && vp run build:server`) on a fake Deco, logged in.
export async function startPanel(
  port = 47799,
  extraEnv: Record<string, string> = {},
): Promise<Panel> {
  const server = join(ROOT, "dist/server/index.mjs");
  if (!existsSync(server) || !existsSync(join(ROOT, "dist/client/index.html"))) {
    throw new Error("build first: vp build && vp run build:server");
  }
  const dir = mkdtempSync(join(tmpdir(), "deco-perf-"));
  const password = "perf-panel-password";
  // A temp cwd so no .env is loaded, and only these variables.
  const child = spawn(process.execPath, [server], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "production",
      DECO_MODE: "fake",
      HOST: "127.0.0.1",
      PORT: String(port),
      DATA_DIR: join(dir, "data"),
      CLIENT_DIR: join(ROOT, "dist/client"),
      MIGRATIONS_DIR: join(ROOT, "drizzle"),
      PANEL_PASSWORD_HASH: await hashPassword(password),
      ...extraEnv,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const base = `http://127.0.0.1:${port}`;
  const stop = async () => {
    if (child.exitCode === null) {
      const gone = new Promise((r) => child.once("exit", r));
      child.kill("SIGTERM");
      await gone;
    }
    rmSync(dir, { recursive: true, force: true });
  };
  for (let i = 0; ; i++) {
    await sleep(100);
    if (child.exitCode !== null || i > 100) {
      await stop();
      throw new Error("the panel did not start");
    }
    if (
      await fetch(`${base}/api/health`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
  }
  const res = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { [CSRF_HEADER]: "1", "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) {
    await stop();
    throw new Error(`panel login failed: ${res.status}`);
  }
  return { base, cookie, child, stop };
}
