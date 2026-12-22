import { describe, expect, it } from "vite-plus/test";
import { withReadCache } from "../deco/cachedPort.ts";
import type { RouterPort } from "../deco/port.ts";
import { SessionUnavailableError } from "../deco/session.ts";
import { createReads } from "./reads.ts";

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
