import { describe, expect, it } from "vite-plus/test";
import { makeTempDb } from "../db/testDb.ts";
import { writeJobs } from "../db/schema.ts";
import { withReadCache } from "../deco/cachedPort.ts";
import type { RouterPort } from "../deco/port.ts";
import { SessionUnavailableError } from "../deco/session.ts";
import { limits } from "../limits.ts";
import { STALE_REFETCH_MS } from "../../shared/cadence.ts";
import { createReads, forScreen, readMeta, unsettledWrites } from "./reads.ts";

const session = { status: () => ({ state: "connected", retryAt: null }) as never };

describe("reads cache and invalidate", () => {
  it("does not cache a read that was in flight when invalidate ran", async () => {
    let value = "old";
    let release!: () => void;
    let held = true;
    const port: RouterPort = {
      async read() {
        const seen = value;
        if (held) await new Promise<void>((r) => (release = r));
        return seen;
      },
      write: async () => undefined,
    };
    const reads = createReads({ port, session, now: () => 0 });
    const first = reads.get("IP_RESERVATION_LIST_GET"); // starts before the write
    await Promise.resolve();
    value = "new"; // the write lands
    reads.invalidate("IP_RESERVATION_LIST_GET");
    held = false;
    release();
    await first;
    expect((await reads.get("IP_RESERVATION_LIST_GET")).value).toBe("new");
  });

  it("a read started after invalidate is cached while the older one is ignored", async () => {
    let calls = 0;
    const port: RouterPort = { read: async () => ++calls, write: async () => undefined };
    const reads = createReads({ port, session, now: () => 0 });
    await reads.get("X");
    reads.invalidate("X");
    expect((await reads.get("X")).value).toBe(2);
    expect((await reads.get("X")).value).toBe(2);
    expect(calls).toBe(2);
  });

  it("a reader that may log in does not share the fate of one that may not", async () => {
    const port: RouterPort = {
      read: async (_name, o) => {
        await Promise.resolve();
        if (o?.existingLinkOnly) throw new SessionUnavailableError("unreachable", "no link");
        return "v";
      },
      write: async () => undefined,
    };
    const reads = createReads({ port, session, now: () => 0 });
    const linkOnly = reads.get("X", { existingLinkOnly: true });
    const normal = reads.get("X");
    await expect(linkOnly).rejects.toThrow();
    expect((await normal).value).toBe("v");
  });

  it("with nothing cached, waits for a login under way; a real wait still fails", async () => {
    const sess = { status: () => ({ state: "reconnect_wait", retryAt: 9 }) as never };
    let refuse = false;
    const port: RouterPort = {
      read: async () => {
        if (refuse) throw new SessionUnavailableError("reconnect_wait", "waiting", 9);
        return "v";
      },
      write: async () => undefined,
    };
    const reads = createReads({ port, session: sess, now: () => 0 });
    expect(await reads.get("X")).toMatchObject({ value: "v", stale: false });
    // Cached: served at once, as stale.
    refuse = true;
    expect(await reads.get("X")).toMatchObject({ value: "v", stale: true });
    await expect(reads.get("Y")).rejects.toMatchObject({ state: "reconnect_wait" });
    refuse = false;
    expect((await reads.get("Y")).value).toBe("v");
  });

  it("a dropped entry served from the port's cache keeps the time it was really read", async () => {
    let locked = false;
    const raw: RouterPort = { read: async () => "v", write: async () => undefined };
    const port = withReadCache(raw, { locked: () => locked });
    let at = Date.now();
    const reads = createReads({ port, session, now: () => at });
    await reads.get("X");
    const readAt = port.cachedAt("X")!;
    locked = true;
    at += 60_000;
    reads.invalidate("X");
    expect(await reads.get("X")).toEqual({ value: "v", readAt, stale: true });
  });

  it("serves a cached value as stale, not fresh, while the session is unusable", async () => {
    let state = "connected";
    const sess = { status: () => ({ state, retryAt: 5 }) as never };
    const port: RouterPort = { read: async () => "v", write: async () => undefined };
    const reads = createReads({ port, session: sess, now: () => 0 });
    expect((await reads.get("X")).stale).toBe(false);
    state = "released_for_app";
    expect(await reads.get("X")).toMatchObject({ value: "v", stale: true });
  });
});

