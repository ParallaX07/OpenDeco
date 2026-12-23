import { afterEach, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { retentionRepo } from "./retentionRepo.ts";
import { snapshotsRepo } from "./snapshotsRepo.ts";

let cleanup: (() => void) | undefined;
afterEach(() => cleanup?.());

describe("snapshotsRepo", () => {
  it("never stores a PPPoE password, whoever inserts the read", () => {
    const t = makeTempDb();
    cleanup = () => t.cleanup();
    const id = snapshotsRepo.insert(t.db, {
      opcode: 0x400c,
      name: "INTERNET_GET",
      json: { ipv4: { user_info: { username: "u", password: "pw-secret-1" } } },
      readAt: 1,
      firmware: null,
    });
    expect(snapshotsRepo.get(t.db, id)?.json).toEqual({ ipv4: { user_info: { username: "u" } } });
    const raw = t.db.$client.prepare("SELECT json FROM snapshots").all();
    expect(JSON.stringify(raw)).not.toContain("pw-secret-1");
  });

  it("returns the newest snapshot of every read, by name", () => {
    const t = makeTempDb();
    cleanup = () => t.cleanup();
    const row = (opcode: number, name: string, readAt: number) => ({
      opcode,
      name,
      json: { readAt },
      readAt,
      firmware: null,
    });
    snapshotsRepo.insert(t.db, row(2, "B_GET", 30));
    snapshotsRepo.insert(t.db, row(2, "B_GET", 20));
    snapshotsRepo.insert(t.db, row(1, "A_GET", 10));
    expect(snapshotsRepo.latestPerRead(t.db).map((r) => [r.name, r.readAt])).toEqual([
      ["A_GET", 10],
      ["B_GET", 30],
    ]);
  });

  it("stores a read as JSON and returns the newest per opcode", () => {
    const t = makeTempDb();
    cleanup = () => t.cleanup();
    const result = { enable: true, nested: { a: [1, 2] } };
    expect(snapshotsRepo.latest(t.db, 0x401a)).toBeUndefined();
    snapshotsRepo.insert(t.db, {
      opcode: 0x401a,
      name: "AUTO_LED_GET",
      json: { enable: false },
      readAt: 10,
      firmware: "fw",
    });
    const id = snapshotsRepo.insert(t.db, {
      opcode: 0x401a,
      name: "AUTO_LED_GET",
      json: result,
      readAt: 20,
      firmware: null,
    });
    snapshotsRepo.insert(t.db, {
      opcode: 0x4006,
      name: "IPV6_GET",
      json: {},
      readAt: 30,
      firmware: null,
    });

    expect(snapshotsRepo.latest(t.db, 0x401a)).toEqual({
      id,
      opcode: 0x401a,
      name: "AUTO_LED_GET",
      json: result,
      readAt: 20,
      firmware: null,
    });
    expect(snapshotsRepo.list(t.db, 0x401a).map((s) => s.readAt)).toEqual([20, 10]);
  });

  it("is what the retention sweep trims", () => {
    const t = makeTempDb();
    cleanup = () => t.cleanup();
    snapshotsRepo.insert(t.db, { opcode: 1, name: "OLD", json: {}, readAt: 0, firmware: null });
    snapshotsRepo.insert(t.db, { opcode: 1, name: "NEW", json: {}, readAt: 1e15, firmware: null });
    retentionRepo.sweep(t.db, 1e15);
    expect(snapshotsRepo.list(t.db, 1).map((s) => s.name)).toEqual(["NEW"]);
  });
});
