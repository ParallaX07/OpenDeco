import { z } from "zod";
import { clientBandSchema } from "./clients.ts";

// Network Diagnostics (server/features/diagnostics): evidence from the Deco's own
// reads and the panel host's probes, and the verdict a fixed decision table draws
// from it. Used by the route and the screen; docs/protocol/diagnostics.md 6.

// Layers in the order the decision table walks them: the first failing one wins.
export const DIAG_LAYERS = [
  "host_link",
  "deco_lan",
  "mesh",
  "wan_port",
  "pppoe",
  "isp_gateway",
  "beyond",
  "dns",
  "ipv6",
  "path",
] as const;
export const diagLayerSchema = z.enum(DIAG_LAYERS);
export type DiagLayer = z.infer<typeof diagLayerSchema>;

// unknown: could not tell (the Deco was not readable, nothing to compare);
// unavailable: this host cannot run the check (no ping binary or permission).
// Neither is ever a failed link.
export const checkStatusSchema = z.enum(["pass", "fail", "warn", "unknown", "unavailable"]);
export type CheckStatus = z.infer<typeof checkStatusSchema>;

export const diagCheckSchema = z.object({
  // Stable key the verdict refers to ("wan_port", "node_2", "dns_deco", ...).
  id: z.string(),
  layer: diagLayerSchema,
  status: checkStatusSchema,
  title: z.string(),
  // One plain-text line for the screen. Never a credential.
  evidence: z.string(),
  // The measured values behind it (latency, loss, codes), for the decision table and the screen.
  values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
});
export type DiagCheck = z.infer<typeof diagCheckSchema>;

export const verdictSchema = z.object({
  // healthy: all fine; warning: works but something is off; problem: a layer failed;
  // inconclusive: too little could be checked to say.
  outcome: z.enum(["healthy", "warning", "problem", "inconclusive"]),
  layer: diagLayerSchema.nullable(),
  title: z.string(),
  explanation: z.string(),
  advice: z.array(z.string()),
  // Ids of the checks the verdict rests on.
  evidenceRefs: z.array(z.string()),
});
export type Verdict = z.infer<typeof verdictSchema>;

export const diagnosticsResultSchema = z.object({
  // UTC epoch ms.
  startedAt: z.number().int(),
  finishedAt: z.number().int(),
  // How this host sends ICMP, best effort (checked once at startup).
  icmp: z.enum(["raw", "datagram", "unavailable"]),
  // Oldest router read behind the evidence (null: none could be read) and whether any was stale.
  routerReadAt: z.number().int().nullable(),
  routerStale: z.boolean(),
  checks: z.array(diagCheckSchema),
  verdict: verdictSchema,
});
export type DiagnosticsResult = z.infer<typeof diagnosticsResultSchema>;

// Sent while a run is refused for coming too soon after the last one.
export const diagnosticsBusySchema = z.object({ error: z.string(), retryAt: z.number().int() });

export const clientDiagnosisSchema = z.object({
  mac: z.string(),
  // The app's levels (3 Strong, 2 Medium, else Weak); wired and offline clients have none.
  level: z.enum(["strong", "medium", "weak", "wired", "offline", "unknown"]),
  title: z.string(),
  explanation: z.string(),
  advice: z.array(z.string()),
  signalLevel: z.number().nullable(),
  signalDbm: z.number().nullable(),
  band: clientBandSchema.nullable(),
  nodeName: z.string().nullable(),
  // The node's own link to the main Deco; null for the main Deco and when unknown.
  nodeBackhaul: z
    .object({
      type: z.enum(["wired", "wireless"]),
      level: z.number().nullable(),
      weak: z.boolean(),
    })
    .nullable(),
  readAt: z.number().int(),
  stale: z.boolean(),
});
export type ClientDiagnosis = z.infer<typeof clientDiagnosisSchema>;

// --- Connection History: GET /api/diagnostics/history ---
// The probe loop's samples (UTC epoch ms), averaged into at most diagHistoryMaxPoints
// buckets, the outages derived from them, and a summary. null: not measured.

export const HISTORY_TARGETS = ["deco", "gateway", "dns", "v4", "v6"] as const;
export const historyTargetSchema = z.enum(HISTORY_TARGETS);
export type HistoryTarget = z.infer<typeof historyTargetSchema>;

export const historyStatSchema = z.object({
  ms: z.number().nullable(),
  lossPct: z.number().nullable(),
});
export type HistoryStat = z.infer<typeof historyStatSchema>;

export const historyPointSchema = z.object({
  ts: z.number().int(),
  // The Deco's IPv4 internet status; "offline" if any sample in the bucket said so.
  inet: z.enum(["online", "offline"]).nullable(),
  // True when any sample in the bucket was part of an outage.
  down: z.boolean(),
  deco: historyStatSchema,
  gateway: historyStatSchema,
  dns: historyStatSchema,
  v4: historyStatSchema,
  v6: historyStatSchema,
});
export type HistoryPoint = z.infer<typeof historyPointSchema>;

