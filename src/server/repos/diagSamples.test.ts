import { afterAll, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { limits } from "../limits.ts";
import { diagSamplesRepo } from "./diagSamplesRepo.ts";
import { sample } from "./diagSamplesFixture.ts";
import { retentionRepo } from "./retentionRepo.ts";

const t = makeTempDb();
afterAll(() => t.cleanup());

describe("diagSamplesRepo", () => {
  it("stores, reads a range oldest first and replaces a repeated ts", () => {
    diagSamplesRepo.insert(t.db, sample(3_000, { v4Ms: 12.5, v4Loss: 0 }));
    diagSamplesRepo.insert(t.db, sample(1_000, { inetStatus: "online" }));
    diagSamplesRepo.insert(t.db, sample(3_000, { v4Ms: 20, v4Loss: 33 }));
    const rows = diagSamplesRepo.range(t.db, 1_000, 3_000);
    expect(rows.map((r) => r.ts)).toEqual([1_000, 3_000]);
    expect(rows[1]).toMatchObject({ v4Ms: 20, v4Loss: 33, decoMs: null });
    expect(diagSamplesRepo.range(t.db, 1_001, 2_999)).toEqual([]);
  });

  it("the retention sweep drops samples older than the retention only", () => {
    const now = 10 * limits.diagHistoryRetentionMs;
    diagSamplesRepo.insert(t.db, sample(now - limits.diagHistoryRetentionMs - 1));
    diagSamplesRepo.insert(t.db, sample(now - 1_000));
    const out = retentionRepo.sweep(t.db, now);
    expect(out.diagSamples).toBeGreaterThanOrEqual(1);
    expect(
      diagSamplesRepo.range(t.db, now - 2 * limits.diagHistoryRetentionMs, now).map((r) => r.ts),
    ).toEqual([now - 1_000]);
  });
});
