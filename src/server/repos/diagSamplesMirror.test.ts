import { afterAll, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { diagSamples } from "../db/schema.ts";
import { limits } from "../limits.ts";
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

describe("diagSamplesRepo mirror, more than one chunk", () => {
  const big = makeTempDb();
  afterAll(() => big.cleanup());

  it("keeps every column through loading, growing and trimming", () => {
    const n = 2 * limits.diagHistoryMirrorChunkRows + 1;
    diagSamplesRepo.range(big.db, 0, n); // mirrored while empty, so the rows below grow it
    big.db.$client.transaction(() => {
      for (let ts = 0; ts < n; ts++) {
        diagSamplesRepo.insert(
          big.db,
          sample(ts, {
            inetStatus: ts % 2 ? "online" : null,
            dnsLoss: ts % 3 ? 0 : null,
            v6Ms: ts,
          }),
        );
      }
    })();
    const table = () => big.db.select().from(diagSamples).orderBy(diagSamples.ts).all();
    expect(diagSamplesRepo.range(big.db, 0, n)).toEqual(table());
    expect(diagSamplesRepo.deleteBefore(big.db, n, 5)).toBe(5);
    diagSamplesRepo.insert(big.db, sample(n, { linkStatus: "plugged" }));
    expect(diagSamplesRepo.range(big.db, 0, n)).toEqual(table());
  });
});