describe("stale-while-revalidate", () => {
  // A port whose reads answer 1, 2, 3... and can be held open.
  function mkReads(unsettled: (readAt: number) => boolean = () => false) {
    let calls = 0;
    let hold: Promise<void> | undefined;
    let release = () => {};
    let clock = 1_000_000;
    const port: RouterPort = {
      async read() {
        const n = ++calls;
        await hold;
        return n;
      },
      write: async () => undefined,
    };
    const reads = createReads({ port, session, now: () => clock, unsettled });
    return {
      reads,
      calls: () => calls,
      advance: (ms: number) => void (clock += ms),
      block: () => void (hold = new Promise<void>((r) => (release = r))),
      release: () => release(),
    };
  }
  const settle = () => new Promise((r) => setTimeout(r));
  const screen = (t: ReturnType<typeof mkReads>, name = "X", since?: number) =>
    forScreen(t.reads).get(name, { since });

  it("serves the expired value at once and starts one refresh, however many ask", async () => {
    const t = mkReads();
    await screen(t);
    t.advance(limits.slowPollMs);
    t.block();
    const got = await Promise.all([screen(t), screen(t), screen(t)]);
    expect(got.map((r) => [r.value, r.stale])).toEqual(Array(3).fill([1, true]));
    expect(t.calls()).toBe(2);
    // A reader that may not be served stale joins the refresh, it does not add a read.
    const strict = t.reads.get("X");
    t.release();
    expect(await strict).toMatchObject({ value: 2, stale: false });
    expect(await screen(t)).toMatchObject({ value: 2, stale: false });
    expect(t.calls()).toBe(2);
  });

  it("waits for every reader that did not ask, a screen load running or not", async () => {
    const t = mkReads();
    await screen(t, "X");
    await screen(t, "Y");
    t.advance(limits.slowPollMs);
    t.block();
    const view = await screen(t, "X");
    // A gate job or a schedule run reading while that screen's refresh is out.
    const others = Promise.all([t.reads.get("X"), t.reads.get("Y")]);
    expect(view).toMatchObject({ value: 1, stale: true });
    t.release();
    expect((await others).map((r) => [r.value, r.stale])).toEqual([
      [3, false],
      [4, false],
    ]);
  });

  it("serves nothing stale while a write is unsettled, or read before one", async () => {
    const db = makeTempDb();
    let busy = false;
    const t = mkReads(unsettledWrites(db.db, () => busy));
    // mkReads' clock starts at 1_000_000: jobs are stamped against it.
    let at = 1_000_000;
    const waits = async () => {
      at += limits.slowPollMs;
      t.advance(limits.slowPollMs);
      const got = await screen(t);
      await settle();
      return !got.stale;
    };
    const job = (over: Partial<typeof writeJobs.$inferInsert>) => {
      db.db.delete(writeJobs).run();
      db.db
        .insert(writeJobs)
        .values({
          area: "led",
          opcode: 1,
          state: "done",
          requestJson: "{}",
          createdAt: 1,
          updatedAt: 1,
          ...over,
        })
        .run();
    };
    await screen(t);
    expect(await waits()).toBe(false);
    busy = true; // the post-write lockout
    expect(await waits()).toBe(true);
    busy = false;
    job({ state: "queued" }); // just submitted
    expect(await waits()).toBe(true);
    job({ rollbackState: "pending" }); // Keep / Revert window
    expect(await waits()).toBe(true);
    job({ updatedAt: at }); // submitted and ended since the last read, by another process
    expect(await waits()).toBe(true);
    expect(await waits()).toBe(false);
    db.cleanup();
  });

  it("serves nothing stale without a way to tell that writes are settled", async () => {
    let clock = 0;
    const reads = createReads({
      port: { read: async () => 1, write: async () => {} },
      session,
      now: () => clock,
    });
    await reads.get("X");
    clock = limits.slowPollMs;
    expect((await forScreen(reads).get("X")).stale).toBe(false);
  });

  it("waits for a read that does not ask, past the max age, and for a read newer than `since`", async () => {
    const t = mkReads();
    await screen(t);
    t.advance(limits.slowPollMs);
    expect(await t.reads.get("X")).toMatchObject({ value: 2, stale: false });
    t.advance(limits.staleServeMaxMs);
    expect(await screen(t)).toMatchObject({ value: 3, stale: false });
    t.advance(1);
    expect(await screen(t, "X", 2_000_000_000)).toMatchObject({ value: 4, stale: false });
  });

  it("never serves what was read before a write, listed or not", async () => {
    const t = mkReads();
    await screen(t, "X");
    await screen(t, "Y");
    t.advance(limits.slowPollMs);
    t.reads.invalidate("X");
    expect(await screen(t, "X")).toMatchObject({ value: 3, stale: false });
    expect(await screen(t, "Y")).toMatchObject({ value: 4, stale: false });
  });

  it("reads the Deco no more often than waiting readers would, over an hour of polls", async () => {
    const count = async (stale: boolean) => {
      const t = mkReads();
      for (let i = 0; i < 120; i++) {
        for (const name of ["CLIENT_LIST_GET", "IPV4_GET"]) {
          await (stale ? screen(t, name) : t.reads.get(name));
        }
        await settle();
        t.advance(limits.fastPollMs);
      }
      return t.calls();
    };
    expect(await count(true)).toBe(await count(false));
  });
});

