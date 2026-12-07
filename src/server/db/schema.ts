import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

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

export const WRITE_JOB_STATES = [
  "queued",
  "sending",
  "locked_out",
  "verifying",
  "done",
  "failed",
  "restored",
] as const;
export type WriteJobState = (typeof WRITE_JOB_STATES)[number];

export const writeJobs = sqliteTable(
  "write_jobs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    area: text("area").notNull(), // feature area, matches a DECO_WRITES entry
    opcode: integer("opcode").notNull(),
    state: text("state", { enum: WRITE_JOB_STATES }).notNull().default("queued"),
    requestJson: text("request_json").notNull(),
    error: text("error"),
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
// never the MAC itself (the project rules: no unhashed MAC in storage).
export const deviceMeta = sqliteTable("device_meta", {
  macHash: text("mac_hash").primaryKey(),
  alias: text("alias"),
  notes: text("notes"),
  tags: text("tags"), // JSON array of strings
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
