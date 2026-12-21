import { afterEach, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { limits } from "../limits.ts";
import { onuLockRepo } from "./onuLockRepo.ts";
import { retentionRepo } from "./retentionRepo.ts";
import { speedTestsRepo } from "./speedTestsRepo.ts";

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

const row = (finishedAt: number) => ({
  startedAt: finishedAt - 1000,
  finishedAt,
  status: "ok",
  message: null,
  latencyMs: 12.5,
  jitterMs: 1,
  downloadMbps: 100,
  uploadMbps: 50,
  bytes: 1234,
});

describe("speedTestsRepo", () => {
  it("lists newest first and the sweep deletes runs past their retention", () => {
    const t = makeTempDb();
    cleanup = () => t.cleanup();
    const now = 10 * limits.speedTestRetentionMs;
    speedTestsRepo.insert(t.db, row(now - limits.speedTestRetentionMs - 1));
    const b = speedTestsRepo.insert(t.db, row(now - 1000));
    const c = speedTestsRepo.insert(t.db, row(now));
    expect(speedTestsRepo.recent(t.db, 10).map((r) => r.id)).toEqual([
      c.id,
      b.id,
      expect.any(Number),
    ]);
    expect(speedTestsRepo.latest(t.db)?.id).toBe(c.id);
    expect(retentionRepo.sweep(t.db, now).speedTests).toBe(1);
    expect(speedTestsRepo.recent(t.db, 10)).toHaveLength(2);
  });
});

describe("onuLockRepo", () => {
  it("is unlocked by default, survives reopening, and clears", () => {
    const t = makeTempDb();
    expect(onuLockRepo.get(t.db)).toEqual({
      locked: false,
      reason: null,
      lockedAt: null,
      passwordHash: null,
    });
    onuLockRepo.set(t.db, "login_failed", 99, "hash1");
    const reopened = t.reopen();
    cleanup = () => t.cleanup(reopened);
    expect(onuLockRepo.get(reopened)).toEqual({
      locked: true,
      reason: "login_failed",
      lockedAt: 99,
      passwordHash: "hash1",
    });
    onuLockRepo.clear(reopened);
    expect(onuLockRepo.get(reopened).locked).toBe(false);
  });
});