export const historyOutageSchema = z.object({
  start: z.number().int(),
  // The end of the last bad sample's minute (or the next good sample); null while it goes on.
  end: z.number().int().nullable(),
  // The decision table's layer and title for the cause.
  layer: diagLayerSchema,
  cause: z.string(),
  // deco_offline: the Deco says offline; internet_unreachable: every public target lost
  // while the Deco answers; deco_unreachable: this computer lost the Deco too.
  source: z.enum(["deco_offline", "internet_unreachable", "deco_unreachable"]),
});
export type HistoryOutage = z.infer<typeof historyOutageSchema>;

export const historySummarySchema = z.object({
  samples: z.number().int(),
  // Share of samples that were not part of an outage; null with no samples.
  uptimePct: z.number().nullable(),
  outageCount: z.number().int(),
  outageMs: z.number().int(),
  // Per target: mean of the measured latency and loss (null: never measured).
  targets: z.record(historyTargetSchema, historyStatSchema),
});
export type HistorySummary = z.infer<typeof historySummarySchema>;

export const historyResultSchema = z.object({
  from: z.number().int(),
  to: z.number().int(),
  bucketMs: z.number().int(),
  intervalMs: z.number().int(),
  points: z.array(historyPointSchema),
  outages: z.array(historyOutageSchema),
  // Spans where the panel was not running (or not sampling): "no data", not outages.
  gaps: z.array(z.object({ from: z.number().int(), to: z.number().int() })),
  summary: historySummarySchema,
});
export type HistoryResult = z.infer<typeof historyResultSchema>;

// --- Speed Test (Cloudflare, from the panel host) ---

export const speedTestStatusSchema = z.enum(["ok", "partial", "rate_limited", "failed"]);

export const speedTestResultSchema = z.object({
  id: z.number().int(),
  startedAt: z.number().int(),
  finishedAt: z.number().int(),
  // partial: a cap or a timeout ended it early, what was measured is kept.
  status: speedTestStatusSchema,
  message: z.string().nullable(),
  latencyMs: z.number().nullable(),
  jitterMs: z.number().nullable(),
  downloadMbps: z.number().nullable(),
  uploadMbps: z.number().nullable(),
  bytes: z.number().int(),
  // 1 = the old single-connection method, 2 = parallel connections.
  method: z.number().int(),
});
export type SpeedTestResult = z.infer<typeof speedTestResultSchema>;

export const speedTestListSchema = z.object({
  provider: z.literal("cloudflare"),
  // Newest first.
  results: z.array(speedTestResultSchema),
  running: z.boolean(),
  // Earliest time a new run is accepted; null when one is allowed now.
  nextAllowedAt: z.number().int().nullable(),
});
export type SpeedTestList = z.infer<typeof speedTestListSchema>;

// --- ONU status read (opt-in, on-link only) ---

export const onuStatusSchema = z.enum([
  "ok",
  "not_on_link", // the guard refused: nothing was sent
  "locked", // our persisted lock after a failed login: nothing was sent
  "onu_locked", // the ONU reports its own lockout: nothing more was sent
  "login_failed", // one login attempt, refused or unanswered: the lock is now set
  "unreachable", // no answer before login (nothing was risked)
  "error", // the pages could not be read
]);

export const onuReadingSchema = z.object({
  // G.984.3 state "O1".."O7"; O5 is the only healthy one.
  ponState: z.string().nullable(),
  // Seconds since the PON came up.
  linkUpSeconds: z.number().nullable(),
  rxDbm: z.number().nullable(),
  txDbm: z.number().nullable(),
  tempC: z.number().nullable(),
  voltageMv: z.number().nullable(),
  biasMa: z.number().nullable(),
});
export type OnuReading = z.infer<typeof onuReadingSchema>;

export const onuResultSchema = z.object({
  status: onuStatusSchema,
  // Plain text for the screen; never a credential.
  message: z.string().nullable(),
  readAt: z.number().int(),
  reading: onuReadingSchema.nullable(),
});
export type OnuResult = z.infer<typeof onuResultSchema>;

export const onuGuardSchema = z.object({
  onLink: z.boolean(),
  // Why not (or what was matched). Names an interface, never a secret.
  reason: z.string(),
});

export const onuStateSchema = z.object({
  host: z.string(),
  guard: onuGuardSchema,
  lock: z.object({
    locked: z.boolean(),
    reason: z.string().nullable(),
    lockedAt: z.number().int().nullable(),
    // The ONU never answered the login (so the password is not known to be wrong).
    noAnswer: z.boolean(),
    // Locked and the configured password is the one that failed (this process): unlock is refused.
    passwordUnchanged: z.boolean(),
    // The ONU refused a login before the last restart: unlock needs `passwordCorrected: true`.
    needsPasswordAck: z.boolean(),
  }),
  last: onuResultSchema.nullable(),
  nextAllowedAt: z.number().int().nullable(),
  running: z.boolean(),
});
export type OnuState = z.infer<typeof onuStateSchema>;

export const onuUnlockBodySchema = z.object({
  acknowledge: z.literal(true),
  // Required after a restart when the ONU had refused the login: ONU_PASSWORD was corrected.
  passwordCorrected: z.boolean().optional(),
});
