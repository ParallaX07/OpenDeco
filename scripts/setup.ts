// setup -- asks a few questions and writes .env, so nobody has to by hand.
//
//   node dist/server/setup.mjs [folder] [--docker]     (folder: the current one)
//
// --docker: for a Compose install; prints the compose command instead of
// writing start-mode. It never connects or logs in to the Deco.

import { resolve } from "node:path";
import { Cancelled } from "../src/server/setup/prompt.ts";
import { installDir, setupHere } from "../src/server/setup/run.ts";

const args = process.argv.slice(2);
const docker = args.includes("--docker");
const folders = args.filter((a) => !a.startsWith("--"));
const unknown = args.filter((a) => a.startsWith("--") && a !== "--docker");
if (unknown.length > 0 || folders.length > 1) {
  console.error("usage: setup [folder] [--docker]");
  process.exit(2);
}

const install = installDir(import.meta.dirname);
const folder = resolve(folders[0] ?? ".");
const start =
  process.platform === "win32"
    ? 'Stop the panel if it is running, then double-click "Start Deco Panel" (or run: npm run launch).'
    : "Stop the panel if it is running, then start it: npm run launch";

try {
  await setupHere({
    folder,
    install,
    docker,
    // start-mode is read from the panel's own folder only.
    startHint:
      folder === install
        ? start
        : `Copy .env and start-mode from ${folder} to ${install}, then: ${start}`,
  });
} catch (err) {
  if (err instanceof Cancelled) {
    console.error("\nStopped. Nothing was changed.");
    process.exit(130);
  }
  console.error(`Setup failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
