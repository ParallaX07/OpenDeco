// Which read the Deco is asked next: the newest screen's first, abandoned ones never, writes
// where they always were. Against the fake Deco, one read at a time with a gap between them.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { createApp } from "../app.ts";
import { makeTempDb } from "../db/testDb.ts";
import { DEFAULT_BEHAVIOR, startFakeDeco, type FakeDeco } from "../deco/fake/index.ts";
import type { RouterPort } from "../deco/port.ts";
import { getEntry } from "../deco/registry.ts";
import { limits } from "../limits.ts";
import { overrideLimits } from "../testing/limits.ts";
import { authed, login, panelEnv, stubGate, stubSession } from "../testing/panel.ts";
import { panelStack } from "../testing/soak.ts";
import { createReads, forScreen } from "./reads.ts";

// Far longer than a request takes to reach the queue, also on a loaded machine.
const GAP = 100;
const op = (name: string) => getEntry(name)!.opcode;

let fake: FakeDeco;
let t: ReturnType<typeof makeTempDb>;
let restoreLimits: () => void;
let stack: Awaited<ReturnType<typeof panelStack>>;
let seen: number[] = [];

beforeAll(async () => {
  fake = await startFakeDeco();
});
afterAll(() => fake.stop());
beforeEach(async () => {
  restoreLimits = overrideLimits({
    minRequestGapMs: GAP,
    lockedPortProbeGapMs: 5,
    lockNeverClosedCutoffMs: 25,
  });
  fake.set({ ...DEFAULT_BEHAVIOR, onRequest: (opcode) => void seen.push(opcode) });
  fake.resetStats();
  fake.resetState();
  t = makeTempDb();
  stack = await panelStack(t.db, fake);
  // Logged in before the test: what is measured is the queue.
  await stack.session.read(op("AUTO_LED_GET"));
  seen = [];
});
afterEach(async () => {
  await stack.close();
  restoreLimits();
  t.cleanup();
});

// Runs `act` once, while the first read from now on is on the wire.
const duringFirstRead = (act: () => void) => {
  let done = false;
  fake.behavior.onRequest = (opcode) => {
    seen.push(opcode);
    if (done) return;
    done = true;
    act();
  };
};
const idle = async () => {
  let n = -1;
  while (n !== seen.length) {
    n = seen.length;
    await new Promise((r) => setTimeout(r, GAP * 4));
  }
};
const times = (opcode: number) => seen.filter((o) => o === opcode).length;

// What each screen reads when nothing is cached, in order: asked of a second panel, so that the
// cache of the one under test stays empty.
async function readsOf(path: string): Promise<number[]> {
  const db = makeTempDb();
  const other = await panelStack(db.db, fake);
  await other.session.read(op("AUTO_LED_GET"));
  seen = [];
  await other.api(path);
  const got = [...seen];
  await other.close();
  db.cleanup();
  // The one under test logs in again, out of sight.
  await stack.session.releaseForApp();
  stack.session.resume();
  await new Promise((r) => setTimeout(r, limits.lockedPortProbeGapMs * 2));
  await stack.session.read(op("AUTO_LED_GET"));
  seen = [];
  return got;
}

