// The gate end to end: gate -> RouterPort -> DecoSession -> real ssh2 -> the
// fake Deco, with a temp SQLite; plus a scripted port for the cases the fake
// cannot make. Waits are shrunk through overrideLimits.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { eq } from "drizzle-orm";
import { writeJobs } from "../db/schema.ts";
import { makeTempDb } from "../db/testDb.ts";
import { DEFAULT_BEHAVIOR, startFakeDeco, type FakeDeco } from "../deco/fake/index.ts";
import { loadFixtures } from "../deco/fake/fixtures.ts";
import { createLivePort, type RouterPort, type WriteBody } from "../deco/port.ts";
import { GateRefusedError } from "./policy.ts";
import { DecoSession, SessionUnavailableError, SingleLoginEndedError } from "../deco/session.ts";
import { discover } from "../deco/tdp.ts";
import { SshConnectError } from "../deco/transport.ts";
import { auditRepo } from "../repos/auditRepo.ts";
import { snapshotsRepo } from "../repos/snapshotsRepo.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";
import { overrideLimits } from "../testing/limits.ts";
import { createGate, parseRestore, type WriteSpec } from "./jobs.ts";
import { createLockout } from "./lockout.ts";
import { leafPaths } from "./verify.ts";

const OP_LED_GET = 0x401a;
const OP_LED_SET = 0x401b;
const FIXTURE = loadFixtures().reads.get(OP_LED_GET) as Record<string, unknown>;

let fake: FakeDeco;
let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;
const sessions: DecoSession[] = [];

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
    lockedPortProbeGapMs: 10,
    postWriteLockoutMs: 2_000,
    lockNeverClosedCutoffMs: 60,
    probeConnectTimeoutMs: 500,
    requestTimeoutMs: 2_000,
  });
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close();
  restoreLimits();
  t.cleanup();
});

function setup(
  over: { enabledAreas?: string[]; mode?: "fake" | "live"; allowUnverified?: boolean } = {},
) {
  const session = new DecoSession({
    db: t.db,
    config: { host: fake.host, email: fake.email, password: fake.password },
    discover: (host) => discover(host, { port: fake.tdpPort, timeoutMs: 1_000 }),
  });
  sessions.push(session);
  const port = createLivePort(session);
  const lockout = createLockout();
  const gate = createGate({
    db: t.db,
    mode: over.mode ?? "fake",
    port,
    session,
    lockout,
    enabledAreas: over.enabledAreas ?? ["led"],
    allowUnverified: over.allowUnverified ?? true,
  });
  return { gate, port, session, lockout };
}

const ledBody = (enable: boolean): WriteBody => ({
  operation: "set",
  params: { ...FIXTURE, enable },
});
const ledSpec = (over: Partial<WriteSpec> = {}): WriteSpec => ({
  area: "led",
  write: "AUTO_LED_SET",
  read: "AUTO_LED_GET",
  body: ledBody(false),
  paths: ["enable"],
  restore: (snapshot) => ({ operation: "set", params: snapshot as Record<string, unknown> }),
  ...over,
});

