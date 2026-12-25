// bundle -- packs the built panel into dist/bundle/opendeco-server.tar.gz, which
// runs on any platform with Node: unpack, `npm ci --omit=dev`, `npm start`.
//
//   vp build && vp run build:server && vp run bundle
//
// Needs `npm` (to write the bundle's lock file) and `tar`.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const root = join(import.meta.dirname, "..");
const out = join(root, "dist", "bundle");
const stage = join(out, "opendeco");
const archive = "opendeco-server.tar.gz";

// From the repository to the same path in the bundle.
const files = [
  "dist/client",
  "dist/server",
  "dist/fixtures",
  "drizzle",
  ".env.example",
  "LICENSE",
  "NOTICE",
  "README.md",
  "docs/safety.md",
  "docs/settings.md",
  "docs/backups.md",
  "docs/install-windows.md",
  "docs/install-linux.md",
  "docs/install-docker.md",
  "deploy/opendeco.service",
];

const built = [
  "dist/client/index.html",
  "dist/server/index.mjs",
  "dist/server/hash-password.mjs",
  "dist/server/setup.mjs",
  "dist/server/launch.mjs",
];
const missing = [...files, ...built].filter((f) => !existsSync(join(root, f)));
if (missing.length > 0) {
  console.error(`missing: ${missing.join(", ")} (run vp build && vp run build:server first)`);
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
for (const f of files) cpSync(join(root, f), join(stage, f), { recursive: true });

// The README links to pages that are not in the bundle: point those at GitHub.
const readme = join(stage, "README.md");
const repo = "https://github.com/ParallaX07/OpenDeco";
writeFileSync(
  readme,
  readFileSync(readme, "utf8")
    .replaceAll("](docs/images/", `](${repo}/raw/main/docs/images/`)
    .replaceAll(/\]\(docs\/([\w.-]+\.md)/g, (link, file: string) =>
      files.includes(`docs/${file}`) ? link : `](${repo}/blob/main/docs/${file}`,
    ),
);

type Manifest = {
  name: string;
  version: string;
  license?: string;
  type: string;
  dependencies: Record<string, string>;
};
const readManifest = (dir: string) =>
  JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
const app = readManifest(root);

// The exact versions the lock file installed here.
const dependencies = Object.fromEntries(
  Object.keys(app.dependencies).map((name) => [
    name,
    readManifest(join(root, "node_modules", name)).version,
  ]),
);

const manifest = {
  name: app.name,
  version: app.version,
  license: app.license,
  private: true,
  type: app.type,
  // undici's floor.
  engines: { node: ">=22.19.0" },
  scripts: {
    // NODE_ENV is set here, not on the command line, so it works in every shell.
    // Production refuses to listen on every interface.
    start: `node --import "data:text/javascript,process.env.NODE_ENV??='production'" dist/server/index.mjs`,
    "hash-password": "node dist/server/hash-password.mjs",
    setup: "node dist/server/setup.mjs",
    launch: "node dist/server/launch.mjs",
  },
  dependencies,
};
writeFileSync(join(stage, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
// No install script is needed: better-sqlite3 ships its binaries, and ssh2 and cpu-features
// only compile optional speedups. Without this, npm 10 (Node 22) compiles better-sqlite3
// anyway, because the lock file drops its `gypfile: false`, and fails without a compiler.
writeFileSync(join(stage, ".npmrc"), "ignore-scripts=true\n");

execFileSync(
  "npm",
  ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
  // npm is a .cmd file on Windows, which needs a shell.
  { cwd: stage, stdio: "inherit", shell: process.platform === "win32" },
);
execFileSync("tar", ["-czf", archive, basename(stage)], { cwd: out, stdio: "inherit" });
console.log(join(out, archive));
