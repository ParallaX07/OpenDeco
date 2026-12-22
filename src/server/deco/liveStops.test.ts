// A live script that ends STOPPED after a send must really set the gate's stop
// (19 Dec 2026: one printed "writes are stopped" while the gate's stop was not set).

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { panelServerProbe } from "../../../scripts/live/lib/preflight.ts";
import { onInterrupt, settleRun, stopAfterSend } from "../../../scripts/live/lib/stop.ts";
import { createServer, type AddressInfo } from "node:net";
import { keepOrRevert } from "../../../scripts/live/lib/watch.ts";
import { makeTempDb } from "../db/testDb.ts";
import { policyRepo } from "../gate/policy.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";

const DIR = join(import.meta.dirname, "../../../scripts/live");

describe("live scripts never claim a stop they did not set", () => {
  it('"writes are stopped" only appears in refusals that report an existing stop', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      for (const line of readFileSync(join(DIR, f), "utf8").split("\n")) {
        if (!/writes are stopped/i.test(line)) continue;
        expect(line, f).toMatch(/refuse\(`writes are stopped \(job \$\{stopped\.jobId\}/);
      }
    }
  });
});

describe("stopAfterSend", () => {
  let t: ReturnType<typeof makeTempDb>;
  // A job this run queued, already finished (a job still moving holds the stop).
  const queue = (state: "done" | "queued" = "done") => {
    const id = writeJobsRepo.create(t.db, {
      area: "led",
      name: "AUTO_LED_SET",
      opcode: 0x401b,
      disruptive: false,
      requestJson: "{}",
      createdAt: 1,
      updatedAt: 1,
    });
    if (state === "done") writeJobsRepo.update(t.db, id, { state: "done" }, 1);
    return id;
  };
  afterEach(() => t.cleanup());

  it("stops with the reason and the last job id this run queued", () => {
    t = makeTempDb();
    queue(); // an older job: not this run's
    const halt = stopAfterSend(t.db, () => 5);
    expect(halt("nothing sent")).toBeNull();
    expect(policyRepo.stopped(t.db)).toBeFalsy();
    queue();
    const last = queue();
    expect(halt("it did not stick")).toMatch(new RegExp(`job ${last}`));
    expect(policyRepo.stopped(t.db)).toMatchObject({ jobId: last, at: 5 });
    expect(policyRepo.stopped(t.db)!.reason).toContain("it did not stick");
  });

  it("keeps a stop that is already set", () => {
    t = makeTempDb();
    const halt = stopAfterSend(t.db);
    queue();
    policyRepo.stop(t.db, { reason: "first", jobId: 1, at: 1 });
    expect(halt("later")).toBeNull();
    expect(policyRepo.stopped(t.db)!.reason).toBe("first");
  });

  it("holds the stop while any job of this run is moving (a rollback job queued by the gate), then applies it on flush", () => {
    t = makeTempDb();
    const halt = stopAfterSend(t.db);
    const first = queue();
    // "reverted" is set before the revert job is queued and sends: the revert is in flight
    const revert = queue("queued");
    expect(halt("check failed")).toMatch(
      /Writes will be stopped once job \d+ has finished \(a revert must not be refused\)/,
    );
    expect(policyRepo.stopped(t.db)).toBeFalsy();
    writeJobsRepo.update(t.db, revert, { state: "done" }, 2);
    expect(halt.flush()).toMatch(/Writes stopped/);
    expect(policyRepo.stopped(t.db)).toMatchObject({ jobId: revert });
    expect(first).toBeLessThan(revert);
  });

  it("holds the stop while a rollback of this run is pending, then applies it on flush", () => {
    t = makeTempDb();
    const halt = stopAfterSend(t.db);
    const id = queue();
    writeJobsRepo.update(t.db, id, { rollbackState: "pending" }, 2);
    expect(halt("check failed")).toMatch(
      /Writes will be stopped once job \d+ has finished \(a revert must not be refused\)/,
    );
    expect(policyRepo.stopped(t.db)).toBeFalsy();
    writeJobsRepo.update(t.db, id, { rollbackState: "kept" }, 3);
    expect(halt.flush()).toMatch(/Writes stopped/);
    expect(policyRepo.stopped(t.db)).toMatchObject({ jobId: id });
  });
});

describe("stopAfterSend with the gate's own ids", () => {
  it("never counts, fails or stops on a job another process made in the same database", () => {
    const t = makeTempDb();
    try {
      const own = new Set<number>();
      const halt = stopAfterSend(
        t.db,
        () => 5,
        () => own,
      );
      const mk = () =>
        writeJobsRepo.create(t.db, {
          area: "ipv6",
          name: "IPV6_SET",
          opcode: 0x4007,
          disruptive: true,
          requestJson: "{}",
          mode: "live",
          createdAt: 1,
          updatedAt: 1,
        });
      const panels = mk(); // a panel server's change, waiting for Keep or Revert
      writeJobsRepo.update(t.db, panels, { state: "done", rollbackState: "pending" }, 1);
      expect(halt.mine()).toEqual([]);
      expect(halt("nothing of ours")).toBeNull(); // no job of this run: no stop
      const ours = mk();
      own.add(ours);
      writeJobsRepo.update(t.db, ours, { state: "done" }, 1);
      expect(halt.mine().map((j) => j.id)).toEqual([ours]);
      expect(halt.force("the run ended")).toMatch(new RegExp(`job ${ours}`));
      expect(policyRepo.stopped(t.db)).toMatchObject({ jobId: ours });
      // the panel's change is left as it was
      expect(writeJobsRepo.get(t.db, panels)!.rollbackState).toBe("pending");
    } finally {
      t.cleanup();
    }
  });
});

describe("panelServerProbe", () => {
  it("is true while something answers on the panel's port on this host, false once it is gone", async () => {
    const server = createServer((c) => c.destroy());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    expect(await panelServerProbe({ HOST: "0.0.0.0", PORT: port })()).toBe(true);
    await new Promise((r) => server.close(r));
    expect(await panelServerProbe({ HOST: "127.0.0.1", PORT: port })()).toBe(false);
  });
});

describe("onInterrupt", () => {
  it("reverts a pending rollback first, then persists the stop and exits 130", async () => {
    const t = makeTempDb();
    try {
      const halt = stopAfterSend(t.db);
      const id = writeJobsRepo.create(t.db, {
        area: "ipv6",
        name: "IPV6_SET",
        opcode: 0x4007,
        disruptive: true,
        requestJson: "{}",
        mode: "live",
        createdAt: 1,
        updatedAt: 1,
      });
      writeJobsRepo.update(t.db, id, { state: "done", rollbackState: "pending" }, 1);
      const order: string[] = [];
      const signals = new EventEmitter();
      let code: number | undefined;
      const off = onInterrupt({
        db: t.db,
        gate: {
          revertChanges: async (j) => {
            order.push(`revert ${j}`);
            expect(policyRepo.stopped(t.db)).toBeFalsy(); // a stop first would refuse it
            writeJobsRepo.update(t.db, j, { rollbackState: "reverted" }, 2);
            return undefined;
          },
          settled: async () => undefined,
          drain: () => void order.push("drain"),
        },
        halt,
        close: async () => void order.push("close"),
        print: () => {},
        signals,
        exit: (c) => (code = c),
      });
      signals.emit("SIGTERM");
      await vi.waitFor(() => expect(code).toBe(130));
      expect(order).toEqual(["drain", `revert ${id}`, "close"]);
      expect(policyRepo.stopped(t.db)).toMatchObject({ jobId: id });
      off();
      expect(signals.listenerCount("SIGTERM")).toBe(0);
    } finally {
      t.cleanup();
    }
  });
});

describe("settleRun", () => {
  const pendingJob = (db: ReturnType<typeof makeTempDb>["db"]) => {
    const id = writeJobsRepo.create(db, {
      area: "ipv6",
      name: "IPV6_SET",
      opcode: 0x4007,
      disruptive: true,
      requestJson: "{}",
      mode: "live",
      createdAt: 1,
      updatedAt: 1,
    });
    writeJobsRepo.update(db, id, { state: "done", rollbackState: "pending" }, 1);
    return id;
  };

  it("reverts a change of this run still waiting for Keep or Revert, then stops writes", async () => {
    const t = makeTempDb();
    try {
      const halt = stopAfterSend(t.db);
      const id = pendingJob(t.db);
      const order: string[] = [];
      await settleRun({
        gate: {
          revertChanges: async (j) => {
            order.push(`revert ${j}`);
            expect(policyRepo.stopped(t.db)).toBeFalsy();
            writeJobsRepo.update(t.db, j, { rollbackState: "reverted" }, 2);
            return undefined;
          },
          settled: async () => void order.push("settled"),
        },
        halt,
        print: (l) => order.push(l),
      });
      expect(order[0]).toBe("settled");
      expect(order.indexOf(`revert ${id}`)).toBeGreaterThan(0);
      expect(order.filter((l) => l.startsWith("revert"))).toHaveLength(1);
      expect(policyRepo.stopped(t.db)!.reason).toMatch(/still waited for Keep or Revert/);
    } finally {
      t.cleanup();
    }
  });

  it("a failure while settling sets the stop before dispose runs, and rethrows", async () => {
    const t = makeTempDb();
    try {
      const halt = stopAfterSend(t.db);
      pendingJob(t.db);
      let stoppedAtDispose: boolean | null = null;
      await expect(
        settleRun({
          gate: {
            revertChanges: async () => undefined,
            settled: async () => {
              throw new Error("queue broke");
            },
            dispose: () => void (stoppedAtDispose = Boolean(policyRepo.stopped(t.db))),
          },
          halt,
          print: () => undefined,
        }),
      ).rejects.toThrow(/queue broke/);
      expect(stoppedAtDispose).toBe(true);
      expect(policyRepo.stopped(t.db)!.reason).toMatch(/could not settle its jobs/);
    } finally {
      t.cleanup();
    }
  });

  it("a refused revert (turning IPv6 on needs the word) still stops writes and ends the change revert_failed", async () => {
    const t = makeTempDb();
    try {
      const halt = stopAfterSend(t.db);
      const id = pendingJob(t.db);
      const lines: string[] = [];
      await settleRun({
        gate: {
          revertChanges: async () => {
            throw new Error("turning IPv6 back on needs the word");
          },
          settled: async () => undefined,
        },
        halt,
        print: (l) => lines.push(l),
      });
      expect(policyRepo.stopped(t.db)).toMatchObject({ jobId: id });
      expect(writeJobsRepo.get(t.db, id)!.rollbackState).toBe("revert_failed");
      expect(halt.flush()).toBeNull(); // nothing left held
      expect(lines.join("\n")).toMatch(new RegExp(`job ${id} was not reverted`));
    } finally {
      t.cleanup();
    }
  });

  it("does nothing more when nothing of this run is pending", async () => {
    const t = makeTempDb();
    try {
      const halt = stopAfterSend(t.db);
      let reverts = 0;
      await settleRun({
        gate: {
          revertChanges: async () => {
            reverts++;
            return undefined;
          },
          settled: async () => undefined,
        },
        halt,
        print: () => {},
      });
      expect(reverts).toBe(0);
      expect(policyRepo.stopped(t.db)).toBeFalsy();
    } finally {
      t.cleanup();
    }
  });
});

// Every live script that can send a write goes through the shared stop helper.
describe("live scripts use the shared stop helper", () => {
  const scripts = readdirSync(DIR)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => ({ f, text: readFileSync(join(DIR, f), "utf8") }));
  const senders = scripts.filter((x) => /createGate\(/.test(x.text) || /\.submit\(/.test(x.text));

  it("finds the scripts that can send a write", () => {
    expect(senders.map((x) => x.f)).toEqual(
      expect.arrayContaining([
        "ipv4.ts",
        "ipv6-change.ts",
        "ipv6-writeback.ts",
        "canary-led.ts",
        "lan.ts",
        "dhcp.ts",
      ]),
    );
  });

  it("every one of them uses stopAfterSend and onInterrupt", () => {
    for (const { f, text } of senders) {
      // only this run's gate's jobs count (never a panel server's)
      expect(text, f).toMatch(
        /stopAfterSend\(deps\.db, now, \(\) => (gate|realGate)\.createdIds\(\)\)/,
      );
      expect(text, f).toMatch(/onInterrupt\(\{/);
    }
  });

  it("every one of them checks the live database is quiet (and no panel runs) before the session", () => {
    for (const { f, text } of senders) {
      const at = text.search(
        /await liveDbRefusal\(deps\.db, deps\.panelRunning \?\? panelServerProbe\(deps\.env\)\)/,
      );
      expect(at, f).toBeGreaterThan(0);
      expect(at, f).toBeLessThan(text.search(/createGate\(/));
    }
  });

  it("every STOPPED: print is followed by the stop helper", () => {
    for (const { f, text } of senders) {
      const lines = text.split("\n");
      lines.forEach((line, i) => {
        if (!/print\(`STOPPED: \$\{/.test(line)) return;
        expect(lines.slice(i, i + 6).join("\n"), `${f}:${i + 1}`).toMatch(/haltIfSent\(/);
      });
    }
  });

  it("the held stop is flushed in a finally block", () => {
    for (const { f, text } of senders) {
      const at = text.indexOf("haltIfSent.flush()");
      expect(at, f).toBeGreaterThan(0);
      const before = text.slice(0, at);
      const finallyAt = before.lastIndexOf("finally {");
      expect(finallyAt, f).toBeGreaterThan(0);
      // no other block closes between the finally and the flush
      expect(before.slice(finallyAt).split("\n").length, f).toBeLessThan(12);
    }
  });

  it("the finally settles the gate (a queued undo runs) before the flush and the session close", () => {
    for (const { f, text } of senders) {
      const at = text.indexOf("haltIfSent.flush()");
      const block = text.slice(text.slice(0, at).lastIndexOf("finally {"), at);
      expect(block, f).toMatch(/await settleRun\(\{[\s\S]*await session\.close\(\)/);
    }
  });
});

describe("keepOrRevert: REVERTED is a claim only when the revert job is done and the line is up", () => {
  const up = { ipv4: { dial_status: "connected", inet_status: "online" } };
  const setup = (undoState: "done" | "failed" | null) => {
    const t = makeTempDb();
    const id = writeJobsRepo.create(t.db, {
      area: "ipv6",
      name: "IPV6_SET",
      opcode: 0x4007,
      disruptive: true,
      requestJson: "{}",
      createdAt: 1,
      updatedAt: 1,
    });
    let undo: number | undefined;
    if (undoState) {
      undo = writeJobsRepo.create(t.db, {
        area: "ipv6",
        name: "IPV6_SET",
        opcode: 0x4007,
        disruptive: true,
        requestJson: "{}",
        createdAt: 1,
        updatedAt: 1,
      });
      writeJobsRepo.update(t.db, undo, { state: undoState }, 1);
    }
    writeJobsRepo.update(
      t.db,
      id,
      {
        state: "done",
        rollbackState: "reverted",
        rollbackReason: "check_failed",
        ...(undo && { rollbackJobId: undo }),
      },
      1,
    );
    return { t, id };
  };
  const watch = (
    t: ReturnType<typeof makeTempDb>,
    id: number,
    internet: () => Promise<unknown>,
    settled = async () => {},
  ) =>
    keepOrRevert({
      db: t.db,
      gate: {
        keepChanges: async () => undefined,
        revertChanges: async () => undefined,
        settled,
      },
      jobId: id,
      ask: async () => "",
      print: () => {},
      readInternet: internet,
    });

  it("a revert job that is not done is a problem, not a revert", async () => {
    const { t, id } = setup("failed");
    const r = await watch(t, id, async () => up);
    t.cleanup();
    expect(r.reverted).toBe(false);
    expect(r.problem).toMatch(/did not finish as done/);
  });

  it("a revert that began before the question is waited for, not judged half-way", async () => {
    const { t, id } = setup("failed");
    const undo = writeJobsRepo.get(t.db, id)!.rollbackJobId!;
    writeJobsRepo.update(t.db, undo, { state: "snapshotting" }, 2);
    const r = await watch(
      t,
      id,
      async () => up,
      async () => void writeJobsRepo.update(t.db, undo, { state: "done" }, 3),
    );
    t.cleanup();
    expect(r).toMatchObject({ reverted: true, problem: null });
  });

  it("no revert job at all is a problem", async () => {
    const { t, id } = setup(null);
    const r = await watch(t, id, async () => up);
    t.cleanup();
    expect(r.reverted).toBe(false);
    expect(r.problem).toMatch(/no revert job/);
  });

  it("a done revert with the line still down is a problem", async () => {
    const { t, id } = setup("done");
    const r = await watch(t, id, async () => ({
      ipv4: { dial_status: "disconnected", inet_status: "offline" },
    }));
    t.cleanup();
    expect(r.reverted).toBe(false);
    expect(r.problem).toMatch(
      /IPv4 was offline after the revert \(link disconnected, internet offline\)/,
    );
  });

  it("a done revert with IPv4 connected and online is a revert", async () => {
    const { t, id } = setup("done");
    const r = await watch(t, id, async () => up);
    t.cleanup();
    expect(r).toMatchObject({ reverted: true, problem: null });
  });
});
