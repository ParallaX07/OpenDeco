// Who may name the gate's internal write fields. A caller that could set
// `rollbackOf`, or point a spec at a job it did not queue, could aim a restore at
// the wrong state. The old part-way fields (one job per request) are gone: a
// change of several requests is one job now, so none of them may come back.
// Turning IPv6 on is no longer refused by the panel or the gate (it is watched and
// reverted towards off instead), so the gate has no switch for it.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vite-plus/test";

const ROOT = join(import.meta.dirname, "../../..");

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : sources(rel);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [rel] : [];
  });
}

const files = [...sources("src"), ...sources("scripts")];
const naming = (word: RegExp) =>
  files
    .filter((f) => word.test(readFileSync(join(ROOT, f), "utf8")))
    .map((f) => relative(".", f).replaceAll("\\", "/"))
    .sort();

describe("scans", () => {
  it("rollbackOf is named only by the gate and the table that stores it", () => {
    expect(naming(/rollbackOf/)).toEqual(["src/server/db/schema.ts", "src/server/gate/jobs.ts"]);
  });

  it("restoreBase, requiresDone, restoreFirst and unwatched are gone", () => {
    expect(naming(/restoreBase|requiresDone|restoreFirst|\bunwatched\b/)).toEqual([]);
  });

  it("the IPv6-on refusal is gone from the panel and the gate; only the live change script keeps its own flag", () => {
    expect(naming(/IPV6_ON_BLOCKED/)).toEqual([]);
    expect(naming(/allowIpv6On/)).toEqual(["scripts/live/ipv6-change.ts"]);
  });
});