describe("the read queue", { timeout: 30_000 }, () => {
  it("sends the newest screen's reads before the older screen's remaining ones", async () => {
    const overview = await readsOf("/api/overview");
    const clients = await readsOf("/api/reservations");
    let second: unknown;
    duringFirstRead(() => (second = stack.api("/api/reservations")));
    await stack.api("/api/overview");
    await second;
    const lastOfClients = Math.max(...clients.map((o) => seen.indexOf(o)));
    // The one on the wire when the new screen was opened was already sent.
    const left = overview.filter((o) => o !== seen[0] && !clients.includes(o));
    expect(left.length).toBeGreaterThan(0);
    for (const o of left) expect(seen.indexOf(o)).toBeGreaterThan(lastOfClients);
    // Coalesced as before: no read twice.
    expect(seen.length).toBe(new Set([...overview, ...clients]).size);
  });

  it("never sends the reads of a request that was left", async () => {
    const overview = await readsOf("/api/overview");
    const gone = new AbortController();
    duringFirstRead(() => gone.abort());
    await stack.api("/api/overview", { signal: gone.signal });
    await idle();
    // Only the one already on its way.
    expect(seen).toEqual([overview[0]]);
    // It filled the cache; the rest are asked for by the next screen that wants them, once.
    expect((await stack.api("/api/overview")).status).toBe(200);
    for (const o of overview) expect(times(o)).toBe(1);
  });

  it("keeps a read another request still waits for", async () => {
    const overview = await readsOf("/api/overview");
    const gone = new AbortController();
    duringFirstRead(() => gone.abort());
    const first = stack.api("/api/overview", { signal: gone.signal });
    const second = stack.api("/api/overview");
    await first;
    expect((await second).status).toBe(200);
    expect(seen).toEqual(overview);
  });

  it("asks for no read twice over a round of polls that switches screens", async () => {
    const paths = ["/api/overview", "/api/clients", "/api/wifi", "/api/overview"];
    const wanted = new Set<number>();
    for (const p of paths) for (const o of await readsOf(p)) wanted.add(o);
    const poll = () => Promise.all(paths.map(async (p) => (await stack.api(p)).status));
    expect(await poll()).toEqual([200, 200, 200, 200]);
    expect(await poll()).toEqual([200, 200, 200, 200]);
    expect(seen.length).toBe(wanted.size);
  });

  it("lets no screen read pass a gate job, nor the job pass reads queued before it", async () => {
    const overview = await readsOf("/api/overview");
    const theirs = (await readsOf("/api/wifi")).filter((o) => !overview.includes(o));
    let save: ReturnType<typeof stack.api> | undefined;
    let after: ReturnType<typeof stack.api> | undefined;
    duringFirstRead(() => {
      save = Promise.resolve(
        stack.api("/api/led/save", { method: "POST", body: { mode: "scheduled" } }),
      );
      // The newer screen, asked for once the write path's first read is in the queue.
      setTimeout(() => (after = Promise.resolve(stack.api("/api/wifi"))), GAP / 2);
    });
    await stack.api("/api/overview");
    expect((await save!).status).toBe(202);
    await after!;
    await stack.gate.settled();
    const led = seen.indexOf(op("AUTO_LED_GET"));
    for (const o of overview) expect(seen.indexOf(o)).toBeLessThan(led);
    // What only the newer screen reads was asked for after the write path's read.
    expect(theirs.length).toBeGreaterThan(0);
    for (const o of theirs) expect(seen.indexOf(o)).toBeGreaterThan(led);
    expect(times(op("AUTO_LED_SET"))).toBe(1);
  });

  it("sends a read that has waited too long ahead of newer ones", async () => {
    const overview = await readsOf("/api/overview");
    restoreLimits();
    restoreLimits = overrideLimits({ minRequestGapMs: GAP, screenReadMaxWaitMs: GAP / 2 });
    let second: unknown;
    duringFirstRead(() => (second = stack.api("/api/reservations")));
    await stack.api("/api/overview");
    await second;
    // Every older read has waited past the limit by its turn: nothing overtakes it.
    expect(seen.slice(0, overview.length)).toEqual(overview);
    expect(seen.length).toBeGreaterThan(overview.length);
  });
});

describe("a job started by a request", () => {
  it("reads without a ticket, also after the request is left", async () => {
    const tmp = makeTempDb();
    const asked: { name: string; ticket: unknown }[] = [];
    const port: RouterPort = {
      read: async (name, opts) => {
        asked.push({ name, ticket: opts?.ticket });
        return { enable: true, enable_night_mode: false, time_begin: 1320, time_end: 420 };
      },
      write: async () => undefined,
    };
    const session = stubSession();
    const reads = createReads({ port, session });
    let go!: () => void;
    const held = new Promise<void>((r) => (go = r));
    let job: Promise<unknown> | undefined;
    const gate = {
      ...stubGate(tmp.db),
      preflight: () => {},
      check: () => {},
      submit: () => {
        job = held.then(() => forScreen(reads).get("DEVICE_LIST_GET"));
        return { jobId: 1, finished: Promise.resolve({} as never) };
      },
    };
    const app = createApp(await panelEnv(), { db: tmp.db, port, session, gate, reads });
    const left = new AbortController();
    const res = await authed(app, await login(app))("/api/led/save", {
      method: "POST",
      body: { mode: "scheduled" },
      signal: left.signal,
    });
    expect(res.status).toBe(202);
    left.abort();
    go();
    await job;
    expect(asked.at(-1)).toEqual({ name: "DEVICE_LIST_GET", ticket: undefined });
    tmp.cleanup();
  });
});
