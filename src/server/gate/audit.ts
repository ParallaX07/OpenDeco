// audit_log rows: the changed fields before and after, never a secret. Wi-Fi,
// VPN and PPPoE values are masked by key name before they reach SQLite.

import type { Db } from "../db/client.ts";
import { auditRepo } from "../repos/auditRepo.ts";

const MASK = "[redacted]";
const SECRET_KEY = /pass|pwd|psk|secret|token|private|key|auth|credential|cookie/i;

// Masks every value whose key looks secret, at any depth. `key` is the key the
// value sits under (a dotted path counts: any of its segments).
export function scrub(value: unknown, key = ""): unknown {
  if (SECRET_KEY.test(key)) return MASK;
  if (Array.isArray(value)) return value.map((v) => scrub(v, key));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v, k)]));
  }
  return value;
}

export function scrubFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).map(([path, v]) => [path, scrub(v, path)]));
}

export function writeAudit(
  db: Db,
  row: {
    jobId: number;
    opcode: number;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    result: string;
    at: number;
  },
): void {
  auditRepo.insert(db, { ...row, before: scrubFields(row.before), after: scrubFields(row.after) });
}
