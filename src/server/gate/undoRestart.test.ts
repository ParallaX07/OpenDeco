// Reverts that could be lost, against the fake Deco: a restart before the undo was sent, a write
// queued behind a watch, a change nobody could read back, and a link that drops just before the
// undo goes out.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { DEFAULT_BEHAVIOR, startFakeDeco, type FakeDeco } from "../deco/fake/index.ts";
import { loadFixtures } from "../deco/fake/fixtures.ts";
import { createLivePort, PortRefusedError, type RouterPort } from "../deco/port.ts";
import { getEntry } from "../deco/registry.ts";
import { DecoSession, SessionUnavailableError } from "../deco/session.ts";
import { discover } from "../deco/tdp.ts";
import type { ConnectivityResult } from "../../shared/schemas/connectivity.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";
import { overrideLimits } from "../testing/limits.ts";
import { createGate, type Gate, type WriteSpec } from "./jobs.ts";
import { createLockout } from "./lockout.ts";
import { policyRepo } from "./policy.ts";

const FIXTURE = loadFixtures().reads.get(0x401a) as Record<string, unknown>;

let fake: FakeDeco;
let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;
const sessions: DecoSession[] = [];
const gates: Gate[] = [];

beforeAll(async () => {
  fake = await startFakeDeco();
});
afterAll(() => fake.stop());
beforeEach(() => {
  fake.set({ ...DEFAULT_BEHAVIOR });
  fake.resetStats();
  fake.resetState();
  t = makeTempDb();
  restoreLimits = overrideLimits({
    minRequestGapMs: 0,
    lockedPortProbeGapMs: 20,
    lockNeverClosedCutoffMs: 60,
    postWriteLockoutMs: 1_500,
    probeConnectTimeoutMs: 500,
    requestTimeoutMs: 2_000,
    rollbackConfirmMs: 60_000,
    rollbackCheckRetryMs: 20,
    rollbackCheckSettleMs: 50,
    rollbackBootGraceMs: 60_000,
  });
  (getEntry("AUTO_LED_SET") as { rollback?: boolean }).rollback = true;
});
afterEach(async () => {
  for (const g of gates.splice(0)) g.dispose();
  for (const s of sessions.splice(0)) await s.close();
  delete (getEntry("AUTO_LED_SET") as { rollback?: boolean }).rollback;
  restoreLimits();
  t.cleanup();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean, ms = 6_000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(5);
  }
};
const hang = () => new Promise<never>(() => {});
const row = (id: number) => writeJobsRepo.get(t.db, id)!;
const led = () => fake.readState(0x401a) as Record<string, unknown>;

const lineUp = async () => ({ checkedAt: 1, ok: true, steps: [] });

function setup(
  wrap: (p: RouterPort) => RouterPort = (p) => p,
  areas = ["led"],
  connectivityCheck: () => Promise<ConnectivityResult> = lineUp,
) {
  const session = new DecoSession({
    db: t.db,
    config: { host: fake.host, email: fake.email, password: fake.password },
    discover: (host) => discover(host, { port: fake.tdpPort, timeoutMs: 300 }),
  });
  sessions.push(session);
  const live = createLivePort(session);
  const gate = createGate({
    db: t.db,
    mode: "fake",
    port: wrap(live),
    session,
    lockout: createLockout(),
    enabledAreas: areas,
    allowUnverified: true,
    connectivityCheck,
  });
  gates.push(gate);
  return { gate, session };
}

const spec = (params: Record<string, unknown> = { enable: false }): WriteSpec => ({
  area: "led",
  write: "AUTO_LED_SET",
  read: "AUTO_LED_GET",
  body: { operation: "set", params: { ...FIXTURE, ...params } },
  paths: Object.keys(params),
  restore: (snap) => ({ operation: "set", params: snap as Record<string, unknown> }),
});

async function watched(gate: Gate) {
  const { jobId, finished } = gate.submit(spec());
  expect((await finished).state).toBe("done");
  await until(() => row(jobId).rollbackDeadline !== null);
  return jobId;
}

// The first panel's undo stops for good in its snapshot read, or right after its send.
async function revertStuck(at: "read" | "after send") {
  let stuck = false;
  const first = setup((p) => ({
    read: (name, o) => (stuck && at === "read" ? hang() : p.read(name, o)),
    write: async (name, body, o) => {
      await p.write(name, body, o);
      if (stuck) await hang();
    },
  }));
  const id = await watched(first.gate);
  stuck = true;
  await first.gate.revertChanges(id);
  const undo = row(id).rollbackJobId!;
  await until(() => (at === "read" ? row(undo).state === "snapshotting" : fake.stats.writes === 2));
  first.gate.dispose();
  return { id, undo };
}