describe("write gate against the fake Deco", () => {
  it("preflight refuses an area that is off before anything is queued", () => {
    const { gate } = setup();
    expect(() => gate.preflight("clients")).toThrowError(/not enabled/);
    expect(() => gate.preflight("led")).not.toThrow();
  });

  it("a restore write goes through the policy: another area, an unknown write, or a word-guarded one is refused", () => {
    const { gate } = setup({
      enabledAreas: ["led", "clients", "ipv6-firewall"],
      allowUnverified: true,
    });
    expect(() => gate.submit(ledSpec({ restoreWrite: "BLOCKED_LIST_UNBLOCK" }))).toThrowError(
      /area/,
    );
    expect(() => gate.submit(ledSpec({ restoreWrite: "NOT_A_WRITE" }))).toThrowError(
      /not a registry write/,
    );
    const guarded = ledSpec({
      area: "ipv6-firewall",
      write: "IPV6_FIREWALL_LIST_ADD",
      read: "IPV6_FIREWALL_LIST_GET",
      confirm: "ipv6-firewall",
      body: {
        operation: "add",
        params: { firewall_list: [{ ip: "2001:db8::10", port: 1, protocol: "tcp", name: "eA==" }] },
      },
      restoreWrite: "IPV6_FIREWALL_LIST_MODIFY",
    });
    expect(() => gate.submit(guarded)).toThrowError(/disruptive or need a typed word/);
  });

  it("a caller can never name rollbackOf: only the gate's own undo jobs carry it", () => {
    const { gate } = setup();
    expect(() => gate.submit(ledSpec({ rollbackOf: 1 }))).toThrowError(/set by the gate only/);
    expect(fake.stats.writes).toBe(0);
  });

  it("only IPV6_SET takes lead requests: a second body would skip the fresh-read checks", () => {
    const { gate } = setup();
    expect(() => gate.submit(ledSpec({ leadRequests: [ledSpec().body] }))).toThrow(
      /only IPV6_SET takes lead requests/,
    );
    expect(fake.stats.writes).toBe(0);
  });

  it("a location whose undo, built from the gate's own read, is no safe body is not sent", async () => {
    const { gate } = setup({ enabledAreas: ["nodes"] });
    const list = loadFixtures().reads.get(0x400f) as { device_list: { device_id: string }[] };
    const id = list.device_list[0]!.device_id;
    const job = await gate.submit({
      area: "nodes",
      write: "NICKNAME_SET",
      read: "DEVICE_LIST_GET",
      body: { operation: "write", params: { device_id: id, nickname: "office" } },
      paths: [`device_list.[device_id=${id}].nickname`],
      expected: { [`device_list.[device_id=${id}].nickname`]: "office" },
      restore: () => ({
        operation: "write",
        params: { device_id: id, nickname: "garden" },
      }),
    }).finished;
    expect(job).toMatchObject({ state: "failed", error: expect.stringContaining("the undo") });
    expect(fake.stats.writes).toBe(0);
  });

  it("every lead request of a job goes through the same policy as its last one", () => {
    const { gate } = setup();
    // not an {operation, params} envelope
    expect(() =>
      gate.submit(ledSpec({ leadRequests: [{ params: {} } as unknown as WriteBody] })),
    ).toThrow(GateRefusedError);
    // an IPv6 lead body with a shape below m4-verified, without allowUnverified
    const strict = setup({ enabledAreas: ["ipv6"], allowUnverified: false }).gate;
    const v6 = (wan: Record<string, unknown>): WriteBody => ({
      operation: "set",
      params: { enable_ipv6: true, wan },
    });
    expect(() =>
      strict.submit({
        area: "ipv6",
        write: "IPV6_SET",
        read: "IPV6_GET",
        body: v6({ dial_type: "pppoev6" }),
        leadRequests: [v6({ dial_type: "dynamic_ipv6" })],
        paths: ["enable_ipv6"],
        disruptive: true,
        confirm: "ipv6",
      }),
    ).toThrow(GateRefusedError);
    expect(fake.stats.writes).toBe(0);
  });

  it("happy path: snapshot, send, immediate read-back, done, audited", async () => {
    const { gate, port } = setup();
    const { jobId, finished } = gate.submit(ledSpec());
    const job = await finished;

    expect(job).toMatchObject({ id: jobId, state: "done", error: null, name: "AUTO_LED_SET" });
    expect(job).toMatchObject({ mode: "fake", disruptive: false });
    expect(job.hostKey).toBe(sessions[0]!.status().pinnedFingerprint);
    expect(fake.stats.writes).toBe(1);
    expect(await port.read("AUTO_LED_GET")).toMatchObject({ enable: false });
    const snap = snapshotsRepo.latest(t.db, OP_LED_GET)!;
    expect(snap.json).toEqual(FIXTURE);
    expect(job.snapshotId).toBe(snap.id);
    const rows = auditRepo.list(t.db, { limit: 10 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      result: "done",
      jobId,
      before: { enable: true },
      after: { enable: false },
    });
  });

  it("a stop set by an earlier job reaches a job already queued: nothing is sent", async () => {
    fake.set({ writesStick: false });
    const { gate } = setup();
    const a = gate.submit(ledSpec({ disruptive: true, restore: undefined }));
    const b = gate.submit(ledSpec());
    const [ja, jb] = [await a.finished, await b.finished];
    expect(ja.state).toBe("failed");
    expect(jb.state).toBe("failed");
    expect(jb.error).toMatch(/writes are stopped/);
    expect(fake.stats.writes).toBe(1);
    expect(gate.writesStopped()).toMatchObject({ jobId: ja.id });
  });

  it("AUTO_LED_SET is m4-verified: it goes through the gate without allowUnverified", async () => {
    const { gate } = setup({ allowUnverified: false });
    const night = {
      operation: "set",
      params: { ...FIXTURE, enable_night_mode: !FIXTURE.enable_night_mode },
    };
    const job = await gate.submit(ledSpec({ body: night, paths: ["enable_night_mode"] })).finished;
    expect(job.state).toBe("done");
    expect(fake.stats.writes).toBe(1);
  });

  it("AUTO_LED_SET changing anything but the night switch is refused without allowUnverified", async () => {
    const { gate } = setup({ allowUnverified: false });
    const job = await gate.submit(ledSpec()).finished;
    expect(job).toMatchObject({ state: "failed", error: expect.stringContaining("enable") });
    expect(fake.stats.writes).toBe(0);
  });

  it("reads back at once on the same link: no wait, no second login", async () => {
    restoreLimits();
    restoreLimits = overrideLimits({
      minRequestGapMs: 0,
      lockedPortProbeGapMs: 1_000, // a wait before the read-back would show
      lockNeverClosedCutoffMs: 1_000,
      requestTimeoutMs: 2_000,
    });
    const { gate } = setup();
    const started = Date.now();
    const job = await gate.submit(ledSpec()).finished;
    expect(job.state).toBe("done");
    expect(Date.now() - started).toBeLessThan(800);
    expect(fake.stats.logins).toBe(1);
  });

  it("holds the lock after the job until the port has reopened (or never closed)", async () => {
    const { gate, lockout } = setup();
    const job = await gate.submit(ledSpec()).finished;
    expect(job.state).toBe("done");
    // The port never closed: the lock lasts until the cutoff, then lets go.
    expect(lockout.locked()).toBe(true);
    await gate.submit(ledSpec({ body: ledBody(true) })).finished; // starts after the hold
    expect(fake.stats.writes).toBe(2);
  });

  it("a write that does not apply is 'not applied': no restore is sent", async () => {
    const { gate } = setup();
    fake.set({ writesStick: false });
    const job = await gate.submit(ledSpec()).finished;

    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/not applied/);
    expect(fake.stats.writes).toBe(1);
    // until the canary has measured the read-after-ACK delay, even this stops writes
    expect(gate.writesStopped()).toMatchObject({ jobId: job.id });
  });

  it("disruptive mismatch: no automatic action, writes stop until cleared", async () => {
    const { gate } = setup();
    fake.set({ writesStick: false });
    const job = await gate.submit(ledSpec({ disruptive: true, restore: undefined })).finished;

    expect(job.state).toBe("failed");
    expect(job.disruptive).toBe(true);
    expect(fake.stats.writes).toBe(1);
    expect(gate.writesStopped()).toMatchObject({ jobId: job.id });
    expect(() => gate.submit(ledSpec())).toThrow(/writes are stopped/);
    gate.clearWritesStopped();
    fake.set({ writesStick: true });
    expect((await gate.submit(ledSpec()).finished).state).toBe("done");
  });

  it("a caller can only raise disruptive, never lower the registry's", async () => {
    const { gate } = setup();
    const raised = gate.submit(ledSpec({ disruptive: true, restore: undefined }));
    expect((await raised.finished).disruptive).toBe(true);
    expect(writeJobsRepo.get(t.db, raised.jobId)!.disruptive).toBe(true);
  });

  it("waits out a shut control port with connect-only probes, logging in once", async () => {
    const { gate } = setup();
    fake.set({ lockoutMs: 300, lockoutCloseAfterMs: 1 });
    const job = await gate.submit(ledSpec()).finished;
    expect(job.state).toBe("done");
    await gate.submit(ledSpec({ body: ledBody(true) })).finished; // waits for the hold
    expect(fake.stats.refusedConnections).toBeGreaterThan(0);
    // Two jobs, each one login (initial + after the port reopened), no probe logins.
    expect(fake.stats.authAttempts).toBeLessThanOrEqual(3);
  });

  it("serializes jobs: the second starts after the first is done", async () => {
    const { gate } = setup();
    const a = gate.submit(ledSpec());
    const b = gate.submit(ledSpec({ body: ledBody(true) }));
    expect((await b.finished).state).toBe("done");
    expect((await a.finished).state).toBe("done");
    expect(writeJobsRepo.get(t.db, a.jobId)!.updatedAt).toBeLessThanOrEqual(
      writeJobsRepo.get(t.db, b.jobId)!.updatedAt,
    );
  });

  it("refuses to queue while another process has a job in flight", async () => {
    const { gate } = setup();
    const at = Date.now();
    writeJobsRepo.create(t.db, {
      area: "led",
      name: "AUTO_LED_SET",
      opcode: OP_LED_SET,
      requestJson: "{}",
      createdAt: at,
      updatedAt: at,
    }); // state queued, and not owned by this gate
    expect(() => gate.submit(ledSpec())).toThrow(/another write job is in flight/);
    expect(fake.stats.writes).toBe(0);
  });

  it("fails without sending when the firmware is not the verified one", async () => {
    const { gate } = setup();
    fake.set({ firmware: "9.9.9 Build 1" });
    const job = await gate.submit(ledSpec()).finished;
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/read-only/);
    expect(fake.stats.writes).toBe(0);
  });
});

