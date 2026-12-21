// The run records live:lan and live:dhcp keep between steps (scripts/live/lib/records.ts).

import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { openRecord, readRecords, writeRecord } from "../../../scripts/live/lib/records.ts";

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "deco-rec-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("run records", () => {
  it("are named by their UTC start time, carry it, and read back oldest first", () => {
    writeRecord(dir, Date.UTC(2026, 11, 22, 9, 5, 7, 123), "pf-remove", { n: 2 });
    writeRecord(dir, Date.UTC(2026, 11, 21, 18, 0, 0, 0), "pf-add", { n: 1 });
    expect(readdirSync(dir)).toEqual([
      "2026-12-21T18-00-00-000Z-pf-add.json",
      "2026-12-22T09-05-07-123Z-pf-remove.json",
    ]);
    const recs = readRecords(dir);
    expect(recs.map((r) => r.n)).toEqual([1, 2]);
    expect(recs[0]).toMatchObject({ startedAtUtc: "2026-12-21T18:00:00.000Z", step: "pf-add" });
  });

  it("skip files that are not records and a missing directory", () => {
    writeFileSync(join(dir, "junk.json"), "{nope");
    writeFileSync(join(dir, "list.json"), "[]");
    expect(readRecords(dir)).toEqual([]);
    expect(readRecords(join(dir, "none"))).toEqual([]);
  });

  it("openRecord: an add stays open until a done remove closes it; a failed remove does not", () => {
    const add = { step: "pf-add", id: "1" };
    const rm = (state: string) => ({ step: "pf-remove", job: { state } });
    expect(openRecord([add], "pf-add", "pf-remove")).toBe(add);
    expect(openRecord([add, rm("failed")], "pf-add", "pf-remove")).toBe(add);
    expect(openRecord([add, rm("done")], "pf-add", "pf-remove")).toBeUndefined();
    const again = { step: "pf-add", id: "2" };
    expect(openRecord([add, rm("done"), again], "pf-add", "pf-remove")).toBe(again);
    // an add that holds no id (it never reached the list) is not open
    expect(
      openRecord([{ step: "pf-add" }], "pf-add", "pf-remove", (r) => "id" in r),
    ).toBeUndefined();
  });
});
