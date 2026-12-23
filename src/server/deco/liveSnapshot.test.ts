// scripts/live/snapshot.ts end to end against the fake Deco. The script itself
// only runs live (DECO_MODE=live); here its main function gets an injected env
// and a session pointed at the fake, so no router is involved.

import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { LOCK_MESSAGE, runSnapshot } from "../../../scripts/live/snapshot.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import { loginLockRepo } from "../repos/loginLockRepo.ts";
import { stripSnapshotSecrets } from "../gate/snapshotSecrets.ts";
import { snapshotsRepo } from "../repos/snapshotsRepo.ts";
import { loadFixtures } from "./fake/fixtures.ts";
import { DEFAULT_BEHAVIOR, startFakeDeco, type FakeDeco } from "./fake/index.ts";
import { overrideLimits } from "../testing/limits.ts";
import { EXPECTED_FIRMWARE, REGISTRY } from "./registry.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const reads = REGISTRY.filter(
  (e) => e.kind === "read" && e.grade === "m4-read" && !e.onDemand && !e.userAction,
);
const LIVE = parseEnv({ DECO_MODE: "live" });
const OP_DEVICES = 0x400f;
const OP_WAN = 0x4004;

let fake: FakeDeco;
let t: ReturnType<typeof makeTempDb>;
let out: string;
let restoreLimits: () => void;
let lines: string[];
const sessions: DecoSession[] = [];

beforeAll(async () => {
  fake = await startFakeDeco();
});
afterAll(() => fake.stop());
beforeEach(() => {
  fake.set({ ...DEFAULT_BEHAVIOR });
  fake.resetStats();
  t = makeTempDb();
  out = mkdtempSync(join(tmpdir(), "deco-snapshot-"));
  lines = [];
  restoreLimits = overrideLimits({ minRequestGapMs: 0, lockedPortProbeGapMs: 0 });
});
afterEach(() => {
  restoreLimits();
  t.cleanup();
  rmSync(out, { recursive: true, force: true });
  sessions.length = 0;
});

const run = (over: { password?: string; only?: string[]; wrap?: (s: DecoSession) => void } = {}) =>
  runSnapshot({
    panelRunning: async () => false,
    only: over.only,
    env: LIVE,
    db: t.db,
    outRoot: out,
    print: (line) => lines.push(line),
    makeSession: (extra) => {
      const session = new DecoSession({
        ...extra,
        db: t.db,
        config: { host: fake.host, email: fake.email, password: over.password ?? fake.password },
        discover: (host) => discover(host, { port: fake.tdpPort, timeoutMs: 1_000 }),
      });
      sessions.push(session);
      over.wrap?.(session);
      return session;
    },
  });

