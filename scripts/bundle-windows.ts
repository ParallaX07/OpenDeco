// bundle-windows -- turns the server bundle into dist/bundle/opendeco-windows.zip:
// one "Deco Panel" folder with its own node.exe and dependencies, started by
// double-clicking. Run after `vp run bundle` (or with only the tar.gz present).
//
//   node --experimental-strip-types scripts/bundle-windows.ts
//
// Needs `npm`, and `tar` (plus `zip` and `unzip` off Windows).

import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

// The newest 24 LTS release. To move it, take both values from
// https://nodejs.org/dist/<version>/SHASUMS256.txt.
const NODE_VERSION = "v24.24.0";
const NODE_ZIP = `node-${NODE_VERSION}-win-x64.zip`;
const NODE_SHA256 = "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc";

const windows = process.platform === "win32";
// Windows' own tar reads and writes zips; a GNU tar earlier on PATH does not.
const tar = windows ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";

const root = join(import.meta.dirname, "..");
const out = join(root, "dist", "bundle");
const source = join(out, "opendeco");
const staging = join(out, "windows");
const folder = "Deco Panel";
const stage = join(staging, folder);
const archive = "opendeco-windows.zip";

const run = (command: string, args: string[], cwd: string) =>
  execFileSync(command, args, { cwd, stdio: "inherit" });

if (!existsSync(source)) {
  if (!existsSync(join(out, "opendeco-server.tar.gz"))) {
    console.error("missing: dist/bundle (run vp run bundle first)");
    process.exit(1);
  }
  run(tar, ["-xzf", "opendeco-server.tar.gz"], out);
}

async function nodeZip(): Promise<string> {
  const cache = join(homedir(), ".cache", "opendeco");
  const file = join(cache, NODE_ZIP);
  const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  if (existsSync(file) && sha256(readFileSync(file)) === NODE_SHA256) return file;

  const url = `https://nodejs.org/dist/${NODE_VERSION}/${NODE_ZIP}`;
  console.log(`downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const data = Buffer.from(await res.arrayBuffer());
  const got = sha256(data);
  if (got !== NODE_SHA256)
    throw new Error(`${NODE_ZIP}: SHA-256 is ${got}, expected ${NODE_SHA256}`);
  mkdirSync(cache, { recursive: true });
  writeFileSync(`${file}.part`, data);
  renameSync(`${file}.part`, file);
  return file;
}

rmSync(staging, { recursive: true, force: true });
rmSync(join(out, archive), { force: true });
mkdirSync(stage, { recursive: true });

// Named, not "everything": a bundle that has been run here holds .env and data.
for (const f of [
  "dist",
  "drizzle",
  "docs",
  ".env.example",
  "LICENSE",
  "NOTICE",
  "README.md",
  "package.json",
  "package-lock.json",
])
  cpSync(join(source, f), join(stage, f), { recursive: true });

// The optional dependencies are ssh2's speedups, which would need a compiler.
// One string through a shell: npm is a .cmd file on Windows.
execSync("npm ci --omit=dev --omit=optional --ignore-scripts --no-bin-links --no-audit --no-fund", {
  cwd: stage,
  stdio: "inherit",
});

// What only compiling better-sqlite3, or running it elsewhere, would need.
const sqlite = join(stage, "node_modules", "better-sqlite3");
for (const f of ["deps", "src", "binding.gyp"])
  rmSync(join(sqlite, f), { recursive: true, force: true });
for (const f of readdirSync(join(sqlite, "prebuilds")))
  if (f !== "win32-x64.node") rmSync(join(sqlite, "prebuilds", f), { recursive: true });
rmSync(join(stage, "node_modules", "node-addon-api"), { recursive: true, force: true });
// An unsigned helper for PuTTY keys. The panel logs in with a password only.
rmSync(join(stage, "node_modules", "ssh2", "util", "pagent.exe"), { force: true });

const unpacked = mkdtempSync(join(tmpdir(), "opendeco-node-"));
const inZip = NODE_ZIP.replace(/\.zip$/, "");
const wanted = [`${inZip}/node.exe`, `${inZip}/LICENSE`];
const zip = await nodeZip();
if (windows) run(tar, ["-xf", zip, ...wanted], unpacked);
else run("unzip", ["-q", zip, ...wanted], unpacked);
mkdirSync(join(stage, "node"));
for (const f of ["node.exe", "LICENSE"]) cpSync(join(unpacked, inZip, f), join(stage, "node", f));
rmSync(unpacked, { recursive: true, force: true });

// CRLF whatever the checkout used: cmd.exe and Notepad expect it.
const launchers = join(root, "deploy", "windows");
for (const f of readdirSync(launchers)) {
  const text = readFileSync(join(launchers, f), "utf8");
  writeFileSync(join(stage, f), text.replace(/\r?\n/g, "\r\n"));
}

if (windows)
  run(
    join(stage, "node", "node.exe"),
    ["-e", "new (require('better-sqlite3'))(':memory:').close(); require('ssh2')"],
    stage,
  );

if (windows) run(tar, ["-a", "-cf", join("..", archive), folder], staging);
else run("zip", ["-qr", join("..", archive), folder], staging);

const megabytes = (statSync(join(out, archive)).size / 1e6).toFixed(1);
console.log(`${join(out, archive)} (${megabytes} MB, Node ${NODE_VERSION})`);
