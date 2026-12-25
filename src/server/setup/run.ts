// runSetup wired to this computer: the terminal, its networks and the Deco discovery.

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { discover } from "../deco/tdp.ts";
import { localHostNets } from "../hostNets.ts";
import { terminalIo } from "./prompt.ts";
import { runSetup, type SetupResult } from "./wizard.ts";

// The folder holding package.json, above the script (dist/server or scripts).
export function installDir(from: string): string {
  let dir = from;
  while (!existsSync(join(dir, "package.json")) && dirname(dir) !== dir) dir = dirname(dir);
  return dir;
}

export function setupHere(options: {
  folder: string;
  install: string;
  docker: boolean;
  startHint?: string;
}): Promise<SetupResult> {
  return runSetup({
    folder: options.folder,
    templatePath: join(options.install, ".env.example"),
    docker: options.docker,
    startHint: options.startHint,
    platform: process.platform,
    io: terminalIo(),
    discover: (host) => discover(host),
    nets: localHostNets,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
}