describe("a restart before the undo was sent", () => {
  it.each(["queued", "snapshotting", "not even made"])(
    "%s: reverts again, sent once",
    async (where) => {
      const { id, undo } = await revertStuck("read");
      if (where === "queued") writeJobsRepo.update(t.db, undo, { state: "queued" }, Date.now());
      if (where === "not even made") {
        t.db.$client.prepare("UPDATE write_jobs SET rollback_job_id = NULL WHERE id = ?").run(id);
        t.db.$client.prepare("DELETE FROM write_jobs WHERE id = ?").run(undo);
      }
      const next = setup();
      await next.gate.resume();
      await next.gate.settled();
      expect(led().enable).toBe(true);
      expect(fake.stats.writes).toBe(2);
      expect(row(id)).toMatchObject({ rollbackState: "reverted", rollbackReason: "user" });
      expect(row(row(id).rollbackJobId!).state).toBe("done");
      expect(next.gate.writesStopped()).toBeUndefined();
    },
  );

  it("after the send started: only read back, one send in total", async () => {
    const { id, undo } = await revertStuck("after send");
    expect(row(undo).state).toBe("sending");
    const next = setup();
    await next.gate.resume();
    await next.gate.settled();
    expect(row(undo).state).toBe("done");
    expect(row(id).rollbackJobId).toBe(undo);
    expect(fake.stats.writes).toBe(2);
  });

  it("past the boot grace: nothing sent, revert_failed, writes stopped", async () => {
    const { id, undo } = await revertStuck("read");
    writeJobsRepo.update(t.db, id, { rollbackDeadline: Date.now() - 120_000 }, Date.now());
    const next = setup();
    await next.gate.resume();
    await next.gate.settled();
    expect(fake.stats.writes).toBe(1);
    expect(row(undo).state).toBe("failed");
    expect(row(id).rollbackState).toBe("revert_failed");
    expect(row(id).error).toMatch(/too long after/);
    expect(next.gate.writesStopped()).toBeDefined();
  });
});

describe("the area was switched off before the restart", () => {
  const refusal = (fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      return (err as { reason?: string }).reason;
    }
    return "accepted";
  };

  it("an undo that had not been sent still goes out, once", async () => {
    const { id } = await revertStuck("read");
    const next = setup((p) => p, []);
    await next.gate.resume();
    await next.gate.settled();
    expect(led()).toEqual(FIXTURE);
    expect(fake.stats.writes).toBe(2);
    expect(row(id).rollbackState).toBe("reverted");
    expect(next.gate.writesStopped()).toBeUndefined();
  });

  it.each(["deadline passed while off", "Revert pressed"])("%s: undone", async (how) => {
    const first = setup();
    const id = await watched(first.gate);
    first.gate.dispose();
    if (how.startsWith("deadline")) {
      writeJobsRepo.update(t.db, id, { rollbackDeadline: Date.now() - 10 }, Date.now());
    }
    const next = setup((p) => p, []);
    await next.gate.resume();
    if (how.startsWith("Revert")) await next.gate.revertChanges(id);
    await next.gate.settled();
    expect(led()).toEqual(FIXTURE);
    expect(fake.stats.writes).toBe(2);
    expect(row(id).rollbackState).toBe("reverted");
    expect(next.gate.writesStopped()).toBeUndefined();
  });

  it("new changes stay refused, also one that claims to be an undo", async () => {
    const first = setup();
    const id = await watched(first.gate);
    first.gate.dispose();
    const { gate } = setup((p) => p, []);
    await gate.resume();
    await gate.revertChanges(id);
    await gate.settled();
    expect(refusal(() => gate.submit(spec()))).toBe("area_off");
    expect(refusal(() => gate.submit({ ...spec(), rollbackOf: id }))).toBe("bad_spec");
    expect(refusal(() => gate.check?.({ ...spec(), rollbackOf: id }))).toBe("area_off");
    expect(fake.stats.writes).toBe(2);
  });

  it("a stop still holds the undo back", async () => {
    const { id } = await revertStuck("read");
    policyRepo.stop(t.db, { reason: "test", jobId: id, at: Date.now() });
    const next = setup((p) => p, []);
    await next.gate.resume();
    await next.gate.settled();
    expect(fake.stats.writes).toBe(1);
    expect(row(id).rollbackState).toBe("revert_failed");
  });
});