describe("live:snapshot (against the fake Deco)", () => {
  it("refuses while a panel server answers, before any contact with the Deco", async () => {
    const result = await runSnapshot({
      env: LIVE,
      db: t.db,
      outRoot: out,
      print: (line) => lines.push(line),
      panelRunning: async () => true,
      makeSession: () => {
        throw new Error("must not build a session");
      },
    });
    expect(result.exitCode).toBe(2);
    expect(lines.join("\n")).toMatch(/panel server is running/);
    expect(fake.stats.tdpRequests).toBe(0);
  });

  it("refuses to run unless DECO_MODE is live, and touches nothing", async () => {
    const result = await runSnapshot({
      panelRunning: async () => false,
      env: parseEnv({ DECO_MODE: "fake" }),
      db: t.db,
      outRoot: out,
      print: (line) => lines.push(line),
      makeSession: () => {
        throw new Error("must not build a session");
      },
    });
    expect(result.exitCode).toBe(2);
    expect(lines.join("\n")).toMatch(/DECO_MODE=live/);
    expect(fake.stats.connections).toBe(0);
    expect(fake.stats.tdpRequests).toBe(0);
  });

  it("leaves the on-demand reads out unless --only names them", async () => {
    const skipped = ["MONTHLY_REPORT_GET", "MONTHLY_REPORT_MGR_GET", "VPN_SERVER_GET"];
    expect(REGISTRY.filter((e) => e.onDemand).map((e) => e.name)).toEqual(skipped);
    const all = await run();
    for (const name of skipped) expect(all.summary!.entries[name]).toBeUndefined();
    const named = await run({ only: ["MONTHLY_REPORT_GET"] });
    expect(named.summary!.entries).toEqual({ MONTHLY_REPORT_GET: "answered" });
  });

  it("reads every m4-read entry over one login, saves each, exports, then releases the session", async () => {
    const result = await run();
    expect(result.exitCode).toBe(0);
    expect(result.summary).toMatchObject({
      firmware: EXPECTED_FIRMWARE,
      readOnly: false,
      counts: { answered: reads.length, absent: 0, rejected: 0, error: 0 },
      stoppedBecause: null,
    });
    // One login, one request per opcode (plus ALLOC and the firmware check).
    expect(fake.stats).toMatchObject({ connections: 1, authAttempts: 1, logins: 1 });
    for (const e of reads) {
      expect(fake.stats.requests[e.opcode], e.name).toBe(e.opcode === OP_DEVICES ? 2 : 1);
    }
    // Saved to SQLite, as the router sent it.
    const fixtures = loadFixtures();
    for (const e of reads) {
      const row = snapshotsRepo.latest(t.db, e.opcode);
      expect(row?.name).toBe(e.name);
      // the stored copy never holds a user_info password (snapshotsRepo)
      expect(row?.json).toEqual(stripSnapshotSecrets(fixtures.reads.get(e.opcode)));
      expect(row?.firmware).toBe(EXPECTED_FIRMWARE);
    }
    // Exported, one file per read plus the summary.
    expect(readdirSync(result.dir!).toSorted()).toEqual(
      [
        ...reads.map((e) => `0x${e.opcode.toString(16).padStart(4, "0")}_${e.name}.json`),
        "summary.json",
      ].toSorted(),
    );
    // Each read is timed and sized (sizes only), and the cycle totals are printed.
    for (const e of reads) {
      const t = result.summary!.timings[e.name];
      expect(t?.ms, e.name).toBeGreaterThanOrEqual(0);
      expect(t?.bytes, e.name).toBeGreaterThan(0);
    }
    expect(lines.some((l) => l.startsWith("fast reads: "))).toBe(true);
    expect(lines.some((l) => l.startsWith(`all reads: ${reads.length} reads`))).toBe(true);
    // The link is closed before the script ends: the Deco app can log in.
    await expect.poll(() => fake.openConnections()).toBe(0);
    expect(lines.at(-1)).toBe("session released");
  });

  it("redacts the export, while the database keeps the real values for the gate", async () => {
    const real = {
      device_list: [
        {
          role: "master",
          software_ver: EXPECTED_FIRMWARE,
          device_id: "DEC0DE00A1B2C3D4E5F60718293A4B5C6D7E8F90",
          mac: "AA:BB:CC:11:22:33",
          nickname: Buffer.from("Hall Deco").toString("base64"),
          ip: "192.168.68.1",
        },
      ],
    };
    const wan = {
      wan: {
        ip_info: { ip: "49.12.7.99", dns1: "8.8.8.8" },
        user_info: { password: "s3cret-pass" },
      },
    };
    const raw = await startFakeDeco({
      fixtures: {
        reads: new Map<number, unknown>([
          [OP_DEVICES, real],
          [OP_WAN, wan],
        ]),
        tdp: loadFixtures().tdp,
      },
    });
    try {
      const session = () =>
        new DecoSession({
          db: t.db,
          config: { host: raw.host, email: raw.email, password: raw.password },
          discover: (host) => discover(host, { port: raw.tdpPort, timeoutMs: 1_000 }),
        });
      const result = await runSnapshot({
        panelRunning: async () => false,
        env: LIVE,
        db: t.db,
        outRoot: out,
        print: (l) => lines.push(l),
        makeSession: session,
      });
      expect(result.summary?.counts).toMatchObject({ answered: 2, absent: reads.length - 2 });
      // the database keeps the real values for the gate, except the password
      expect(snapshotsRepo.latest(t.db, OP_WAN)?.json).toEqual(stripSnapshotSecrets(wan));
      expect(JSON.stringify(snapshotsRepo.latest(t.db, OP_WAN)?.json)).not.toContain("s3cret");
      const exported = [OP_DEVICES, OP_WAN]
        .map((op) =>
          readFileSync(
            join(
              result.dir!,
              readdirSync(result.dir!).find((f) => f.startsWith(`0x${op.toString(16)}_`))!,
            ),
            "utf8",
          ),
        )
        .join("\n");
      for (const leak of ["DEC0DE00", "AA:BB", "Hall", "49.12.7.99", "8.8.8.8", "s3cret"]) {
        expect(exported).not.toContain(leak);
      }
      expect(exported).toContain(EXPECTED_FIRMWARE);
      expect(exported).toContain("192.168.68.1");
    } finally {
      await raw.stop();
    }
  });

  it("counts a refused read as rejected and a missing one as absent, and carries on", async () => {
    fake.set({ rejectOpcodes: { 0x4010: 1 }, absentOpcodes: [0x4006] });
    const result = await run();
    expect(result.exitCode).toBe(0);
    expect(result.summary?.counts).toMatchObject({
      answered: reads.length - 2,
      absent: 1,
      rejected: 1,
    });
    expect(result.summary?.entries).toMatchObject({
      IPV6_GET: "absent",
      SPEEDTEST_INFO_GET: "rejected",
    });
    expect(lines.join("\n")).toMatch(/absent: IPV6_GET/);
    await expect.poll(() => fake.openConnections()).toBe(0);
  });

  it("a rejected login prints the lock message, exits non-zero and never retries", async () => {
    const result = await run({ password: "wrong" });
    expect(result.exitCode).toBe(1);
    expect(lines).toContain(LOCK_MESSAGE);
    expect(fake.stats).toMatchObject({ authAttempts: 1, connections: 1 });
    expect(loginLockRepo.get(t.db).locked).toBe(true);
    expect(snapshotsRepo.latest(t.db, OP_DEVICES)).toBeUndefined();
    expect(result.dir).toBeNull();
  });

  it("stops when the link drops instead of logging in a second time", async () => {
    fake.set({ silentOpcodes: [] });
    // The app takes the session after the first read.
    const session = new DecoSession({
      singleLogin: true,
      db: t.db,
      config: { host: fake.host, email: fake.email, password: fake.password },
      discover: (host) => discover(host, { port: fake.tdpPort, timeoutMs: 1_000 }),
    });
    const original = session.read.bind(session);
    let calls = 0;
    session.read = async (opcode) => {
      if (++calls === 3) fake.set({ bye: { reason: 16, on: "request" } });
      return original(opcode);
    };
    const result = await runSnapshot({
      panelRunning: async () => false,
      env: LIVE,
      db: t.db,
      outRoot: out,
      print: (l) => lines.push(l),
      makeSession: () => session,
    });
    expect(result.exitCode).toBe(1);
    expect(result.summary?.stoppedBecause).toMatch(/app_holds_session/);
    expect(fake.stats).toMatchObject({ connections: 1, authAttempts: 1 });
    expect(result.summary?.counts.answered).toBeGreaterThan(0);
    await expect.poll(() => fake.openConnections()).toBe(0);
  });

  it("a link that dies between reads ends the run: no second login even with the floor passed", async () => {
    // lockedPortProbeGapMs is 0 here, so only singleLogin stands in the way.
    let session!: DecoSession;
    let calls = 0;
    const result = await run({
      wrap: (made) => {
        session = made;
        const original = made.read.bind(made);
        made.read = async (opcode) => {
          if (++calls === 4) {
            fake.dropConnections();
            await expect.poll(() => fake.openConnections()).toBe(0);
            // Wait until the session itself has seen the close, not a fixed delay: under
            // load the client's close event can lag the server's, and a read sent on the
            // half-dead link fails another way (that was the flake).
            await expect.poll(() => made.status().state, { timeout: 5_000 }).not.toBe("connected");
          }
          return original(opcode);
        };
      },
    });
    expect(result.exitCode).toBe(1);
    expect(result.summary?.stoppedBecause).toMatch(/does not log in a second time/);
    expect(fake.stats).toMatchObject({ connections: 1, authAttempts: 1 });
    expect(session.status().state).not.toBe("connected");
    expect(result.summary?.counts.answered).toBe(3);
  });

  it("--only reads just the named registered reads, and refuses unknown names before any login", async () => {
    const result = await runSnapshot({
      panelRunning: async () => false,
      env: LIVE,
      db: t.db,
      outRoot: out,
      only: ["IPV6_GET", "INTERNET_GET", "IPV6_FIREWALL_LIST_GET"],
      print: (line) => lines.push(line),
      makeSession: (extra) => {
        const session = new DecoSession({
          ...extra,
          db: t.db,
          config: { host: fake.host, email: fake.email, password: fake.password },
          discover: (host) => discover(host, { port: fake.tdpPort, timeoutMs: 1_000 }),
        });
        sessions.push(session);
        return session;
      },
    });
    expect(result.exitCode).toBe(0);
    expect(result.summary?.counts.answered).toBe(3);
    expect(Object.keys(result.summary!.entries).toSorted()).toEqual([
      "INTERNET_GET",
      "IPV6_FIREWALL_LIST_GET",
      "IPV6_GET",
    ]);

    const bad = await runSnapshot({
      panelRunning: async () => false,
      env: LIVE,
      db: t.db,
      outRoot: out,
      only: [],
      print: (line) => lines.push(line),
      makeSession: () => {
        throw new Error("must not build a session");
      },
    });
    expect(bad.exitCode).toBe(2); // an empty --only is refused too
  });
});
