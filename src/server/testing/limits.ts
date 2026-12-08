// Test-only: shrinks the waits the real-socket tests would otherwise sit out.
// Only *.test.ts files may import this (confinement.test.ts checks it), so it
// never reaches the production bundle. `limits` is frozen outside Vitest.
import { limits } from "../limits.ts";

// Returns the restore function.
export function overrideLimits(change: Partial<Record<keyof typeof limits, number>>): () => void {
  const target = limits as unknown as Record<string, number>;
  const saved = Object.fromEntries(Object.keys(change).map((k) => [k, target[k]!]));
  Object.assign(target, change);
  return () => void Object.assign(target, saved);
}
