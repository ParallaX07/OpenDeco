// Loads the redacted Phase 0 replies the fake Deco serves: one JSON per read
// opcode (`0x400f_DEVICE_LIST_GET.json`, the `result` object of the reply) and
// `tdp.json` (the TDP discovery result). Made by scripts/fixtures/redact.ts.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const FIXTURES_DIR = join(import.meta.dirname, "..", "fixtures");

export type Fixtures = {
  // opcode -> the `result` of the read
  reads: ReadonlyMap<number, unknown>;
  tdp: Record<string, unknown>;
};

export function loadFixtures(dir = FIXTURES_DIR): Fixtures {
  const reads = new Map<number, unknown>();
  let tdp: Record<string, unknown> = {};
  for (const file of readdirSync(dir).toSorted()) {
    if (!file.endsWith(".json")) continue;
    const doc: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"));
    if (file === "tdp.json") {
      tdp = doc as Record<string, unknown>;
      continue;
    }
    const match = /^0x([0-9a-f]{4})_/i.exec(file);
    if (match) reads.set(Number.parseInt(match[1]!, 16), doc);
  }
  return { reads, tdp };
}
