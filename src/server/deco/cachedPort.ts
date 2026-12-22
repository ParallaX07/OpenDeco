// Cached-read fallback for the app's reads. While the write gate's lockout is
// running (the control port is shut after a write) a read is answered from the
// last successful read of that name instead of knocking on the locked port.
// The gate itself reads through the raw port, never this wrapper: nothing in
// this cache can satisfy a verify. remember() only feeds this cache, which the
// app's reads use; the gate's read-back is copied in by wiring.ts so the app
// sees the new value during the lockout, and the gate never reads it back.

import type { RouterPort } from "./port.ts";
import { getEntry } from "./registry.ts";

export class RouterBusyError extends Error {
  override name = "RouterBusyError";
  constructor(name: string) {
    super(`the Deco is busy after a write and "${name}" has no cached read yet`);
  }
}

export type CachedPort = RouterPort & {
  // True when the last read of `name` was served from cache.
  isStale(name: string): boolean;
  // When the cached value of `name` was read from the Deco (epoch ms).
  cachedAt(name: string): number | undefined;
  // Stores a value read elsewhere (the gate's read-back) as the last read of `name`.
  remember(name: string, value: unknown): void;
};

export function withReadCache(port: RouterPort, lockout: { locked(): boolean }): CachedPort {
  const cache = new Map<string, unknown>();
  const readAt = new Map<string, number>();
  const keep = (name: string, value: unknown) => {
    cache.set(name, value);
    readAt.set(name, Date.now());
    stale.delete(name);
  };
  const stale = new Set<string>();
  return {
    async read(name, opts) {
      // An action is never answered from the cache and never sent at a shut port.
      if (getEntry(name)?.userAction) {
        if (lockout.locked()) throw new RouterBusyError(name);
        return port.read(name, opts);
      }
      if (lockout.locked()) {
        if (!cache.has(name)) throw new RouterBusyError(name);
        stale.add(name);
        return cache.get(name);
      }
      const value = await port.read(name, opts);
      keep(name, value);
      return value;
    },
    write: (name, body, opts) => port.write(name, body, opts),
    isStale: (name) => stale.has(name),
    cachedAt: (name) => readAt.get(name),
    remember: keep,
  };
}
