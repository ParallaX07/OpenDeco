import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import {
  ROLLBACK_STATES,
  WRITE_JOB_STATES,
  type WriteJobState,
} from "../../shared/schemas/jobs.ts";
import { RUN_STATUSES, SCHEDULE_ACTIONS } from "../../shared/schemas/schedules.ts";

// All instants are UTC epoch milliseconds (integer columns named *_at).
// JSON columns are text holding JSON; parse them with the shared Zod schemas.

export const appSettings = sqliteTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(), // JSON
  updatedAt: integer("updated_at").notNull(),
});

// Panel login sessions (not the Deco login). `id` is a hash of the random
// cookie token, never the token itself.
export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
    lastSeenAt: integer("last_seen_at").notNull(),
  },
  (t) => [index("sessions_expires_at_idx").on(t.expiresAt)],
);

// Deco login state: a single row (id = 1). No auto-expiry, see limits.ts.
export const loginLock = sqliteTable("login_lock", {
  id: integer("id").primaryKey(),
  locked: integer("locked", { mode: "boolean" }).notNull().default(false),
  reason: text("reason"),
  lockedAt: integer("locked_at"),
});

// Full reads of the router, the write gate's undo data and change history.
export const snapshots = sqliteTable(
  "snapshots",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    opcode: integer("opcode").notNull(),
    name: text("name").notNull(), // registry name of the read
    json: text("json").notNull(),
    readAt: integer("read_at").notNull(),
    firmware: text("firmware"),
  },
  (t) => [
    index("snapshots_read_at_idx").on(t.readAt),
    index("snapshots_opcode_read_at_idx").on(t.opcode, t.readAt),
  ],
);

// queued -> snapshotting -> sending -> router_busy (countdown) -> verifying
// -> done | restored | failed. See src/server/gate/jobs.ts.
export { WRITE_JOB_STATES, type WriteJobState };

export const writeJobs = sqliteTable(
  "write_jobs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    area: text("area").notNull(), // feature area, matches a DECO_WRITES entry
    name: text("name").notNull().default(""), // registry name of the write
    opcode: integer("opcode").notNull(),
    state: text("state", { enum: WRITE_JOB_STATES }).notNull().default("queued"),
    disruptive: integer("disruptive", { mode: "boolean" }).notNull().default(false),
    // The write body, the read used for snapshot and verify, the changed-field
    // paths and the values they must read back as (JSON). They hold raw
    // values, so they are never served by the API.
    requestJson: text("request_json").notNull(),
    // Requests sent before request_json inside this same job, in order (JSON array of
    // bodies; null for a one-request job): the app's two-request IPv6 change. request_json
    // is the last request and the one verified. requests_sent counts the requests the
    // Deco acknowledged, so a restart can tell a job left part-way.
    leadJson: text("lead_json"),
    requestsSent: integer("requests_sent").notNull().default(0),
    readName: text("read_name").notNull().default(""),
    pathsJson: text("paths_json").notNull().default("[]"),
    expectedJson: text("expected_json").notNull().default("{}"),
    // Body that puts the snapshot value back (JSON), built before sending.
    restoreJson: text("restore_json"),
    // Ids of the snapshots taken before sending, one per read in the write's
    // registry snapshotReads plus the verify read (JSON array). snapshotId is
    // the verify read's. No foreign key: snapshots are swept on their own clock.
    snapshotId: integer("snapshot_id"),
    snapshotIdsJson: text("snapshot_ids_json").notNull().default("[]"),
    // Which Deco the job is for: "fake" | "live", and the pinned SSH host key
    // when the snapshot was taken. A restart only resumes a job on the same
    // Deco, and a restore is refused on another one.
    mode: text("mode", { enum: ["fake", "live"] })
      .notNull()
      .default("fake"),
    hostKey: text("host_key"),
    // End of the post-write lockout while router_busy (UTC epoch ms).
    busyUntil: integer("busy_until"),
    // When the first request went out (UTC epoch ms). The late-applying LAN writes wait and
    // refuse Keep Changes until lanLateApplyWaitMs after it, so it must survive a restart.
    firstSentAt: integer("first_sent_at"),
    // The restore is attempted once; this marks it so a restart never repeats it.
    restoreAttempted: integer("restore_attempted", { mode: "boolean" }).notNull().default(false),
    error: text("error"),
    // Shown ahead of the error when this job fails (plain text),
    // kept on the row so a restart between two linked jobs still shows it.
    failureNote: text("failure_note"),
    // The user accepted untested IPV6_SET shapes for this change (and the gate set it on
    // the job's undo): kept on the row so an undo after a restart still passes the gate.
    acceptUnverified: integer("accept_unverified", { mode: "boolean" }).notNull().default(false),
    // Apply-with-rollback (registry `rollback` writes): set once the job is
    // done. The change is reverted at the deadline unless kept. A restart keeps
    // the deadline (UTC epoch ms), so the watch survives it.
    rollbackState: text("rollback_state", { enum: ROLLBACK_STATES }),
    rollbackDeadline: integer("rollback_deadline"),
    rollbackReason: text("rollback_reason"),
    rollbackCheckJson: text("rollback_check_json"), // ConnectivityResult
    // The job that sent the restore; and, on that job, the job it undoes (a
    // restore is never watched itself).
    rollbackJobId: integer("rollback_job_id"),
    rollbackOf: integer("rollback_of"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    index("write_jobs_state_idx").on(t.state),
    index("write_jobs_created_at_idx").on(t.createdAt),
  ],
);

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    jobId: integer("job_id").references(() => writeJobs.id),
    opcode: integer("opcode").notNull(),
    beforeJson: text("before_json"),
    afterJson: text("after_json"),
    result: text("result").notNull(),
    at: integer("at").notNull(),
  },
  (t) => [index("audit_log_at_idx").on(t.at), index("audit_log_job_id_idx").on(t.jobId)],
);

