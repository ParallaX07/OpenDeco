// Lockout for a password prompt: N wrong attempts inside a window refuse every
// attempt for a cool-down. Persisted in app_settings so a restart does not
// reset it. Holds counts and times only, never a password.

import type { Db } from "../db/client.ts";
import { limits } from "../limits.ts";
import { settingsRepo } from "../repos/settingsRepo.ts";

type Guard = { failures: number; windowStart: number; lockedUntil: number };
const EMPTY: Guard = { failures: 0, windowStart: 0, lockedUntil: 0 };

export type GuardConfig = {
  key: string;
  maxFailures: number;
  windowMs: number;
  cooldownMs: number;
};

export function createLoginGuard({ key, maxFailures, windowMs, cooldownMs }: GuardConfig) {
  const read = (db: Db): Guard => (settingsRepo.get(db, key) as Guard | undefined) ?? EMPTY;
  return {
    // Epoch ms the lock ends, or undefined when attempts are allowed.
    lockedUntil(db: Db, now: number): number | undefined {
      const g = read(db);
      return g.lockedUntil > now ? g.lockedUntil : undefined;
    },

    // Counts an attempt before the password is checked, so parallel guesses
    // cannot slip past the limit. A correct password calls `reset`.
    recordAttempt(db: Db, now: number): void {
      let g = read(db);
      if (now - g.windowStart > windowMs) g = { ...EMPTY, windowStart: now };
      g = { ...g, failures: g.failures + 1 };
      if (g.failures >= maxFailures) {
        g = { failures: 0, windowStart: 0, lockedUntil: now + cooldownMs };
      }
      settingsRepo.set(db, key, g, now);
    },

    reset(db: Db): void {
      settingsRepo.remove(db, key);
    },
  };
}

// The panel's own login.
export const loginGuard = createLoginGuard({
  key: "panel.loginGuard",
  maxFailures: limits.panelLoginMaxFailures,
  windowMs: limits.panelLoginWindowMs,
  cooldownMs: limits.panelLoginCooldownMs,
});

// The Deco login-lock unlock prompt.
export const unlockGuard = createLoginGuard({
  key: "deco.unlockGuard",
  maxFailures: limits.unlockMaxFailures,
  windowMs: limits.unlockWindowMs,
  cooldownMs: limits.unlockCooldownMs,
});