describe("restart (resume)", () => {
  function sendingJob(over: { enable: boolean; mode?: "fake" | "live"; hostKey?: string }) {
    const at = Date.now();
    const snapshotId = snapshotsRepo.insert(t.db, {
      opcode: OP_LED_GET,
      name: "AUTO_LED_GET",
      json: FIXTURE,
      readAt: at,
      firmware: null,
    });
    const id = writeJobsRepo.create(t.db, {
      area: "led",
      name: "AUTO_LED_SET",
      opcode: OP_LED_SET,
      disruptive: false,
      mode: over.mode ?? "fake",
      requestJson: JSON.stringify(ledBody(over.enable)),
      readName: "AUTO_LED_GET",
      pathsJson: JSON.stringify(["enable"]),
      expectedJson: JSON.stringify({ enable: over.enable }),
      createdAt: at,
      updatedAt: at,
    });
    writeJobsRepo.update(
      t.db,
      id,
      {
        state: "sending",
        snapshotId,
        hostKey: over.hostKey ?? null,
        restoreJson: JSON.stringify(ledBody(true)),
      },
      at,
    );
    return id;
  }

  it("verifies a job that was sending and never re-sends the write", async () => {
    // The write had landed before the restart.
    await setup().gate.submit(ledSpec()).finished;
    fake.resetStats();
    const id = sendingJob({ enable: false });
    await setup().gate.resume();
    expect(writeJobsRepo.get(t.db, id)).toMatchObject({ state: "done" });
    expect(fake.stats.writes).toBe(0);
  });

  it("a job's failure note survives a restart", async () => {
    const id = sendingJob({ enable: false }); // the fake still has enable: true: mismatch
    t.db
      .update(writeJobs)
      .set({ failureNote: "Step 1 is applied." })
      .where(eq(writeJobs.id, id))
      .run();
    await setup().gate.resume();
    const row = writeJobsRepo.get(t.db, id)!;
    expect(row.state).toBe("failed");
    expect(row.error).toMatch(/^Step 1 is applied\. \(/);
  });

  it("a mismatch on resume stops writes and sends no restore", async () => {
    const id = sendingJob({ enable: false }); // the fake still has enable: true
    const { gate } = setup();
    await gate.resume();
    expect(writeJobsRepo.get(t.db, id)).toMatchObject({ state: "failed" });
    expect(fake.stats.writes).toBe(0);
    expect(gate.writesStopped()).toMatchObject({ jobId: id });
  });

  it("a firewall change is never passed on the rule count alone after a restart", async () => {
    const at = Date.now();
    const id = writeJobsRepo.create(t.db, {
      area: "ipv6-firewall",
      name: "IPV6_FIREWALL_LIST_ADD",
      opcode: 0x4231,
      disruptive: true,
      mode: "fake",
      requestJson: JSON.stringify({ operation: "add", params: {} }),
      readName: "IPV6_FIREWALL_LIST_GET",
      pathsJson: JSON.stringify(["firewall_list.length"]),
      expectedJson: JSON.stringify({ "firewall_list.length": 0 }), // matches the fake's list
      createdAt: at,
      updatedAt: at,
    });
    writeJobsRepo.update(t.db, id, { state: "sending" }, at);
    const { gate } = setup();
    await gate.resume();
    expect(writeJobsRepo.get(t.db, id)).toMatchObject({ state: "failed" });
    expect(writeJobsRepo.get(t.db, id)!.error).toMatch(/cannot be checked after a restart/);
    expect(gate.writesStopped()).toMatchObject({ jobId: id });
    expect(fake.stats.writes).toBe(0);
  });

  it("a job made against another host key is failed and stops writes, never restored", async () => {
    const id = sendingJob({ enable: false, hostKey: "SHA256:someoneelse" });
    const { gate } = setup();
    await gate.resume();
    expect(writeJobsRepo.get(t.db, id)).toMatchObject({ state: "failed" });
    expect(writeJobsRepo.get(t.db, id)!.error).toMatch(/host key/);
    expect(fake.stats.writes).toBe(0);
    expect(gate.writesStopped()).toBeDefined();
  });

  it("leaves a job from the other mode alone", async () => {
    const id = sendingJob({ enable: false, mode: "live" });
    await setup({ mode: "fake" }).gate.resume();
    expect(writeJobsRepo.get(t.db, id)).toMatchObject({ state: "sending" });
    expect(fake.stats.requests[OP_LED_GET] ?? 0).toBe(0);
  });

  it("drops a job that was never sent", async () => {
    const { gate } = setup();
    const at = Date.now();
    const id = writeJobsRepo.create(t.db, {
      area: "led",
      name: "AUTO_LED_SET",
      opcode: OP_LED_SET,
      disruptive: false,
      requestJson: JSON.stringify(ledBody(false)),
      createdAt: at,
      updatedAt: at,
    });
    await gate.resume();
    expect(writeJobsRepo.get(t.db, id)).toMatchObject({ state: "failed" });
    expect(fake.stats.writes).toBe(0);
  });
});

// A scripted port: the cases the fake cannot make.
describe("write gate with a scripted port", () => {
  type Script = {
    reads?: (name: string, n: number) => unknown;
    onWrite?: (body: WriteBody, n: number) => void;
    // Throws on a write/read that insists on the existing link (no link here).
    noLink?: boolean;
    reachable?: boolean;
  };
  function scripted(script: Script, specArea = "led") {
    const sent: WriteBody[] = [];
    const readNames: string[] = [];
    const linkOnly: { reads: boolean[]; writes: boolean[] } = { reads: [], writes: [] };
    const status = {
      readOnly: false,
      readOnlyReason: null,
      firmware: "fw",
      pinnedFingerprint: "fp",
      state: "connected",
    };
    const port: RouterPort = {
      read: async (name, opts) => {
        linkOnly.reads.push(Boolean(opts?.existingLinkOnly));
        readNames.push(name);
        return script.reads!(name, readNames.length);
      },
      write: async (_name, body, opts) => {
        linkOnly.writes.push(Boolean(opts.existingLinkOnly));
        if (script.noLink && opts.existingLinkOnly) {
          throw new SessionUnavailableError("disconnected", "no live link");
        }
        sent.push(body);
        script.onWrite?.(body, sent.length);
      },
    };
    const gate = createGate({
      db: t.db,
      mode: "fake",
      port,
      session: {
        status: () => status as never,
        probeReachable: async () => script.reachable ?? true,
      },
      lockout: createLockout(),
      enabledAreas: [specArea],
      allowUnverified: true,
    });
    return { gate, sent, readNames, status, linkOnly };
  }
  const led = (enable: unknown) => ({ ...FIXTURE, enable });

  it("a different value is restored at once, once (restored)", async () => {
    // snapshot true; read-back "weird" (neither); after the restore: true again
    const values = [led(true), led("weird"), led(true)];
    const { gate, sent } = scripted({ reads: () => values.shift() });
    const job = await gate.submit(ledSpec()).finished;
    expect(job).toMatchObject({ state: "restored", restoreAttempted: true });
    expect(sent).toHaveLength(2);
    expect(sent[1]!.params).toEqual(FIXTURE);
    expect(auditRepo.list(t.db, { limit: 10 }).map((r) => r.result)).toEqual([
      "restored",
      "mismatch",
    ]);
    expect(gate.writesStopped()).toBeUndefined();
  });

  it("the immediate read-back and the restore use only the existing link", async () => {
    const values = [led(true), led("weird"), led(true)];
    const s = scripted({ reads: () => values.shift() });
    await s.gate.submit(ledSpec()).finished;
    // reads: snapshot (any link), immediate read-back, post-restore read-back
    expect(s.linkOnly.reads).toEqual([false, true, true]);
    // writes: the write itself (may log in), then the same-link restore
    expect(s.linkOnly.writes).toEqual([false, true]);
  });

  it("with no link to restore on, the restore fails and writes stop", async () => {
    const values = [led(true), led("weird")];
    const s = scripted({ reads: () => values.shift(), noLink: true });
    // the first write is sent normally; only the restore insists on the link
    const job = await s.gate.submit(ledSpec()).finished;
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/restore was refused/);
    expect(s.sent).toHaveLength(1);
    expect(s.gate.writesStopped()).toMatchObject({ jobId: job.id });
  });

  it("a restore that does not verify ends failed and stops writes", async () => {
    const values = [led(true), led("weird"), led("still weird")];
    const { gate, sent } = scripted({ reads: () => values.shift() });
    const job = await gate.submit(ledSpec()).finished;
    expect(job.state).toBe("failed");
    expect(sent).toHaveLength(2);
    expect(gate.writesStopped()).toMatchObject({ jobId: job.id });
  });

  it("refuses to restore when the firmware changed since the snapshot", async () => {
    const values = [led(true), led("weird")];
    const s = scripted({
      reads: () => values.shift(),
      onWrite: () => void (s.status.firmware = "other"),
    });
    const job = await s.gate.submit(ledSpec()).finished;
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/restore is refused/);
    expect(s.sent).toHaveLength(1);
    expect(s.gate.writesStopped()).toBeDefined();
  });

  it("stops writes when the host key changed under a job", async () => {
    const values = [led(true), led(false)];
    const s = scripted({
      reads: () => values.shift(),
      onWrite: () => void (s.status.pinnedFingerprint = "other"),
    });
    const job = await s.gate.submit(ledSpec()).finished;
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/host key/);
    expect(s.gate.writesStopped()).toBeDefined();
  });

  it("snapshots every read the write affects, plus the verify read", async () => {
    const s = scripted(
      {
        reads: (name) =>
          name === "CLIENT_LIST_GET" ? { client_list: [], marker: 1 } : { black_list: [] },
        onWrite: () => undefined,
      },
      "clients",
    );
    const spec: WriteSpec = {
      area: "clients",
      write: "CLIENT_LIST_BLOCK",
      read: "CLIENT_LIST_GET",
      body: { operation: "block", params: { marker: 1 } },
      paths: ["marker"],
      restore: () => ({ operation: "unblock", params: {} }),
    };
    const job = await s.gate.submit(spec).finished;
    // CLIENT_LIST_GET + BLOCKED_LIST_GET before the write, then the read-back.
    expect(s.readNames.slice(0, 2).toSorted()).toEqual(["BLOCKED_LIST_GET", "CLIENT_LIST_GET"]);
    const ids = JSON.parse(job.snapshotIdsJson) as number[];
    expect(ids).toHaveLength(2);
    expect(ids.map((id) => snapshotsRepo.get(t.db, id)!.name).toSorted()).toEqual([
      "BLOCKED_LIST_GET",
      "CLIENT_LIST_GET",
    ]);
    expect(snapshotsRepo.get(t.db, job.snapshotId!)!.name).toBe("CLIENT_LIST_GET");
  });

  it("IPV6_SET verifies only the keys sent: extra read keys are ignored, a wrong sent key stops writes", async () => {
    const on = {
      enable_ipv6: true,
      wan_version: 1,
      wan: {
        dial_type: "dynamic_ipv6",
        get_addr_type: "auto",
        enable_auto_dns: true,
        ip_info: { ip: "2001:db8::1" },
      },
      lan: { assigned_type: "slaac", ip: "2001:db8::2", prefix: "64" },
    };
    const params = {
      enable_ipv6: true,
      wan: { dial_type: "dynamic_ipv6", get_addr_type: "auto", enable_auto_dns: true },
      lan: { assigned_type: "slaac" },
    };
    const ipv6Spec = (): WriteSpec => ({
      area: "ipv6",
      write: "IPV6_SET",
      read: "IPV6_GET",
      body: { operation: "set", params },
      paths: leafPaths(params),
      confirm: "ipv6",
    });
    expect(leafPaths(params)).toEqual([
      "enable_ipv6",
      "wan.dial_type",
      "wan.get_addr_type",
      "wan.enable_auto_dns",
      "lan.assigned_type",
    ]);

    const ok = scripted({ reads: () => on }, "ipv6");
    const job = await ok.gate.submit(ipv6Spec()).finished;
    expect(job.state).toBe("done");
    // IPV6_SET is watched (no restore given here: its revert would fail and stop writes)
    expect((await ok.gate.keepChanges(job.id))?.rollbackState).toBe("kept");
    // IPV6_GET, INTERNET_GET and the firewall list were snapshotted, not compared.
    expect(ok.readNames.slice(0, 5).toSorted()).toEqual([
      "INTERNET_GET",
      "IPV4_GET",
      "IPV6_CLIENT_LIST_GET",
      "IPV6_FIREWALL_LIST_GET",
      "IPV6_GET",
    ]);

    let ipv6Reads = 0;
    const bad = scripted(
      {
        reads: (name) =>
          name === "IPV6_GET" && ++ipv6Reads > 1
            ? { ...on, wan: { ...on.wan, dial_type: "pppoev6" } }
            : on,
      },
      "ipv6",
    );
    const failed = await bad.gate.submit(ipv6Spec()).finished;
    expect(failed.state).toBe("failed");
    expect(failed.error).toMatch(/wan\.dial_type/);
    expect(bad.gate.writesStopped()).toMatchObject({ jobId: failed.id });
    expect(bad.sent).toHaveLength(1); // disruptive: no automatic restore
  });

  it("a changed key missing from the snapshot is refused unless the spec allowNewKeys", async () => {
    const params = {
      enable_ipv6: true,
      wan: { dial_type: "dynamic_ipv6", get_addr_type: "auto", enable_auto_dns: true },
    };
    const spec = (over: Partial<WriteSpec> = {}): WriteSpec => ({
      area: "ipv6",
      write: "IPV6_SET",
      read: "IPV6_GET",
      body: { operation: "set", params },
      paths: leafPaths(params),
      confirm: "ipv6",
      ...over,
    });
    const make = () => {
      let wrote = false;
      return scripted(
        {
          reads: () => (wrote ? params : { enable_ipv6: false }),
          onWrite: () => void (wrote = true),
        },
        "ipv6",
      );
    };
    const refused = make();
    const bad = await refused.gate.submit(spec()).finished;
    expect(bad.state).toBe("failed");
    expect(bad.error).toMatch(/lacks a changed field/);
    expect(refused.sent).toHaveLength(0);
    const ok = make();
    const job = await ok.gate.submit(spec({ allowNewKeys: true })).finished;
    expect(job.state).toBe("done");
    expect(ok.sent).toHaveLength(1);
  });

  it("expectedPaths: a key that no longer holds sends nothing; one that holds goes through", async () => {
    const params = { enable_ipv6: false };
    const spec = (values: Record<string, unknown>): WriteSpec => ({
      area: "ipv6",
      write: "IPV6_SET",
      read: "IPV6_GET",
      body: { operation: "set", params },
      paths: ["enable_ipv6"],
      confirm: "ipv6",
      expectedPaths: { read: "IPV6_GET", values },
    });
    const s = scripted(
      { reads: () => ({ enable_ipv6: true, wan: { dial_type: "pppoev6" } }) },
      "ipv6",
    );
    const stale = await s.gate.submit(spec({ "wan.dial_type": "dynamic_ipv6" })).finished;
    expect(stale.state).toBe("failed");
    expect(stale.error).toMatch(/no longer holds wan\.dial_type/);
    expect(s.sent).toHaveLength(0);
  });

  it("a verify predicate that fails after the read-back fails the job and stops writes", async () => {
    const params = { enable_ipv6: false };
    let wrote = false;
    const s = scripted(
      {
        reads: () => (wrote ? { enable_ipv6: false, list: [] } : { enable_ipv6: true, list: [] }),
        onWrite: () => void (wrote = true),
      },
      "ipv6",
    );
    const job = await s.gate.submit({
      area: "ipv6",
      write: "IPV6_SET",
      read: "IPV6_GET",
      body: { operation: "set", params },
      paths: ["enable_ipv6"],
      confirm: "ipv6",
      verify: () => "the entry is missing",
      failureNote: "Step 1 is applied.",
    }).finished;
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/^Step 1 is applied\. \(.*the entry is missing/);
    expect(s.gate.writesStopped()).toBeTruthy();
  });

  it("expectedBefore: a snapshot that differs from the read the body was built from sends nothing", async () => {
    const s = scripted({ reads: () => led(true) });
    const stale = await s.gate.submit(
      ledSpec({ expectedBefore: { read: "AUTO_LED_GET", value: led(false) } }),
    ).finished;
    expect(stale.state).toBe("failed");
    expect(stale.error).toMatch(/changed since the body was built/);
    expect(s.sent).toHaveLength(0);
    const same = await s.gate.submit(
      ledSpec({
        body: ledBody(true),
        expectedBefore: { read: "AUTO_LED_GET", value: led(true) },
      }),
    ).finished;
    expect(same.state).toBe("done");
  });

  it("a write the Deco rejects (error_code != 0) ends failed, never done", async () => {
    fake.set({ rejectOpcodes: { [OP_LED_SET]: 5 } });
    const { gate } = setup();
    const job = await gate.submit(ledSpec({ body: ledBody(true) })).finished;
    // the LED already reads enable:true in the fixture: a read-back alone would pass
    expect(job.state).toBe("failed");
    expect(job.error).toMatch(/RouterRejectedError/);
    expect(fake.stats.writes).toBe(0);
  });

  it("a write that was sent but never verified stops writes", async () => {
    restoreLimits();
    restoreLimits = overrideLimits({ lockedPortProbeGapMs: 5, postWriteLockoutMs: 40 });
    let afterWrite = false;
    const s = scripted({
      reads: () => {
        if (afterWrite) throw new Error("port shut");
        return led(true);
      },
      onWrite: () => void (afterWrite = true),
      reachable: false,
    });
    const job = await s.gate.submit(ledSpec()).finished;
    expect(job.state).toBe("failed");
    expect(s.gate.writesStopped()).toMatchObject({ jobId: job.id });
  });

  it("SingleLoginEndedError ends the wait at once instead of waiting out the window", async () => {
    restoreLimits();
    restoreLimits = overrideLimits({ lockedPortProbeGapMs: 5, postWriteLockoutMs: 60_000 });
    let afterWrite = false;
    const s = scripted({
      reads: () => {
        if (afterWrite) throw new SingleLoginEndedError();
        return led(true);
      },
      onWrite: () => void (afterWrite = true),
    });
    const started = Date.now();
    const job = await s.gate.submit(ledSpec()).finished;
    expect(job.state).toBe("failed");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(s.readNames).toHaveLength(3); // snapshot, immediate read-back, one probe
  });

  it("a connection that failed before credentials were sent counts as not sent", async () => {
    const s = scripted({
      reads: () => led(true),
      onWrite: () => {
        throw new SshConnectError("refused", false);
      },
    });
    const job = await s.gate.submit(ledSpec()).finished;
    expect(job.state).toBe("failed");
    expect(s.readNames).toHaveLength(1); // no read-back: nothing was sent
    expect(s.gate.writesStopped()).toBeUndefined();
  });

  it("stopOnFailure: a restore-purpose job that never left still stops writes", async () => {
    const s = scripted({
      reads: () => led(true),
      onWrite: () => {
        throw new SshConnectError("refused", false);
      },
    });
    const job = await s.gate.submit(ledSpec({ stopOnFailure: true })).finished;
    expect(job.state).toBe("failed");
    expect(s.gate.writesStopped()).toMatchObject({ jobId: job.id });
  });

  it("a write that fails after credentials were sent is read back (it may have applied)", async () => {
    const values = [led(true), led(false)];
    const s = scripted({
      reads: () => values.shift(),
      onWrite: () => {
        throw new SshConnectError("lost", true);
      },
    });
    const job = await s.gate.submit(ledSpec()).finished;
    expect(job.state).toBe("done");
  });

  it("audit rows never hold a secret-looking value", async () => {
    const values = [{ wifi: { password: "hunter2" } }, { wifi: { password: "new" } }];
    const { gate } = scripted({ reads: () => values.shift() });
    const spec = ledSpec({
      body: { operation: "set", params: { wifi: { password: "new" } } },
      paths: ["wifi.password"],
    });
    await gate.submit(spec).finished;
    const text = JSON.stringify(auditRepo.list(t.db, { limit: 10 }));
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("new");
    expect(text).toContain("[redacted]");
  });
});

describe("restore_json", () => {
  it("reads the wrapper and an old bare body", () => {
    const body = ledBody(true);
    expect(parseRestore(JSON.stringify({ body, write: "X" }))).toEqual({ body, write: "X" });
    expect(parseRestore(JSON.stringify(body))).toEqual({ body });
    expect(parseRestore(null)).toEqual({});
  });
});
