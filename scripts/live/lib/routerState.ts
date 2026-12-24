// What the Deco's owner last chose, one row per setting: data/router-state.md (private,
// git-ignored; docs/router-state.example.md shows the rows). The live scripts compare the Deco
// with it before a write, so a file that cannot be read refuses the run.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export const ROUTER_STATE_FILE = join(import.meta.dirname, "../../../data/router-state.md");

export function readRouterState(file: string = ROUTER_STATE_FILE): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    throw new Error(
      "data/router-state.md cannot be read: copy docs/router-state.example.md to " +
        "data/router-state.md and fill in what your own Deco shows; nothing sent",
    );
  }
}
