// The router read cadence, shared by the server (limits.ts) and the client
// (polling.ts) so they cannot drift apart.

// ceiling: the fast loop never runs faster than 30 s. Revisit only if a live
// measurement shows the M4 copes with more, and docs/safety.md is amended.
export const FAST_POLL_MS = 30_000;
// ceiling: slow loop (config-type reads) at 5 min, same reasoning.
export const SLOW_POLL_MS = 5 * 60_000;

// After a watched write, how long the user has to press Keep Changes before the
// panel reverts on its own. Shared so the confirm texts quote the real window.
// ceiling: 90 s, long enough to see the new connection work and tap, short
// enough that a dead link is back soon. Raise it if slow ISPs need longer to re-dial.
export const ROLLBACK_CONFIRM_MS = 90_000;

// IPv6 changes get longer windows: the ISP may need a minute or
// more to bring up a new IPv6 session, and the panel must not revert before it does.
// Both windows start only once the post-write hold has ended (the Deco's control port
// reopened, or LOCK_NEVER_CLOSED_CUTOFF_MS after the write if it never closed; at most
// POST_WRITE_HOLD_MAX_MS), so measured from the write a bad setting can keep the internet
// down for several minutes before the automatic undo (revertTiming has the arithmetic).
// ceiling: 3 min to press Keep and 2 min of failed checks before a revert. Lower them once
// IPv6 settles on this line. An IPv6 change that sends its own PPPoE login gets the
// generic windows instead (a wrong login should not be retried at the ISP for minutes).
export const IPV6_ROLLBACK_CONFIRM_MS = 180_000;
export const IPV6_ROLLBACK_SETTLE_MS = 120_000;
// The generic failed-check grace (limits.rollbackCheckSettleMs).
export const ROLLBACK_SETTLE_MS = 30_000;

// The LAN IP and DHCP server writes: the Deco applies them late (UPnP job 63: more than 6 s,
// under 3 min), so the gate and live:dhcp wait this long after the send before judging them.
// Their Keep window is that wait plus the usual window, so Keep is always asked after the check
// with at least ROLLBACK_CONFIRM_MS left even when the lock ends early (it starts after the
// lock: ~25 s after the send when the control port never closes, the case on the M4).
// ceiling: 180 s, the upper bound seen; revisit once the DHCP and LAN IP delays are timed live.
export const LAN_LATE_APPLY_WAIT_MS = 180_000;
export const LAN_ROLLBACK_CONFIRM_MS = LAN_LATE_APPLY_WAIT_MS + ROLLBACK_CONFIRM_MS;

// The post-write hold (limits.ts has the reasons): when the control port never closes,
// the hold ends this long after the write; when it closes, at most this long after it.
export const LOCK_NEVER_CLOSED_CUTOFF_MS = 25_000;
export const POST_WRITE_HOLD_MAX_MS = 150_000;

// Bulk client actions: how many clients one batch may hold, and how long one write is
// expected to take (the post-write lockout), for the estimate shown to the user.
// ceiling: 10 clients keeps a batch near a quarter of an hour at worst. Raise it once
// batches have run on the M4.
export const BULK_CLIENT_MAX = 10;
export const BULK_WRITE_MIN_MS = LOCK_NEVER_CLOSED_CUTOFF_MS;
// ceiling: the upper end of the lockout seen on an X55; the M4 has been at the lower end.
export const BULK_WRITE_MAX_MS = 95_000;

export type RollbackTiming = {
  cutoffMs: number;
  holdMaxMs: number;
  settleMs: number;
  confirmMs: number;
};

// When an automatic revert goes out, in seconds after the write. soonest: the line is
// down from the start and the hold ends at the cutoff (hold + settle); usual: nobody
// presses Keep (hold + confirm); worst: the port closed and reopened at the hold's end
// (max hold + confirm). One source for the live scripts and the panel's confirm text.
export function revertTiming(t: RollbackTiming): { soonest: number; usual: number; worst: number } {
  const s = (ms: number) => Math.round(ms / 1000);
  return {
    soonest: s(t.cutoffMs + t.settleMs),
    usual: s(t.cutoffMs + t.confirmMs),
    worst: s(t.holdMaxMs + t.confirmMs),
  };
}

const minutes = (seconds: number) => {
  const m = seconds / 60;
  return Number.isInteger(m) ? `${m} min` : `${m.toFixed(1)} min`;
};

// The confirm-dialog sentence for a watched change with these windows.
export function autoRevertNote(t: RollbackTiming): string {
  const { soonest, usual, worst } = revertTiming(t);
  return `The windows start once the Deco has finished applying the change. If the connection check keeps failing for ${t.settleMs / 1000} seconds, or nobody presses Keep Changes within ${t.confirmMs / 1000} seconds, the change reverts automatically: usually ${soonest}-${usual} seconds after the write, and up to about ${worst} seconds (${minutes(worst)}) if the Deco's control port stays shut after the write.`;
}

const timing = (settleMs: number, confirmMs: number): RollbackTiming => ({
  cutoffMs: LOCK_NEVER_CLOSED_CUTOFF_MS,
  holdMaxMs: POST_WRITE_HOLD_MAX_MS,
  settleMs,
  confirmMs,
});
export const ROLLBACK_TIMING = timing(ROLLBACK_SETTLE_MS, ROLLBACK_CONFIRM_MS);
export const IPV6_ROLLBACK_TIMING = timing(IPV6_ROLLBACK_SETTLE_MS, IPV6_ROLLBACK_CONFIRM_MS);

// The sentence every watched-write confirm dialog ends with.
export const AUTO_REVERT_NOTE = `The change reverts automatically if the connection check fails, or if nobody presses Keep Changes within ${ROLLBACK_CONFIRM_MS / 1000} seconds.`;

// The confirm note of the LAN IP and DHCP server screens: their writes apply late (see
// LAN_LATE_APPLY_WAIT_MS), so the connection check and the Keep window start after that.
export const LAN_AUTO_REVERT_NOTE = `The Deco can take up to ${LAN_LATE_APPLY_WAIT_MS / 60_000} minutes to apply this change; the panel waits for it. The change reverts automatically if the connection check fails, or if nobody presses Keep Changes within ${LAN_ROLLBACK_CONFIRM_MS / 1000} seconds. If it never shows up, the old settings are sent back and writes stop.`;

// The same for IPv6 changes, with their windows; `ownAccount`: the change sends its own
// PPPoE login, which gets the generic windows.
export const ipv6AutoRevertNote = (ownAccount = false): string =>
  autoRevertNote(ownAccount ? ROLLBACK_TIMING : IPV6_ROLLBACK_TIMING);
export const IPV6_AUTO_REVERT_NOTE = ipv6AutoRevertNote();
