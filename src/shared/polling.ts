import { FAST_POLL_MS } from "./cadence.ts";

// Client poll cadences. Not router traffic: GET /api/status and /api/jobs/:id
// read the panel's own state and SQLite, never the Deco, so they may be faster
// than the router loops in server/limits.ts (30 s fast, 5 min slow).

// ceiling: 5 s keeps the session banner current without hammering the panel.
export const STATUS_POLL_MS = 5_000;
// ceiling: 1 s while a write job is in flight, for the live countdown and state.
export const JOB_POLL_MS = 1_000;
// How long a finished (done) job stays in the status area before it clears.
// Restored and failed jobs stay until dismissed.
export const DONE_LINGER_MS = 6_000;

// Overview and client list refetch. These DO reach the Deco, but only through
// the server's read layer, which fetches each read at most once per
// limits.fastPollMs (30 s), the same constant: faster polling just re-reads
// the cached value.
export const NETWORK_POLL_MS = FAST_POLL_MS;

// QoS "Use speed test": a result this old or newer is used instead of running another one.
// ceiling: 15 minutes; a line's speed varies over the day.
export const SPEED_TEST_RECENT_MS = 15 * 60_000;