it("a write queued behind a watched write is not sent during the watch", async () => {
  const { gate } = setup();
  const a = gate.submit(spec());
  const b = gate.submit(spec({ enable_night_mode: true }));
  expect((await a.finished).state).toBe("done");
  const second = await b.finished;
  expect(second.state).toBe("failed");
  expect(second.error).toMatch(/waiting for Keep Changes or Revert; nothing sent/);
  expect(fake.stats.writes).toBe(1);
});

describe("a change nobody could read back gets its old settings sent back", () => {
  // Reads stop answering after the first write until the job has given up (or `heal` never).
  function blind(err: () => Error = () => new Error("no answer"), mangle?: object) {
    let sent = 0;
    const s = setup((p) => ({
      read: async (name, o) => {
        if (sent === 1 && writeJobsRepo.get(t.db, 1)!.state !== "failed") throw err();
        const value = (await p.read(name, o)) as object;
        return sent === 1 && mangle ? { ...value, ...mangle } : value;
      },
      write: async (name, body, o) => {
        await p.write(name, body, o);
        sent++;
      },
    }));
    return s;
  }

  it("no read-back within the window: undone, then writes stop", async () => {
    const { gate } = blind();
    const job = gate.submit(spec());
    expect((await job.finished).state).toBe("failed");
    await gate.settled();
    expect(led().enable).toBe(true);
    expect(fake.stats.writes).toBe(2);
    expect(row(job.jobId)).toMatchObject({
      rollbackState: "reverted",
      rollbackReason: "unverified",
    });
    expect(gate.writesStopped()!.reason).toMatch(/could not be verified/);
  });

  it("a value someone else set is not overwritten: writes stop", async () => {
    const { gate } = blind(undefined, { enable: "both" });
    const job = gate.submit(spec());
    await job.finished;
    await gate.settled();
    expect(fake.stats.writes).toBe(1);
    expect(row(row(job.jobId).rollbackJobId!).error).toMatch(/someone else changed it/);
    expect(gate.writesStopped()).toBeDefined();
  });

  it("not after a rejected login: nothing more is tried", async () => {
    const { gate } = blind(() => new SessionUnavailableError("login_locked", "locked"));
    const job = gate.submit(spec());
    await job.finished;
    await gate.settled();
    expect(row(job.jobId).rollbackJobId).toBeNull();
    expect(fake.stats.writes).toBe(1);
    expect(gate.writesStopped()).toMatchObject({ jobId: job.jobId });
  });

  // A restart finds a sent job whose read-back does not match.
  async function interrupted(params: Record<string, unknown>, landed: boolean, age = 0) {
    // This gate is the killed process: its write never returns. (Were it to return once the ACK
    // came in, later than the fake counts the request, it would read back and restore beside
    // the next gate.)
    const first = setup((p) => ({
      read: (name, o) => p.read(name, o),
      write: async (name, body, o) => {
        if (landed) {
          // only `enable` takes: a change that is half there
          await p.write(name, { ...body, params: { ...FIXTURE, enable: false } }, o);
        }
        await hang();
      },
    }));
    const { jobId } = first.gate.submit(spec(params));
    await until(() => row(jobId).state === "sending" && (!landed || fake.stats.writes === 1));
    first.gate.dispose();
    if (age) writeJobsRepo.update(t.db, jobId, { firstSentAt: Date.now() - age }, Date.now());
    const next = setup();
    await next.gate.resume();
    await next.gate.settled();
    return { jobId, gate: next.gate };
  }

  it("a mismatch found after a restart is undone, then writes stop", async () => {
    const { jobId, gate } = await interrupted({ enable: false, time_end: 600 }, true);
    expect(led()).toEqual(FIXTURE);
    expect(fake.stats.writes).toBe(2);
    expect(row(jobId).rollbackState).toBe("reverted");
    expect(gate.writesStopped()!.reason).toMatch(/could not be verified/);
  });

  it("a mismatch found long after the send is not undone: writes stop", async () => {
    const { jobId, gate } = await interrupted({ enable: false, time_end: 600 }, true, 120_000);
    expect(fake.stats.writes).toBe(1);
    expect(row(jobId).rollbackJobId).toBeNull();
    expect(gate.writesStopped()).toBeDefined();
  });

  it("already at the old values after a restart: nothing to send, writes stop", async () => {
    const { jobId, gate } = await interrupted({ enable: false }, false);
    expect(fake.stats.writes).toBe(0);
    expect(row(row(jobId).rollbackJobId!).state).toBe("done");
    expect(gate.writesStopped()!.reason).toMatch(/nothing was sent: check the Deco app/);
  });
});

