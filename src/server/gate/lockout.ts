// The post-write busy tracker. After a write the control port can close for a
// while (60-95 s on the X55, M4 timings land with the LED canary). Until it
// answers again the gate probes it no faster than `lockedPortProbeGapMs`, and
// the app's reads are served from cache (src/server/deco/cachedPort.ts).
//
// The idea (probe on a gap, cache meanwhile, expire after a ceiling) is from
// ukbodypilot/deco-local `busy.py`; no code was copied. See docs/reuse.md.

import { limits } from "../limits.ts";

export class LockoutTimeoutError extends Error {
  override name = "LockoutTimeoutError";
  constructor() {
    super("the Deco did not answer again within the post-write lockout window");
  }
}

export type Lockout = {
  // Starts (or extends) the lock for `ms` (default: limits.postWriteLockoutMs).
  // Call it when the write is sent: the never-closed cutoff counts from here.
  start(ms?: number): void;
  clear(): void;
  locked(): boolean;
  // UTC epoch ms the lock ends; 0 when not locked.
  until(): number;
  // Holds the lock after a write that was already verified: probes `reachable`
  // (connect-only, one gap apart) until the port has closed and opened again,
  // or `lockNeverClosedCutoffMs` after start() if it never closed, or the
  // window ends. Then clears the lock. Never throws.
  // `holdFullWhenNeverClosed` (the canary): a port that never closed holds the
  // lock for the whole window instead of ending at the cutoff, so nothing races
  // a late close.
  settle(
    reachable: () => Promise<boolean>,
    opts?: { holdFullWhenNeverClosed?: boolean },
  ): Promise<void>;
  // Probes `probe` every `lockedPortProbeGapMs` (the first after one gap)
  // until it succeeds, and returns its value. It leaves the lock to settle(). A probe
  // that fails while the lock is running is expected; `fatal` errors (the
  // session can never come back by waiting) and the end of the window stop it.
  waitReady<T>(
    probe: () => Promise<T>,
    opts?: { fatal?: (err: unknown) => boolean; onWait?: (msLeft: number) => void },
  ): Promise<T>;
};

export type LockoutClock = {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export function createLockout(clock: LockoutClock = {}): Lockout {
  const now = clock.now ?? Date.now;
  const sleep = clock.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  let lockedUntil = 0;
  let startedAt = 0;

  return {
    start(ms = limits.postWriteLockoutMs) {
      if (now() >= lockedUntil) startedAt = now();
      lockedUntil = Math.max(lockedUntil, now() + ms);
    },
    clear() {
      lockedUntil = 0;
    },
    locked: () => now() < lockedUntil,
    until: () => (now() < lockedUntil ? lockedUntil : 0),

    async settle(reachable, opts = {}) {
      let sawClosed = false;
      while (now() < lockedUntil) {
        await sleep(limits.lockedPortProbeGapMs);
        const up = await reachable().catch(() => false);
        if (!up) sawClosed = true;
        else if (
          sawClosed ||
          (!opts.holdFullWhenNeverClosed && now() - startedAt >= limits.lockNeverClosedCutoffMs)
        ) {
          break;
        }
      }
      lockedUntil = 0;
    },

    async waitReady(probe, opts = {}) {
      for (;;) {
        opts.onWait?.(Math.max(0, lockedUntil - now()));
        await sleep(limits.lockedPortProbeGapMs);
        try {
          return await probe();
        } catch (err) {
          if (opts.fatal?.(err)) throw err;
          if (now() >= lockedUntil) throw new LockoutTimeoutError();
        }
      }
    },
  };
}
