// Every timeout, gap, lockout window, cache TTL, poll interval, retention and
// retry lives here (the project rules -> Rules). All values are milliseconds unless the
// name says otherwise. Feature code imports from here and never hard-codes a
// number. See docs/safety.md for why the router-facing values are what they are.

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

export const limits = {
  // --- Polling (polite client; the Deco allows one admin session at a time) ---
  // ceiling: the fast loop never runs faster than 30 s. Revisit only if a live
  // measurement shows the M4 copes with more, and docs/safety.md is amended.
  fastPollMs: 30 * SECOND,
  // ceiling: slow loop (config-type reads) at 5 min, same reasoning.
  slowPollMs: 5 * MINUTE,
  // Minimum gap between any two requests on the control channel.
  // ceiling: 400 ms, the spacing the upstream clients use.
  minRequestGapMs: 400,

  // --- Control-port lockout after a write ---
  // ceiling: never probe a locked control port faster than every 5 s; probing
  // faster keeps it shut longer (X55 observation, re-measure on the M4).
  lockedPortProbeGapMs: 5 * SECOND,
  // Longest we assume the port stays locked after a write before we give up
  // waiting and surface a failure. X55 reopened after 60-95 s; 150 s leaves
  // headroom. Tighten with M4 canary timings in docs/capabilities.md.
  postWriteLockoutMs: 150 * SECOND,

  // --- Session ---
  // Release the single admin session after this long idle so the phone app works.
  sessionIdleReleaseMs: 2 * MINUTE,
  // "Release for the app" pauses the panel's polling and logins for this long.
  releaseForAppPauseMs: 10 * MINUTE,

  // --- Login lock ---
  // ceiling: one failed Deco login sets the lock; there is deliberately NO
  // auto-expiry. It is persisted in SQLite and cleared only when the user
  // re-enters the password in the UI. The router rate-limits failed logins and
  // retrying risks an account lockout, so a timer here would be unsafe.
  loginAttemptsBeforeLock: 1,

  // --- Retention (swept by the repos' retention job) ---
  // Snapshots are the write gate's undo data plus change history, and are big.
  // 30 days keeps a month of restore points without unbounded growth.
  snapshotRetentionMs: 30 * DAY,
  // Events (client join/leave, node up/down) are small; 90 days covers a
  // quarter of history for the activity views.
  eventRetentionMs: 90 * DAY,
  // How often the retention sweep runs (also once at start).
  retentionSweepMs: 6 * 60 * MINUTE,
} as const;

export type Limits = typeof limits;
