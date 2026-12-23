import { afterAll, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { diagSamples } from "../db/schema.ts";
import { diagSamplesRepo } from "./diagSamplesRepo.ts";
import { sample } from "./diagSamplesFixture.ts";

const t = makeTempDb();
afterAll(() => t.cleanup());

// range() answers from a mirror in memory: it must always equal the table.
describe("diagSamplesRepo mirror", () => {
  const table = () => t.db.select().from(diagSamples).orderBy(diagSamples.ts).all();
  const all = () => diagSamplesRepo.range(t.db, 0, 1_000_000);

  it("follows inserts, rewrites, outside appends and deletes", () => {
    for (const ts of [10, 20, 30]) diagSamplesRepo.insert(t.db, sample(ts, { v4Ms: ts }));
    expect(all()).toEqual(table());
    diagSamplesRepo.insert(t.db, sample(20, { v4Ms: 99 })); // rewrite
    diagSamplesRepo.insert(t.db, sample(5)); // older than everything mirrored
    expect(all()).toEqual(table());
    t.db.insert(diagSamples).values(sample(40)).run(); // another process (live:diagnostics)
    expect(all()).toEqual(table());
    expect(diagSamplesRepo.deleteBefore(t.db, 30, 1)).toBe(1);
    expect(all()).toEqual(table());
    expect(diagSamplesRepo.deleteBefore(t.db, 30, 100)).toBe(2);
    expect(all()).toEqual(table());
    expect(all().map((r) => r.ts)).toEqual([30, 40]);
  });
});
