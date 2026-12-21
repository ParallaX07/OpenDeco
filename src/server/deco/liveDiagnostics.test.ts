// scripts/live/diagnostics.ts against the fake Deco and a fake probe: read-only, one login,
// operator answers drive the run, the record is redacted. No network beyond the fake's loopback.

import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import {
  assertReadOnly,
  CommandQueue,
  collectDistinct,
  formatSampleLine,
  readOnlyPort,
  redactRecord,
  routerStatusOf,
  runDiagnostics,
  DIAG_READS,
  READY_CHECKLIST,
  WATCH_READS,
} from "../../../scripts/live/diagnostics.ts";
import { makeTempDb } from "../db/testDb.ts";
import { parseEnv } from "../env.ts";
import type { DiagnosticsProbe } from "../features/connectivity/connectivity.ts";
import { writeJobsRepo } from "../repos/writeJobsRepo.ts";
import { loginLockRepo } from "../repos/loginLockRepo.ts";
import { overrideLimits } from "../testing/limits.ts";
import { DEFAULT_BEHAVIOR, startFakeDeco, type FakeDeco } from "./fake/index.ts";
import { REGISTRY } from "./registry.ts";
import { DecoSession } from "./session.ts";
import { discover } from "./tdp.ts";

const LIVE = parseEnv({ DECO_MODE: "live" });
const probe: DiagnosticsProbe = {
  ping: async () => "unavailable",
  resolve: async () => true,
  pingStats: async () => ({ status: "ok", sent: 3, received: 3, lossPct: 0, rttAvgMs: 5 }) as never,
  tracepath: async () => ({ status: "unavailable" }),
  lookup: async () => ({ status: "unavailable" }),
  icmpMode: async () => "unavailable",
};