describe("a read that keeps failing behind a stale answer", () => {
  // One good read, then every port call fails at once; fake clock.
  async function failing() {
    let t = 0;
    let calls = 0;
    const port: RouterPort = {
      read: async () => {
        if (++calls > 1) throw new Error("link dropped");
        return "v";
      },
      write: async () => undefined,
    };
    const reads = createReads({ port, session, now: () => t, unsettled: () => false });
    await reads.get("CLIENT_LIST_GET");
    const poll = async (at: number) => {
      t = at;
      const got = await forScreen(reads).get("CLIENT_LIST_GET");
      await Promise.resolve(); // let the refresh behind it fail
      await Promise.resolve();
      return got;
    };
    return { poll, calls: () => calls };
  }

  it("says nothing is refreshing 15 s after the failure, and starts no new read", async () => {
    const f = await failing();
    expect((await f.poll(limits.fastPollMs)).refreshing).toBe(true);
    const followUp = await f.poll(limits.fastPollMs + STALE_REFETCH_MS);
    expect(followUp).toMatchObject({ value: "v", stale: true });
    // revalidateStale schedules on `refreshing` only.
    expect(followUp.refreshing).toBeUndefined();
    expect(f.calls()).toBe(2);
  });

  it("is tried once per poll, follow-ups included", async () => {
    const f = await failing();
    const polls = 10;
    for (let i = 1; i <= polls; i++) {
      const got = await f.poll(i * limits.fastPollMs);
      if (got.refreshing) await f.poll(i * limits.fastPollMs + STALE_REFETCH_MS);
    }
    expect(f.calls()).toBe(1 + polls);
    expect(limits.staleRetryAfterFailureMs).toBeGreaterThan(STALE_REFETCH_MS);
    expect(limits.staleRetryAfterFailureMs).toBeLessThan(limits.fastPollMs);
    expect(limits.staleRetryAfterFailureMs).toBeGreaterThanOrEqual(limits.readFailureBackoffMs);
  });

  it("is refreshing for a set only when every stale part is", () => {
    const a = { readAt: 1, stale: true, refreshing: true };
    expect(readMeta([a, { readAt: 2, stale: false }]).refreshing).toBe(true);
    expect(readMeta([a, { readAt: 2, stale: true }]).refreshing).toBeUndefined();
  });
});
