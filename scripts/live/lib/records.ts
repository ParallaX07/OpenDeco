// The run records of the live scripts that keep state between steps (live:lan, live:dhcp): one
// JSON file per run in data/<name>-verify/, named by its UTC start time and the step, so the
// files sort oldest first. A record holds only what the step needs next (an id, the value before
// a change) and never a secret or a MAC.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Rec = Record<string, unknown>;
export const isRec = (v: unknown): v is Rec =>
  v !== null && typeof v === "object" && !Array.isArray(v);

// Writes `<UTC start>-<step>.json` with `startedAtUtc` added; returns the path.
export function writeRecord(dir: string, startedAt: number, step: string, rec: Rec): string {
  mkdirSync(dir, { recursive: true });
  const iso = new Date(startedAt).toISOString();
  const file = join(dir, `${iso.replace(/[:.]/g, "-")}-${step}.json`);
  writeFileSync(
    file,
    `${JSON.stringify({ startedAtUtc: iso, startedAt, step, ...rec }, null, 2)}\n`,
  );
  return file;
}

// Every readable record, oldest first (unreadable files are skipped).
export function readRecords(dir: string): Rec[] {
  let files: string[];
  try {
    files = readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .sort();
  } catch {
    return [];
  }
  const out: Rec[] = [];
  for (const f of files) {
    try {
      const rec: unknown = JSON.parse(readFileSync(join(dir, f), "utf8"));
      if (isRec(rec)) out.push(rec);
    } catch {
      // not a record
    }
  }
  return out;
}

export const jobDone = (rec: Rec): boolean => isRec(rec.job) && rec.job.state === "done";

// The newest record of an `open` step that no later `close` step (job done) has closed, or
// undefined. `opens` says whether a record of the open step counts (e.g. it holds an id).
export function openRecord(
  recs: readonly Rec[],
  open: string,
  close: string,
  opens: (r: Rec) => boolean = () => true,
): Rec | undefined {
  let cur: Rec | undefined;
  for (const r of recs) {
    if (r.step === open && opens(r)) cur = r;
    else if (r.step === close && jobDone(r)) cur = undefined;
  }
  return cur;
}
