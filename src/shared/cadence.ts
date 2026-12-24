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
// IPv6 bring-up times are measured on more lines. An IPv6 change that sends its own PPPoE login gets the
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

// Waits the outage sentence counts besides the Keep window (limits.ts has the reasons and uses
// these values): the second read-back look after a WAN write, and the PPPoE re-dial before the
// account check.
export const WAN_READBACK_SETTLE_MS = 15_000;
export const WAN_PPPOE_SETTLE_MS = 20_000;

export type RevertPath = {
  confirmMs: number;
  // A WAN change (IPv4, MAC clone, WAN port, VLAN): it can get a second read-back look.
  wan?: boolean;
  // An IPv4 change on a PPPoE line: the account check runs before the Keep window starts.
  pppoe?: boolean;
  // How long after the send the change may still be waited for (LAN IP, DHCP).
  lateApplyMs?: number;
};

// The longest from sending a change to sending its old settings back. Each wait for the Deco
// counts as its whole budget (POST_WRITE_HOLD_MAX_MS): the read-back (or the late apply), the
// PPPoE check, and the undo's own wait. A Deco that cannot be reached within its wait gets no
// revert at all. ceiling: a connection started as a budget ends can add up to a minute each
// time; the sentence says "about".
export function longestRevertMs(p: RevertPath): number {
  return (
    Math.max(POST_WRITE_HOLD_MAX_MS, p.lateApplyMs ?? 0) +
    (p.wan ? WAN_READBACK_SETTLE_MS : 0) +
    (p.pppoe ? WAN_PPPOE_SETTLE_MS + POST_WRITE_HOLD_MAX_MS : 0) +
    p.confirmMs +
    POST_WRITE_HOLD_MAX_MS
  );
}

// Minutes, rounded up to the next half.
export const halfMinutes = (ms: number) => Math.ceil(ms / 30_000) / 2;

// The outage sentences every watched-change confirmation ends with.
export function outageNote(p: RevertPath): string {
  const soon = halfMinutes(
    LOCK_NEVER_CLOSED_CUTOFF_MS + p.confirmMs + (p.pppoe ? WAN_PPPOE_SETTLE_MS : 0),
  );
  const usual = p.pppoe
    ? `${soon} to ${halfMinutes(POST_WRITE_HOLD_MAX_MS + p.confirmMs)} minutes after the change`
    : p.lateApplyMs
      ? `${soon} minutes after the change (${halfMinutes(p.lateApplyMs + p.confirmMs)} if the Deco applies it late)`
      : `${soon} minutes after the change`;
  const redial = p.lateApplyMs ? "" : " Your provider may then take a moment to reconnect.";
  return `If the internet stops, the panel sends the old settings back, usually about ${usual} and at most about ${halfMinutes(longestRevertMs(p))} minutes.${redial} If the Deco cannot be reached in that time, nothing is put back and you must fix it in the Deco app.`;
}

// The confirm-dialog text for a watched change with these windows.
export function autoRevertNote(t: RollbackTiming): string {
  return `The windows start once the Deco has finished applying the change. The change reverts automatically if the connection check keeps failing for ${t.settleMs / 1000} seconds, or if nobody presses Keep Changes within ${t.confirmMs / 1000} seconds. ${outageNote({ confirmMs: t.confirmMs })}`;
}

const timing = (settleMs: number, confirmMs: number): RollbackTiming => ({
  cutoffMs: LOCK_NEVER_CLOSED_CUTOFF_MS,
  holdMaxMs: POST_WRITE_HOLD_MAX_MS,
  settleMs,
  confirmMs,
});
export const ROLLBACK_TIMING = timing(ROLLBACK_SETTLE_MS, ROLLBACK_CONFIRM_MS);
export const IPV6_ROLLBACK_TIMING = timing(IPV6_ROLLBACK_SETTLE_MS, IPV6_ROLLBACK_CONFIRM_MS);

// The text every watched WAN confirm dialog ends with; `pppoe`: an IPv4 change on a PPPoE line.
export const wanAutoRevertNote = (pppoe = false): string =>
  `The change reverts automatically if the connection check fails, or if nobody presses Keep Changes within ${ROLLBACK_CONFIRM_MS / 1000} seconds. ${outageNote({ confirmMs: ROLLBACK_CONFIRM_MS, wan: true, pppoe })}`;
export const AUTO_REVERT_NOTE = wanAutoRevertNote();

// The confirm note of the LAN IP and DHCP server screens: their writes apply late (see
// LAN_LATE_APPLY_WAIT_MS), so the connection check and the Keep window start after that.
export const LAN_AUTO_REVERT_NOTE = `The Deco can take up to ${LAN_LATE_APPLY_WAIT_MS / 60_000} minutes to apply this change; the panel waits for it. The change reverts automatically if the connection check fails, or if nobody presses Keep Changes within ${LAN_ROLLBACK_CONFIRM_MS / 1000} seconds. If it never shows up, the old settings are sent back and writes stop. ${outageNote({ confirmMs: LAN_ROLLBACK_CONFIRM_MS, lateApplyMs: LAN_LATE_APPLY_WAIT_MS })}`;

// The same for IPv6 changes, with their windows; `ownAccount`: the change sends its own
// PPPoE login, which gets the generic windows.
export const ipv6AutoRevertNote = (ownAccount = false): string =>
  autoRevertNote(ownAccount ? ROLLBACK_TIMING : IPV6_ROLLBACK_TIMING);
export const IPV6_AUTO_REVERT_NOTE = ipv6AutoRevertNote();

// ceiling: the server answers an expired read with the old value and refreshes behind it, so
// the client asks once more this long after. 15 s covers the five fast reads on the real M4
// (13.3 s with the 400 ms gap, live snapshot 2026-12-23; the fake took 2 s). Lower it only if
// a re-measured live fast cycle is shorter.
export const STALE_REFETCH_MS = 15_000;
// How long the stale label waits for that follow-up's reply.
export const STALE_LABEL_GRACE_MS = STALE_REFETCH_MS + 1000;
