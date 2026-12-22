import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../../db/testDb.ts";
import { createLineLoad } from "../../gate/lineLoad.ts";
import { GateRefusedError } from "../../gate/policy.ts";
import { createGate } from "../../gate/jobs.ts";
import { writeJobsRepo } from "../../repos/writeJobsRepo.ts";
import { overrideLimits } from "../../testing/limits.ts";
import { noIface, startSpeedServer, type SpeedServer } from "../../testing/speedServer.ts";
import { createSpeedTest, SpeedTestBlockedError } from "./speedtest.ts";

const t = makeTempDb();
afterAll(() => t.cleanup());
afterEach(() => t.db.$client.exec("DELETE FROM speed_tests; DELETE FROM write_jobs;"));

let server: SpeedServer;
let restore: () => void;
beforeAll(async () => {
  server = await startSpeedServer();
  server.rate = () => 20_000_000;
  restore = overrideLimits({
    speedTestDirectionMs: 200,
    speedTestWarmupMs: 50,
    speedTestMinWindowMs: 20,
    speedTestLatencySamples: 2,
  });
});
afterAll(async () => {
  restore();
  await server.close();
});

describe("speed test and the write gate", () => {
  it("a speed test is refused while a gate job is in flight or a rollback window is open", async () => {
    const lineLoad = createLineLoad();
    let busy: string | null = "a change is being applied";
    const st = createSpeedTest({
      db: t.db,
      lineLoad,
      gateBusy: () => busy,
      base: server.base,
      iface: noIface,
    });
    await expect(st.run()).rejects.toBeInstanceOf(SpeedTestBlockedError);
    expect(server.requests).toHaveLength(0);
    expect(lineLoad.active()).toBe(false);
    busy = null;
    expect((await st.run()).status).not.toBe("failed");
    expect(lineLoad.active()).toBe(false); // released after the run
  });

  it("the line is marked loaded for the whole run", async () => {
    const lineLoad = createLineLoad();
    const seen: boolean[] = [];
    const st = createSpeedTest({
      db: t.db,
      lineLoad,
      base: server.base,
      iface: noIface,
    });
    server.limit = () => (seen.push(lineLoad.active()), null);
    await st.run();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(Boolean)).toBe(true);
  });

  it("the gate reports busy for an in-flight job and for a pending rollback", () => {
    const gate = createGate({
      db: t.db,
      mode: "fake",
      port: { read: async () => ({}), write: async () => ({}) } as never,
      session: {} as never,
      lockout: {} as never,
      enabledAreas: [],
    } as never);
    expect(gate.busy()).toBeNull();
    const base = {
      area: "wan",
      name: "IPV4_SET",
      opcode: 0x4003,
      disruptive: true,
      mode: "fake",
      requestJson: "{}",
      readName: "IPV4_GET",
      pathsJson: "[]",
      expectedJson: "{}",
      createdAt: 1,
      updatedAt: 1,
    } as never;
    const id = writeJobsRepo.createIfIdle(t.db, base, new Set())!;
    expect(gate.busy()).toMatch(/being applied/);
    t.db.$client.exec(
      `UPDATE write_jobs SET state='done', rollback_state='pending' WHERE id=${id};`,
    );
    expect(gate.busy()).not.toBeNull();
    t.db.$client.exec(`UPDATE write_jobs SET rollback_state='kept' WHERE id=${id};`);
    expect(gate.busy()).toBeNull();
  });

  it("the gate refuses to start a watched write while a speed test runs, but not an unwatched one", () => {
    const lineLoad = createLineLoad();
    const gate = createGate({
      db: t.db,
      mode: "fake",
      port: { read: async () => ({}), write: async () => ({}) } as never,
      session: {} as never,
      lockout: {} as never,
      enabledAreas: ["wan", "led"],
      lineLoad,
    } as never);
    const end = lineLoad.begin();
    const spec = (write: string, area: string) =>
      ({
        area,
        write,
        read: "X",
        paths: ["a"],
        body: { operation: "write", params: { a: 1 } },
      }) as never;
    let err: unknown;
    try {
      gate.submit(spec("IPV4_SET", "wan"));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(GateRefusedError);
    expect((err as GateRefusedError).reason).toBe("busy");
    expect((err as GateRefusedError).message).toMatch(/speed test/);
    // An unwatched write is not held back by this check (it may fail for its own reasons).
    let other: unknown;
    try {
      gate.submit(spec("LED_SET", "led"));
    } catch (e) {
      other = e;
    }
    expect(String((other as Error | undefined)?.message ?? "")).not.toMatch(/speed test/);
    end();
    let after: unknown;
    try {
      gate.submit(spec("IPV4_SET", "wan"));
    } catch (e) {
      after = e;
    }
    expect(String((after as Error | undefined)?.message ?? "")).not.toMatch(/speed test/);
  });
});
