// The router read cadence, shared by the server (limits.ts) and the client
// (polling.ts) so they cannot drift apart.

// ceiling: the fast loop never runs faster than 30 s. Revisit only if a live
// measurement shows the M4 copes with more, and docs/safety.md is amended.
export const FAST_POLL_MS = 30_000;
// ceiling: slow loop (config-type reads) at 5 min, same reasoning.
export const SLOW_POLL_MS = 5 * 60_000;
