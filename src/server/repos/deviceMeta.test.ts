import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { deviceMeta } from "../db/schema.ts";
import { deviceMetaRepo, macHash } from "./deviceMetaRepo.ts";

let t: ReturnType<typeof makeTempDb>;
beforeEach(() => void (t = makeTempDb()));
afterEach(() => t.cleanup());

it("stores meta under a hash and finds it by any form of the MAC", () => {
  const meta = { alias: "Kitchen", notes: "n", tags: ["a"], protected: false };
  deviceMetaRepo.set(t.db, "AA-BB-CC-DD-EE-FF", meta, 1);
  expect(deviceMetaRepo.get(t.db, "aa:bb:cc:dd:ee:ff")).toEqual(meta);
  const rows = t.db.select().from(deviceMeta).all();
  expect(rows).toHaveLength(1);
  expect(rows[0]!.macHash).toBe(macHash("AA-BB-CC-DD-EE-FF"));
  expect(JSON.stringify(rows)).not.toMatch(/aa.?bb.?cc/i);
});

it("deletes the row when everything is empty", () => {
  deviceMetaRepo.set(
    t.db,
    "AA-BB-CC-DD-EE-FF",
    { alias: "x", notes: null, tags: [], protected: false },
    1,
  );
  deviceMetaRepo.set(
    t.db,
    "AA-BB-CC-DD-EE-FF",
    { alias: null, notes: null, tags: [], protected: false },
    2,
  );
  expect(deviceMetaRepo.get(t.db, "AA-BB-CC-DD-EE-FF")).toBeUndefined();
});

it("keeps a protected flag on its own and reads it by any MAC form", () => {
  const only = { alias: null, notes: null, tags: [], protected: true };
  deviceMetaRepo.set(t.db, "AA-BB-CC-DD-EE-FF", only, 1);
  expect(deviceMetaRepo.get(t.db, "aa:bb:cc:dd:ee:ff")).toEqual(only);
  expect(deviceMetaRepo.isProtected(t.db, "aa:bb:cc:dd:ee:ff")).toBe(true);
  expect(deviceMetaRepo.isProtected(t.db, "11-22-33-44-55-66")).toBe(false);
});
