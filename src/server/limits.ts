// Every timeout, gap, lockout window, cache TTL, poll interval, retention and
// retry lives here. All values are milliseconds unless the
// name says otherwise. Feature code imports from here and never hard-codes a
// number. See docs/safety.md for why the router-facing values are what they are.

import {
  BULK_CLIENT_MAX,
  FAST_POLL_MS,
  IPV6_ROLLBACK_CONFIRM_MS,
  IPV6_ROLLBACK_SETTLE_MS,
  LOCK_NEVER_CLOSED_CUTOFF_MS,
  POST_WRITE_HOLD_MAX_MS,
  LAN_LATE_APPLY_WAIT_MS,
  WAN_PPPOE_SETTLE_MS,
  WAN_READBACK_SETTLE_MS,
  LAN_ROLLBACK_CONFIRM_MS,
  ROLLBACK_CONFIRM_MS,
  ROLLBACK_SETTLE_MS,
  SLOW_POLL_MS,
} from "../shared/cadence.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;

const values = {
  // --- Polling (polite client; the Deco allows one admin session at a time) ---
  // Defined in src/shared/cadence.ts (the client reuses it); ceilings are there.
  fastPollMs: FAST_POLL_MS,
  slowPollMs: SLOW_POLL_MS,
  // After a failed router read, the same read is not retried for this long;
  // requests meanwhile get the last cached value (stale) or a 503.
  // ceiling: 10 s, shorter than the fast loop so a blip heals within one poll.
  readFailureBackoffMs: 10 * SECOND,
  // The same, when there is an expired answer to serve meanwhile. Longer than the client's
  // follow-up (STALE_REFETCH_MS), shorter than a poll, so a failing read is tried once a poll.
  staleRetryAfterFailureMs: 20 * SECOND,
  // A screen request may be answered with an expired read (marked stale) while it is read
  // again, up to this long after it was read; older ones wait for the Deco.
  // ceiling: 10 min, two slow windows: long enough to cover a short pause, short enough that
  // what is shown (with its time) is still roughly the network. Never applies to writes,
  // and not while one is unsettled.
  staleServeMaxMs: 10 * MINUTE,
  // The visible screen's reads are sent before older queued ones (the Deco answers one at a
  // time, 0.4-4 s each). A screen read that has waited this long goes next anyway.
  // ceiling: 15 s, about one screenful of reads on the M4 (Overview's 5 fast reads took 13 s);
  // raise it if a new screen still waits behind the one before it.
  screenReadMaxWaitMs: 15 * SECOND,
  // A feature read slower than this (queue wait + login + reply) is logged with
  // its time, to find what makes a screen slow. Logging only, no behaviour.
  slowReadLogMs: 1 * SECOND,
  // Minimum gap between any two requests on the control channel.
  // ceiling: 400 ms, the spacing the upstream clients use.
  minRequestGapMs: 400,

  // --- Control-port lockout after a write ---
  // ceiling: never probe a locked control port faster than every 5 s; probing
  // faster keeps it shut longer (X55 observation, re-measure on the M4).
  lockedPortProbeGapMs: 5 * SECOND,
  // Longest we assume the port stays locked after a write before we give up
  // waiting and surface a failure. X55 reopened after 60-95 s; 150 s leaves
  // headroom. M4 LED canary 2026-12-08: the port never closed within 155 s
  // after a write. Keep 150 s as the cap until a write on the M4 actually
  // closes it.
  postWriteLockoutMs: POST_WRITE_HOLD_MAX_MS, // 150 s, in src/shared/cadence.ts

  // A Wi-Fi write restarts the radios: the first read-back right after it can
  // still show the old value. If it does, the gate waits this long and reads
  // once more before it calls the write "not applied". ceiling: one extra
  // read-back, 10 s (deco-local saw 10-30 s radio restarts; the M4's rename
  // read-back took 5-7 s). Revisit once the M4's Wi-Fi writes have been timed live.
  wifiReadbackSettleMs: 10 * SECOND,
  // The Wi-Fi Schedule is not turned on when its off window starts within this many minutes of
  // the Deco's own clock: the change can be read back and undone before any radio goes off.
  wifiScheduleMarginMin: 60,
  // A WAN write re-applies the connection (a PPPoE re-dial): same one extra
  // read-back as Wi-Fi. ceiling: 15 s, a typical re-dial; revisit once an IPv4
  // write has been timed live.
  wanReadbackSettleMs: WAN_READBACK_SETTLE_MS, // 15 s, in src/shared/cadence.ts
  // The NAT, DDNS, Static Routing and LAN/DHCP writes: on the M4 a UPnP off (job 63,
  // 2026-12-21) still read back on about 6 s after the write and off 3 min later, so the Deco
  // applies them after it answers. A first read-back that still shows the old value is read
  // again up to lanReadbackTries times this far apart before the write counts as "not
  // applied". ceiling: 6 x 10 s; revisit once the M4's apply delay for these writes is timed.
  lanReadbackSettleMs: 10 * SECOND,
  lanReadbackTries: 6,
  // The LAN IP and DHCP server writes (area lan: disruptive, watched) are only called "not
  // applied" this long after the first request was sent, and the first change is watched for
  // this long after any undo (never a second undo: if it lands, writes stop and say so). The
  // delay seen on the M4 was more than 6 s and under 3 min (UPnP, job 63). ceiling: 180 s, the
  // upper bound seen; revisit once the DHCP and LAN IP delays are timed live. The watch reads
  // no faster than lanLateWatchGapMs (the polite-client floor for a Deco that may be busy).
  lanLateApplyWaitMs: LAN_LATE_APPLY_WAIT_MS,
  // The same watch after a WAN or IPv6 undo that found nothing to send. ceiling: no late
  // landing has been seen on these; revisit with one measured live.
  wanLateApplyWaitMs: LAN_LATE_APPLY_WAIT_MS,
  // Their Keep window: the wait plus the usual one (cadence.ts has the arithmetic).
  lanRollbackConfirmMs: LAN_ROLLBACK_CONFIRM_MS,
  lanLateWatchGapMs: 10 * SECOND,
  // After a PPPoE write the gate waits this long, then checks the account is
  // intact and dial_status is connected, retrying the status up to
  // wanPppoeCheckTries times this far apart. ceiling: 20 s + 6 x 10 s, then the
  // job fails and writes stop. The account check never retries.
  wanPppoeSettleMs: WAN_PPPOE_SETTLE_MS, // 20 s, in src/shared/cadence.ts
  wanPppoeCheckGapMs: 10 * SECOND,
  wanPppoeCheckTries: 6,
  // The whole check (after wanPppoeSettleMs) ends by this long, a shut port included, so a
  // line that must be reverted always is. One post-write window.
  wanPppoeCheckMaxMs: POST_WRITE_HOLD_MAX_MS,

  // One bare TCP connect to the control port (no SSH) while it may be shut.
  probeConnectTimeoutMs: 3 * SECOND,
  // After a write the lock is held until the port has closed and reopened. If it
  // never closes (the X55 closed 5-14 s after a write), the lock ends this long
  // after the write. ceiling: 25 s. M4 LED canary: never closed within 155 s
  // (over Wi-Fi), so 25 s only bounds cached reads. Revisit if a disruptive
  // write measured over Ethernet closes the port.
  lockNeverClosedCutoffMs: LOCK_NEVER_CLOSED_CUTOFF_MS, // 25 s, in src/shared/cadence.ts

  // --- Write gate ---
  // Clients one bulk action may hold (ceiling: src/shared/cadence.ts).
  bulkClientMax: BULK_CLIENT_MAX,
  // Rows `GET /api/audit` returns at most (newest first).
  // ceiling: one screen of history; page by `before` id if more is needed.
  auditListMax: 100,
  // Smallest /api reply that is gzipped (bytes). ceiling: 4 KB, a few packets on a LAN. Each
  // compression allocates a zlib stream: compressing every reply took idle RSS after a load
  // test from 140 to 160 MB (budget 150). Revisit if larger lists become common enough to move it again.
  apiCompressMinBytes: 4 * 1024,
  // Longest error text kept on a job row. ceiling: 500 chars bounds the row and
  // the API view; raise it if real router errors are cut off.
  jobErrorMaxChars: 500,

  // --- Automatic rollback (Keep Changes / Revert) ---
  // After a watched write (registry `rollback`) is done, the user has this long
  // to press Keep Changes; no answer sends the snapshot back. Defined in
  // src/shared/cadence.ts (the confirm texts quote it); the ceiling is there.
  rollbackConfirmMs: ROLLBACK_CONFIRM_MS,
  // A failed connectivity check is retried this far apart for up to the settle
  // window (a re-dial takes a while) before it reverts at once. ceiling: 30 s
  // of grace, then revert.
  rollbackCheckRetryMs: 5 * SECOND,
  // Keep Changes needs a passing check that started less than this long ago (its Deco
  // read is as old as its start). ceiling: 25 s = one retry
  // gap plus a slow check (Deco reads take ~5 s, a full check up to ~15 s) with margin,
  // so a slow Deco doesn't refuse Keep, yet a pass from before a drop is never kept.
  // Must stay below the generic settle window.
  rollbackKeepFreshMs: 25 * SECOND,
  rollbackCheckSettleMs: ROLLBACK_SETTLE_MS,
  // The same two windows for IPV6_SET jobs (and their reverts); defined and
  // bounded in src/shared/cadence.ts, which the IPv6 confirm text quotes.
  ipv6RollbackConfirmMs: IPV6_ROLLBACK_CONFIRM_MS,
  ipv6RollbackCheckSettleMs: IPV6_ROLLBACK_SETTLE_MS,
  // After a restart, a pending rollback past its deadline is still reverted if
  // it expired no longer ago than this; older ones are dropped (the user has
  // long since moved on and the snapshot may be stale). ceiling: 10 min.
  rollbackBootGraceMs: 10 * MINUTE,
  // live:ipv4 looks at the job's rollback state this often while it waits for the
  // Keep/Revert answer (the gate's own timer decides). ceiling: local SQLite read.
  liveKeepPollMs: 500,
  // live:more: wait before reading a new priority again (is remain_time seconds?), and how old
  // a priority-on record may be for priority-off to still take it as its own.
  livePriorityRecheckMs: 90_000,
  livePriorityUndoMaxAgeMs: 60 * 60_000,

  // --- Connectivity check probes (from the panel host) ---
  // ceiling: one ICMP echo / one DNS lookup, 3 s each; the check retries.
  connectivityPingTimeoutMs: 3 * SECOND,
  connectivityDnsTimeoutMs: 3 * SECOND,

  // --- Network Diagnostics probes (from the panel host; docs/protocol/diagnostics.md 2) ---
  // Echoes per target. ceiling: 5 at 200 ms apart (the smallest gap a non-root ping
  // allows) is ~1 s per target and enough to see loss; more would only slow a run.
  diagPingCount: 5,
  diagPingIntervalMs: 200,
  // How long ping waits for each reply (-W).
  diagPingWaitMs: 2 * SECOND,
  // Headroom over the computed ping time before the process is killed.
  diagExecMarginMs: 2 * SECOND,
  // Path MTU test: a don't-fragment echo of (MTU - header) bytes. The M4's PPPoE WAN MTU is
  // 1480, so 1452 payload + 8 ICMP + 20 IP; IPv6 adds 40 + 8.
  diagDefaultWanMtu: 1480,
  diagIpv4HeaderBytes: 28,
  diagIpv6HeaderBytes: 48,
  // tracepath: hops asked for and the time the whole trace may take.
  // ceiling: 8 hops reach the ISP's edge from a home line; more only waits on silent hops.
  diagTracepathMaxHops: 8,
  diagTracepathTimeoutMs: 25 * SECOND,
  diagDnsTimeoutMs: 3 * SECOND,
  // Windows ping.exe has no interval option: it sends one echo a second, and a lost echo
  // costs the whole wait. So a run of N echoes takes up to N * max(this, diagPingWaitMs).
  // Diagnostics runs its probes in parallel with no outer deadline, so 5 echoes (~10 s
  // worst case) add nothing the 25 s trace does not already take.
  diagWinPingIntervalMs: SECOND,
  // tracert.exe asks 3 probes a hop, one after another. ceiling: 8 hops * 3 * 1 s = 24 s
  // fits diagTracepathTimeoutMs (25 s); a longer wait would need a longer trace timeout.
  diagWinTracertWaitMs: SECOND,
  diagWinTracertProbesPerHop: 3,
  // arp.exe -a <ip> (Windows neighbour lookup). Measured 50-130 ms a call, on the request
  // path of the clients guard, so answers (and misses) are cached briefly per address.
  neighbourArpTimeoutMs: 2 * SECOND,
  neighbourArpCacheTtlMs: 5 * SECOND,
  // Run limits: runs are serialized (a second caller joins the one in flight) and a new
  // run waits this long after the last one finished. A run asks the Deco again, past the read
  // cache, so this is never shorter than the fast poll.
  diagMinRunGapMs: FAST_POLL_MS,
  // Judging thresholds. Loss and latency are evidence-only warnings; a target that
  // answers nothing fails. The signal levels are the Deco app's own (3 Strong, 2 Medium,
  // else Weak; diagnostics.md 1.6).
  diagLossWarnPct: 20,
  diagRttWarnMs: 150,
  diagSignalStrongLevel: 3,
  diagSignalMediumLevel: 2,
  // A WAN link below this on a gigabit port is "low WAN speed" (Mb/s).
  diagWanFullSpeedMbps: 1000,

  // --- Connection History (the probe loop behind the timeline) ---
  // One light round every minute: 3 echoes to each target, one DNS lookup. ceiling: a
  // minute resolves an outage to about a minute and costs under a KB a day per target
  // of traffic; revisit only if short drops need to show.
  diagHistoryIntervalMs: MINUTE,
  diagHistoryPingCount: 3,
  // A Deco internet status older than this (the cached INTERNET_GET, never a new read) is
  // left out of the sample. One round: an older one was not read since the last sample.
  diagHistoryDecoMaxAgeMs: MINUTE,
  // Samples further apart than this mean the panel was not running: shown as "no data",
  // never as an outage.
  diagHistoryGapMs: 3 * MINUTE,
  // A month of minute samples is ~43k small rows.
  diagHistoryRetentionMs: 30 * DAY,
  // The in-memory copy of the samples is read from SQLite, and grown, this many rows at a
  // time: one query for a month of rows leaves about 80 MB of heap behind.
  // ceiling: about 43k rows (30 days of minutes) of 94 bytes, about 4 MB. A much longer
  // retention or a much shorter probe interval would need SQL-side buckets instead.
  diagHistoryMirrorChunkRows: 2000,
  // The API returns at most this many points for a range (it averages samples into buckets).
  diagHistoryMaxPoints: 500,
  // Range when the request gives none. The longest one served is diagHistoryRetentionMs.
  diagHistoryDefaultRangeMs: DAY,
  // live:diagnostics stops its watch phase after this long (--max-minutes overrides).
  // ceiling: a cable-pull test takes a few minutes; 20 min bounds a forgotten run.
  liveDiagWatchMaxMs: 20 * MINUTE,
  // Longest watch --max-minutes may ask for.
  // ceiling: 4 h; a session held that long keeps the Deco's one admin slot from the app.
  // Revisit only for an overnight outage hunt.
  liveDiagWatchCapMs: 4 * 60 * MINUTE,
  // How often the script looks for the operator's `ready` before logging in (no router traffic).
  liveDiagReadyPollMs: SECOND,

  // --- Speed Test (Cloudflare, from the panel host; diagnostics.md 4) ---
  // User-triggered only. Caps per run: bytes moved (both directions, enforced while streaming)
  // and time. ceiling: 2 GB covers two 5 s directions up to about 1.6 Gb/s; a
  // faster line stops at the cap and is measured over a shorter window.
  speedTestMaxBytes: 2_000_000_000,
  speedTestRunTimeoutMs: 30 * SECOND,
  // Parallel HTTP/1.1 connections per direction, each looping requests of this size for this long.
  speedTestConnections: 12,
  speedTestRequestBytes: 25_000_000,
  speedTestDirectionMs: 5 * SECOND,
  // Ramp-up left out of the rate, and the least time after it that still gives a value.
  speedTestWarmupMs: 2 * SECOND,
  speedTestMinWindowMs: SECOND,
  speedTestLatencySamples: 10,
  speedTestLatencyTimeoutMs: 5 * SECOND,
  // Latency percentile (the library's default: the median).
  speedTestLatencyPercentile: 0.5,
  // At least this long between the end of one run and the start of the next (5 minutes).
  speedTestMinGapMs: 5 * MINUTE,
  // A 429 blocks runs for its retry-after: this when it names none, and never longer than the max.
  speedTestDefaultRetryAfterMs: 60 * MINUTE,
  speedTestMaxRetryAfterMs: DAY,
  speedTestRetentionMs: 180 * DAY,
  // How many past runs the API returns.
  speedTestListMax: 20,

  // --- TDP discovery (UDP 20002) ---
  // Total wait for the reply. A LAN Deco answers in milliseconds, so 6 s only
  // covers a busy node (same value as the probe and spike tools).
  tdpTimeoutMs: 6 * SECOND,
  // ceiling: one retry only, sent this long after the first datagram.
  tdpRetryAfterMs: 3 * SECOND,

  // --- Launcher (double-click start) ---
  // One GET /api/health of this computer. A running panel answers at once.
  launchHealthTimeoutMs: 2 * SECOND,
  launchHealthGapMs: 500,
  // How long a starting panel is waited for before the launcher stops waiting to
  // open the browser. ceiling: 60 s covers a first start on a slow disk with a virus
  // scanner; the panel keeps running after it.
  launchStartTimeoutMs: MINUTE,
  // How long a start waits for this computer to get its home network address (it may
  // start with Windows, before Wi-Fi has connected), and how often it looks.
  launchAddressWaitMs: MINUTE,
  launchAddressGapMs: 2 * SECOND,

  // --- SSH / TMP transport ---
  // Connect + SSH handshake + password login. The Deco's dropbear can be slow
  // to answer a login; 15 s matches the probe and the app.
  sshReadyTimeoutMs: 15 * SECOND,
  // After the login, opening the TMP channel. A Deco gone silent here would hang the session
  // queue: the client is closed. Not a rejected login.
  sshForwardTimeoutMs: 15 * SECOND,
  // One TMP request, including every PULL chunk. 15 s (the spike's value) is
  // generous for a LAN read; the app itself waits 30 s.
  requestTimeoutMs: 15 * SECOND,
  // ceiling: refuse a reply that claims to be larger than this (Atlantis uses
  // 8 MiB). The biggest M4 read we know of is a few hundred KB.
  maxReplyBytes: 8 * 1024 * 1024,

  // --- App holds the session ---
  // The Deco allows one admin session. When it says bye with "kicked out" or
  // "client limit" (the app took the slot) we back off instead of
  // reconnecting at once and kicking the app out. Doubles per repeat (Atlantis).
  appHoldsSessionBackoffMinMs: 30 * SECOND,
  appHoldsSessionBackoffMaxMs: 10 * MINUTE,

  // --- Session ---
  // Release the single admin session after this long idle so the phone app works.
  sessionIdleReleaseMs: 2 * MINUTE,
  // "Release for the app" pauses the panel's polling and logins for this long.
  releaseForAppPauseMs: 10 * MINUTE,

  // Device Isolation: a read-back that still shows the old value is read once more after this.
  isolationReadbackSettleMs: 10 * SECOND,

  // A client write whose key or entry is missing from the read-back (the device dropped off)
  // is read again this often before the job ends "could not verify".
  missingKeyReadbackTries: 3,
  missingKeyReadbackSettleMs: 5 * SECOND,
  // CLIENT_LIST_REMOVE has no restore, only a check: how often the client list is re-read
  // before the removal is called failed (writes then stop), and the wait between reads.
  removeReadbackTries: 4,
  removeReadbackSettleMs: 5 * SECOND,

  // --- Watching a satellite reboot (docs/protocol/nodes.md) ---
  // The node list is read at the fast loop's floor, never faster.
  rebootWatchPollMs: 30 * SECOND,
  // Connected on this many reads in a row after being away.
  rebootStablePolls: 2,
  // No sooner than this after the send does a connected node count as back: upstream's X60
  // returned at about 2 min and dropped again (docs/protocol/nodes.md).
  rebootSettleMs: 5 * MINUTE,
  // Longest the job waits before it gives up and stops writes.
  rebootWatchMaxMs: 10 * MINUTE,
  // The panel host also pings the Deco while it is watched (one packet, LAN only), and counts it
  // as away after this many misses in a row: about 20 s with the 3 s ping timeout, so one lost
  // packet is not a reboot and the 26 s to 2 min outage seen on 22 Dec 2026 is.
  watchPingGapMs: 4 * SECOND,
  rebootPingMisses: 3,
  // Optimize: no clean done this soon after the send while Decos are being pinged. A satellite
  // was gone for 112 s from 26 s after a send (22 Dec 2026) while the node list said connected,
  // so the pings run on past the longest such outage seen (about 140 s after the send).
  optimizationPingWindowMs: 150 * SECOND,

  // --- Network Optimization (docs/protocol/optimization.md) ---
  // The scan answers with its result, so the request waits for the radios. ceiling: the app
  // waits 30 s; 45 s is headroom for a busy node. Optimize's answer gets the same.
  optimizationScanTimeoutMs: 45 * SECOND,
  // A scan uses radio time: at least this long between two, answered or not.
  optimizationScanMinGapMs: 2 * MINUTE,
  // After a scan that was sent and never answered, the Deco may still be busy with it: no write
  // or speed test for this long.
  optimizationScanHoldMs: MINUTE,
  // Optimize is only sent on a scan answered this recently.
  optimizationScanMaxAgeMs: 10 * MINUTE,
  // After Optimize: the node list is read at the fast loop's floor, from no sooner than the
  // settle time (or the scan's optimize_time if longer, capped so the watch still fits), and every Deco must be connected on
  // this many reads in a row. ceiling: the app counts optimize_time (~60 s); several minutes
  // for a satellite, so give up (and stop writes) after 10.
  optimizationWatchPollMs: 30 * SECOND,
  optimizationStablePolls: 2,
  optimizationSettleMs: 90 * SECOND,
  optimizationWatchMaxMs: 10 * MINUTE,

  // --- Login lock ---
  // ceiling: one failed Deco login sets the lock; there is deliberately NO
  // auto-expiry. It is persisted in SQLite and cleared only when the user
  // re-enters the password in the UI. The router rate-limits failed logins and
  // retrying risks an account lockout, so a timer here would be unsafe.
  loginAttemptsBeforeLock: 1,

  // --- Panel login (the panel's own password, not the TP-Link ID) ---
  // Idle expiry of a panel session, renewed while it is used.
  // ceiling: 7 days; a LAN-only panel on the household's own devices. Shorten if the
  // panel is ever shared between people.
  panelSessionIdleMs: 7 * DAY,
  // Hard cap on a session's life however busy it is. ceiling: 30 days, then the
  // user logs in again.
  panelSessionMaxMs: 30 * DAY,
  // A session's expiry is only pushed forward when last seen this long ago, so
  // the UI's polling does not write to SQLite on every request.
  panelSessionTouchMs: 1 * MINUTE,
  // N wrong panel passwords inside the window refuse every login for the cool-down.
  // Persisted in SQLite, so a restart does not reset it. ceiling: 5 / 15 min /
  // 15 min; scrypt already slows a guesser, this stops a LAN script from trying
  // millions. Revisit if the owner is locked out too often.
  panelLoginMaxFailures: 5,
  panelLoginWindowMs: 15 * MINUTE,
  panelLoginCooldownMs: 15 * MINUTE,
  // Least time the Deco login lock must have stood before the panel lets the
  // user clear it. ceiling: 15 min, the wait in the docs/safety.md runbook for
  // a rejected login; revisit only if the router's own lockout is measured shorter.
  loginUnlockMinWaitMs: 15 * MINUTE,
  // Wrong DECO_PASSWORD entries at the unlock prompt. ceiling: 3 per 15 min,
  // then 1 h; the prompt is a way to confirm a typed password, not to guess one.
  unlockMaxFailures: 3,
  unlockWindowMs: 15 * MINUTE,
  unlockCooldownMs: 60 * MINUTE,

  // --- Retention (swept by the repos' retention job) ---
  // Snapshots are the write gate's undo data plus change history, and are big.
  // 30 days keeps a month of restore points without unbounded growth.
  snapshotRetentionMs: 30 * DAY,
  // Events (client join/leave, node up/down) are small; 90 days covers a
  // quarter of history for the activity views.
  eventRetentionMs: 90 * DAY,
  // Finished write jobs and their audit rows (the change history).
  writeJobRetentionMs: 90 * DAY,
  // How often the retention sweep runs (also once at start).
  retentionSweepMs: 6 * 60 * MINUTE,
  // Most rows one sweep deletes per table, and the pause before the next batch when more are
  // left. SQLite runs on the server's only thread. ceiling: 1000 rows is a few ms; a full
  // month of samples (43k) is cleared in under a minute.
  retentionBatchRows: 1000,
  retentionBatchGapMs: SECOND,
  // --- Backups (backup.ts) ---
  // Nightly, at this local time of the server's TZ.
  backupHour: 3,
  backupMinute: 30,
  // Newest files kept of each kind (.sqlite and .json). ceiling: two weeks of nights, each
  // copy as big as the database; raise it if a mistake can go unnoticed for longer.
  backupKeep: 14,
  // --- Panel schedules (features/schedules) ---
  // How often the runner looks for due schedules. A run starts at most this late.
  scheduleTickMs: 15 * SECOND,
  // Past its time, a run still waits this long for the Deco to be free, then is
  // recorded as skipped; older ones found at start-up or after sleep are missed.
  // Covers one post-write lockout (up to POST_WRITE_HOLD_MAX_MS) before it.
  scheduleGraceMs: 5 * MINUTE,
  // Between two looks while a due run waits; never under lockedPortProbeGapMs.
  scheduleRetryMs: 30 * SECOND,
  // Failed runs in a row before the schedule is paused.
  scheduleMaxFailures: 3,
  // Schedules that can exist: a home needs a handful.
  scheduleMax: 20,
  // Run history: kept this long, and this many are shown.
  scheduleRunRetentionMs: 90 * DAY,
  scheduleRunsShown: 20,
  // How many recent snapshots of one read to scan for a seed (e.g. the last
  // IPv6 on-read). Snapshots come only from writes and live runs, so 50 spans
  // weeks of history while keeping the scan cheap.
  snapshotSeedScan: 50,
} as const;

// Frozen so production code cannot change a limit. Tests shrink waits through
// src/server/testing/limits.ts, so Vitest gets the plain object.
export const limits: typeof values = process.env.VITEST ? values : Object.freeze(values);

export type Limits = typeof limits;