describe("a restart during the line check after an undo", () => {
  // Reads stop answering after the first write, so the undo owes a stop; its check hangs.
  async function hungCheck() {
    let sent = 0;
    let checking = false;
    const s = setup(
      (p) => ({
        read: async (name, o) => {
          if (sent === 1 && row(1).state !== "failed") throw new Error("no answer");
          return p.read(name, o);
        },
        write: async (name, body, o) => {
          await p.write(name, body, o);
          sent++;
        },
      }),
      ["led"],
      () => {
        checking = true;
        return hang();
      },
    );
    const { jobId } = s.gate.submit(spec());
    await until(() => checking);
    s.gate.dispose();
    expect(s.gate.writesStopped()).toBeUndefined();
    return jobId;
  }

  it("the owed stop is set and the line checked again, once", async () => {
    const jobId = await hungCheck();
    let checks = 0;
    const check = async () => {
      checks++;
      return lineUp();
    };
    const next = setup((p) => p, ["led"], check);
    await next.gate.resume();
    await next.gate.settled();
    expect(next.gate.writesStopped()!.reason).toMatch(/could not be verified/);
    expect(checks).toBe(1);
    expect(fake.stats.writes).toBe(2);
    // Cleared by the user: another restart does not bring it back.
    next.gate.clearWritesStopped();
    const again = setup((p) => p, ["led"], check);
    await again.gate.resume();
    await again.gate.settled();
    expect(again.gate.writesStopped()).toBeUndefined();
    expect(checks).toBe(1);
    expect(row(jobId).rollbackState).toBe("reverted");
  });

  it("a Revert whose line does not come back stops writes", async () => {
    let checking = false;
    const first = setup(
      (p) => p,
      ["led"],
      () => {
        if (!checking) return lineUp();
        return hang();
      },
    );
    const id = await watched(first.gate);
    checking = true;
    await first.gate.revertChanges(id);
    await until(() => row(row(id).rollbackJobId!).state === "done");
    first.gate.dispose();
    const next = setup(
      (p) => p,
      ["led"],
      async () => ({ checkedAt: 1, ok: false, steps: [] }),
    );
    await next.gate.resume();
    await next.gate.settled();
    expect(next.gate.writesStopped()!.reason).toMatch(/line is not back after the revert/);
  });
});

it("an undo the port refuses ends at once", async () => {
  let refuse = false;
  let tries = 0;
  const s = setup((p) => ({
    read: (name, o) => p.read(name, o),
    write: async (name, body, o) => {
      if (!refuse) return p.write(name, body, o);
      tries++;
      throw new PortRefusedError("guarded", "refused");
    },
  }));
  const id = await watched(s.gate);
  refuse = true;
  await s.gate.revertChanges(id);
  await s.gate.settled();
  expect(tries).toBe(1);
  expect(row(row(id).rollbackJobId!).state).toBe("failed");
  expect(s.gate.writesStopped()).toBeDefined();
});

it("a link that drops between the undo's snapshot and its send: waits and sends once", async () => {
  const linkOnly: (boolean | undefined)[] = [];
  let undo = false;
  let session: DecoSession | undefined;
  const s = setup((p) => ({
    read: async (name, o) => {
      const value = await p.read(name, o);
      if (undo) {
        undo = false;
        fake.shutPort(500);
        await until(() => session!.status().state !== "connected");
      }
      return value;
    },
    write: (name, body, o) => {
      linkOnly.push(o.existingLinkOnly);
      return p.write(name, body, o);
    },
  }));
  session = s.session;
  const id = await watched(s.gate);
  undo = true;
  await s.gate.revertChanges(id);
  await s.gate.settled();
  // The undo never logs in from the send: only on the link its reads used.
  expect(linkOnly.slice(1).every((x) => x === true)).toBe(true);
  expect(row(row(id).rollbackJobId!).error).toBeNull();
  expect(led().enable).toBe(true);
  expect(fake.stats.writes).toBe(2);
  expect(s.gate.writesStopped()).toBeUndefined();
});
