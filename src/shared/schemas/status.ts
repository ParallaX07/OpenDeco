import { z } from "zod";
import { passwordSchema } from "./auth.ts";

// GET /api/status: everything the session banner and the header need. No
// secrets: no email, no passwords, no Wi-Fi values. Fingerprints are public
// SSH host-key hashes.
export const statusSchema = z.object({
  deco: z.object({
    state: z.enum([
      "not_configured",
      "disconnected",
      "connected",
      "login_locked",
      "host_key_changed",
      "released_for_app",
      "app_holds_session",
      "reconnect_wait",
      "unreachable",
      "tls_only",
    ]),
    readOnly: z.boolean(),
    readOnlyReason: z.string().nullable(),
    firmware: z.string().nullable(),
    // UTC epoch ms the panel may try again (release pause or back-off).
    retryAt: z.number().int().nullable(),
    lockReason: z.string().nullable(),
    pinnedFingerprint: z.string().nullable(),
    seenFingerprint: z.string().nullable(),
  }),
  decoMode: z.enum(["fake", "live"]),
  // Areas with writes enabled; empty means writes are off.
  writes: z.array(z.string()),
  // Set when the gate or a live script stopped writes (a write that did not verify, a
  // failed or unchecked revert, a line that is down, ...): `reason` says which, in words;
  // `jobId` is the last job before the stop, not necessarily a failed one.
  writesStopped: z
    .object({ reason: z.string(), jobId: z.number().int(), at: z.number().int() })
    .nullable(),
  // The write job of this DECO_MODE that is in flight, else the one waiting for Keep or Revert.
  activeJobId: z.number().int().nullable(),
  // Jobs in flight in this database that belong to the other DECO_MODE. The
  // gate leaves them alone; the UI warns.
  staleJobs: z.object({ count: z.number().int(), ids: z.array(z.number().int()) }),
});
export type Status = z.infer<typeof statusSchema>;

export const okSchema = z.object({ ok: z.literal(true) });

// POST /api/session/unlock-login: the TP-Link ID password, to confirm the user
// re-entered what the panel uses.
// `confirmedInApp` is the user saying they just logged in to the Deco app with it.
export const unlockLoginRequestSchema = z.object({
  password: passwordSchema,
  confirmedInApp: z.literal(true),
});

// POST /api/session/accept-host-key
// The word the UI asks for before accepting a new host key. The request still carries the
// exact fingerprint shown, and the server accepts only the key it is holding as pending.
export const ACCEPT_HOST_KEY_CONFIRM = "accept";
export const acceptHostKeyRequestSchema = z.object({ fingerprint: z.string().min(1).max(256) });

// POST /api/gate/clear-writes-stopped
// The typed confirmation word the UI asks for.
export const CLEAR_WRITES_CONFIRM = "clear";
export const clearWritesStoppedRequestSchema = z.object({
  jobId: z.number().int(),
  confirm: z.literal(CLEAR_WRITES_CONFIRM),
});