describe("pure helpers", () => {
  it("refuses any name that is not a registry read", () => {
    const write = REGISTRY.find((e) => e.kind === "write")!;
    expect(() => assertReadOnly([write.name])).toThrow(/read-only/);
    expect(() => assertReadOnly(["NOPE"])).toThrow(/read-only/);
    expect(() => assertReadOnly([...WATCH_READS, ...DIAG_READS])).not.toThrow();
  });

  it("the port never writes and never reads a write", async () => {
    const write = REGISTRY.find((e) => e.kind === "write")!;
    const port = readOnlyPort({ read: async () => "ok" });
    expect(() => port.write(write.name, { operation: "write", params: {} }, {} as never)).toThrow();
    await expect(Promise.resolve().then(() => port.read(write.name))).rejects.toThrow(/read-only/);
    await expect(port.read("INTERNET_GET")).resolves.toBe("ok");
  });

  it("reads the router status and lists each distinct raw value", () => {
    const status = routerStatusOf(
      {
        link_status: "unplugged",
        ipv4: { inet_status: "offline", dial_status: "connecting", error_code: 5 },
      },
      {
        device_list: [
          { role: "master", inet_error_msg: "unplugged" },
          { role: "slave", inet_error_msg: "well" },
        ],
      },
    )!;
    expect(status.nodes.map((n) => n.inetErrorMsg)).toEqual(["unplugged", "well"]);
    const d = collectDistinct([status, null]);
    expect(d["link_status"]).toEqual(["unplugged"]);
    expect(d["node.inet_error_msg"]).toEqual(["unplugged", "well"]);
    expect(d["ipv4.error_code"]).toEqual([5]);
    expect(
      formatSampleLine(
        {
          ts: 0,
          inetStatus: "offline",
          dialStatus: "connecting",
          linkStatus: "unplugged",
          gatewayLoss: 100,
          v4Loss: 100,
          v6Loss: null,
        } as never,
        status,
      ),
    ).toMatch(
      /inet=offline dial=connecting link=unplugged node_err=\[master:unplugged,slave:well\] error_code=5 loss gateway=100% public4=100% public6=-/,
    );
  });

  it("redacts MACs, ids, public IPs and usernames in the record", () => {
    const text = redactRecord({
      transitions: [
        {
          internet: {
            ipv4: {
              ip_info: { ip: "93.184.216.34" },
              username: "isp-user@example",
              password: "hunter2",
            },
          },
          devices: { device_list: [{ device_id: "a".repeat(40), mac: "AA-BB-CC-DD-EE-FF" }] },
        },
      ],
    });
    for (const secret of [
      "93.184.216.34",
      "isp-user",
      "hunter2",
      "a".repeat(40),
      "AA-BB-CC-DD-EE-FF",
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it("a command queue wakes a wait and lowercases answers", async () => {
    const q = new CommandQueue();
    const waiting = q.wait(10_000);
    q.push(" DIAG \n");
    await waiting;
    expect(q.take()).toBe("diag");
    expect(q.take()).toBeUndefined();
  });
});

describe("live:diagnostics (against the fake Deco)", () => {
  let fake: FakeDeco;
  let t: ReturnType<typeof makeTempDb>;
  let out: string;
  let restore: () => void;
  let lines: string[];

  beforeAll(async () => {
    fake = await startFakeDeco();
  });
  afterAll(() => fake.stop());
  beforeEach(() => {
    fake.set({ ...DEFAULT_BEHAVIOR });
    fake.resetStats();
    t = makeTempDb();
    out = mkdtempSync(join(tmpdir(), "deco-diag-"));
    lines = [];
    restore = overrideLimits({
      minRequestGapMs: 0,
      lockedPortProbeGapMs: 0,
      fastPollMs: 20,
      diagHistoryIntervalMs: 60,
      diagMinRunGapMs: 0,
    });
  });
  afterEach(() => {
    restore();
    t.cleanup();
    rmSync(out, { recursive: true, force: true });
  });

  // `ready` is answered up front unless the test says otherwise.
  const run = (
    commands: CommandQueue,
    extra: Partial<Parameters<typeof runDiagnostics>[0]> = {},
    ready = true,
  ) => {
    if (ready) commands.push("ready");
    return runDiagnostics({
      env: LIVE,
      db: t.db,
      commands,
      probe,
      outDir: out,
      panelRunning: async () => false,
      print: (l) => lines.push(l),
      makeSession: (x) =>
        new DecoSession({
          ...x,
          db: t.db,
          config: { host: fake.host, email: fake.email, password: fake.password },
          discover: (host) => discover(host, { port: fake.tdpPort, timeoutMs: 1_000 }),
        }),
      ...extra,
    });
  };

  it("refuses unless live, and when a panel server answers", async () => {
    const q = new CommandQueue();
    expect((await run(q, { env: parseEnv({ DECO_MODE: "fake" }) })).exitCode).toBe(2);
    expect((await run(q, { panelRunning: async () => true })).exitCode).toBe(2);
    expect(fake.stats.connections).toBe(0);
  });

  it("refuses while logins are locked", async () => {
    loginLockRepo.set(t.db, "test", Date.now());
    expect((await run(new CommandQueue())).exitCode).toBe(2);
    expect(fake.stats.connections).toBe(0);
  });

  it("baselines, watches, answers diag and done, records, and releases the session", async () => {
    const q = new CommandQueue();
    setTimeout(() => q.push("diag"), 300);
    setTimeout(() => q.push("done"), 600);
    const result = await run(q);
    expect(result.exitCode).toBe(0);
    const text = lines.join("\n");
    expect(text).toMatch(/diagnostics \(baseline\)/);
    expect(text).toMatch(/diagnostics \(operator\)/);
    expect(text).toMatch(/inet=\S+ dial=\S+ link=\S+/);
    expect(text).toMatch(/session released/);
    expect(fake.stats.connections).toBe(1);
    const files = readdirSync(out);
    expect(files).toHaveLength(1);
    const rec = JSON.parse(readFileSync(join(out, files[0]!), "utf8"));
    expect(rec.verdicts).toHaveLength(2);
    expect(rec.samples.length).toBeGreaterThan(1);
    expect(rec.stoppedBecause).toBe("operator said done");
  });

  it("stops at the maximum duration", async () => {
    const result = await run(new CommandQueue(), { maxMs: 250 });
    expect(result.exitCode).toBe(0);
    expect(lines.join("\n")).toMatch(/session released/);
  });

  it("a rejected login prints the lock message, locks, and exits non-zero", async () => {
    const result = await run(new CommandQueue(), {
      makeSession: (x) =>
        new DecoSession({
          ...x,
          db: t.db,
          config: { host: fake.host, email: fake.email, password: "wrong" },
          discover: (host) => discover(host, { port: fake.tdpPort, timeoutMs: 1_000 }),
        }),
    });
    expect(result.exitCode).toBe(1);
    expect(loginLockRepo.get(t.db).locked).toBe(true);
    expect(fake.stats.authAttempts).toBe(1);
    expect(lines.join("\n")).toMatch(/rejected the login/);
  });

  it("refuses while a job is in flight in the live database, before any login", async () => {
    writeJobsRepo.create(t.db, {
      area: "led",
      name: "AUTO_LED_SET",
      opcode: 0x401b,
      disruptive: false,
      requestJson: "{}",
      createdAt: 1,
      updatedAt: 1,
    });
    const result = await run(new CommandQueue());
    expect(result.exitCode).toBe(2);
    expect(lines.join("\n")).toMatch(/in flight/);
    expect(fake.stats.connections).toBe(0);
  });

  it("prints the checklist and sends nothing until the operator answers ready", async () => {
    const q = new CommandQueue();
    const running = run(q, {}, false);
    await new Promise((r) => setTimeout(r, 150));
    expect(fake.stats.connections).toBe(0);
    const text = lines.join("\n");
    for (const item of READY_CHECKLIST) expect(text).toContain(item);
    q.push("done");
    expect((await running).exitCode).toBe(2);
    expect(fake.stats.connections).toBe(0);
  });

  it("sends only read opcodes, over one login", async () => {
    const q = new CommandQueue();
    setTimeout(() => q.push("done"), 300);
    await run(q);
    const readOpcodes = new Set([
      1,
      ...REGISTRY.filter((e) => e.kind === "read").map((e) => e.opcode),
    ]);
    const sent = Object.keys(fake.stats.requests).map(Number);
    expect(sent.length).toBeGreaterThan(1);
    for (const op of sent) expect(readOpcodes.has(op)).toBe(true);
    expect(fake.stats.writes).toBe(0);
    expect(fake.stats.authAttempts).toBe(1);
  });

  it("a link drop mid-watch makes no second login and the later lines say the status is not fresh", async () => {
    const q = new CommandQueue();
    setTimeout(() => fake.dropConnections(), 300);
    setTimeout(() => q.push("done"), 800);
    const result = await run(q);
    expect(result.exitCode).toBe(0);
    expect(fake.stats.connections).toBe(1);
    expect(fake.stats.authAttempts).toBe(1);
    const watch = lines.filter((l) => /^\d\d:\d\d:\d\dZ inet=/.test(l));
    expect(watch.at(-1)).toMatch(/router status not fresh/);
    expect(lines.join("\n")).toMatch(/session released/);
  });

  it("an abort writes the record and releases the session", async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 300);
    const result = await run(new CommandQueue(), { signal: abort.signal });
    expect(result.exitCode).toBe(0);
    expect(result.file).not.toBeNull();
    const rec = JSON.parse(readFileSync(result.file!, "utf8"));
    expect(rec.stoppedBecause).toBe("interrupted");
    expect(lines.join("\n")).toMatch(/session released/);
    await vi.waitFor(() => expect(fake.openConnections()).toBe(0));
  });
});