// Local alias/notes/tags for a client. The key is a hash of the MAC address,
// never the MAC itself (no unhashed MAC in storage).
export const deviceMeta = sqliteTable("device_meta", {
  macHash: text("mac_hash").primaryKey(),
  alias: text("alias"),
  notes: text("notes"),
  tags: text("tags"), // JSON array of strings
  // Never blockable from the panel; local only, never sent to the Deco.
  protected: integer("protected", { mode: "boolean" }).notNull().default(false),
  updatedAt: integer("updated_at").notNull(),
});

// client_join | client_leave | node_up | node_down | ...
export const events = sqliteTable(
  "events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    kind: text("kind").notNull(),
    subject: text("subject").notNull(), // hashed MAC or node id, never a raw MAC
    detailJson: text("detail_json"),
    at: integer("at").notNull(),
  },
  (t) => [index("events_at_idx").on(t.at), index("events_kind_at_idx").on(t.kind, t.at)],
);

// Connection History: one row per probe round (features/diagnostics/historyLoop.ts).
// Plain nullable columns, not JSON: the range queries and the retention sweep stay
// simple SQL and a row is ~100 bytes. null = not measured (no ping binary, no address
// to ping, the Deco could not be read), never "failed".
export const diagSamples = sqliteTable("diag_samples", {
  ts: integer("ts").primaryKey(), // UTC epoch ms
  // The Deco's own IPv4 internet status from the cached INTERNET_GET.
  inetStatus: text("inet_status"),
  dialStatus: text("dial_status"),
  linkStatus: text("link_status"),
  // Per target: average round trip (ms) and packet loss (%).
  decoMs: real("deco_ms"),
  decoLoss: real("deco_loss"),
  gatewayMs: real("gateway_ms"), // the ISP gateway / PPPoE peer
  gatewayLoss: real("gateway_loss"),
  dnsMs: real("dns_ms"), // one lookup; loss is 0 or 100
  dnsLoss: real("dns_loss"),
  v4Ms: real("v4_ms"), // public IPv4 targets together
  v4Loss: real("v4_loss"),
  v6Ms: real("v6_ms"), // only when the Deco has IPv6 on
  v6Loss: real("v6_loss"),
});

// Speed Test runs (features/diagnostics/speedtest.ts). A row per finished run, including a
// stopped or failed one, so the minimum gap between runs survives a restart. null = not measured.
export const speedTests = sqliteTable("speed_tests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  startedAt: integer("started_at").notNull(), // UTC epoch ms
  finishedAt: integer("finished_at").notNull(),
  status: text("status").notNull(), // ok | partial | rate_limited | failed
  message: text("message"),
  latencyMs: real("latency_ms"),
  jitterMs: real("jitter_ms"),
  downloadMbps: real("download_mbps"),
  uploadMbps: real("upload_mbps"),
  bytes: integer("bytes").notNull(), // moved in both directions
  // 1 = the old single-connection method (not valid on fast lines), 2 = parallel connections.
  method: integer("method").notNull().default(1),
  blockedUntil: integer("blocked_until"), // Cloudflare's retry-after, as an instant
});

// ONU login state: a single row (id = 1), like login_lock. Set by one rejected or unanswered
// ONU login ("login_refused": the ONU answered no; "login_no_answer": it never answered); cleared only by the user (POST /api/diagnostics/onu/unlock).
export const onuLock = sqliteTable("onu_lock", {
  id: integer("id").primaryKey(),
  locked: integer("locked", { mode: "boolean" }).notNull().default(false),
  reason: text("reason"),
  lockedAt: integer("locked_at"),
});

// Panel-side schedules (features/schedules): the panel sends an already verified
// write at a set time. Devices are held as hashes of their MAC, like device_meta.
export const schedules = sqliteTable("schedules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  action: text("action", { enum: SCHEDULE_ACTIONS }).notNull(),
  targetHash: text("target_hash"), // block / unblock only
  targetName: text("target_name"),
  // The device that created a block schedule: never blocked by it, even later.
  creatorHash: text("creator_hash"),
  daysJson: text("days_json").notNull(), // JSON array, 0 = Monday
  minutes: integer("minutes").notNull(), // after midnight in `zone`
  zone: text("zone").notNull(), // IANA name of the panel host's zone
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  nextRunAt: integer("next_run_at"),
  failures: integer("failures").notNull().default(0),
  pausedReason: text("paused_reason"),
  // Bumped by every user change, so a run already waiting gives up.
  revision: integer("revision").notNull().default(0),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

// One row per due time, written before anything is sent: the unique index is what
// keeps a restart or a clock step from sending a run twice.
export const scheduleRuns = sqliteTable(
  "schedule_runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    scheduleId: integer("schedule_id")
      .notNull()
      .references(() => schedules.id, { onDelete: "cascade" }),
    dueAt: integer("due_at").notNull(),
    status: text("status", { enum: RUN_STATUSES }).notNull().default("pending"),
    detail: text("detail"),
    jobId: integer("job_id"), // no FK: write jobs are swept on their own clock
    finishedAt: integer("finished_at"),
  },
  (t) => [uniqueIndex("schedule_runs_schedule_due_idx").on(t.scheduleId, t.dueAt)],
);
