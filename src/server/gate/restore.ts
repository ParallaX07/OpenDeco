// Restore: put the snapshot value back after a non-disruptive write failed
// verification, or (rollback writes) as the automatic revert. One attempt. The
// body is built from the snapshot by the feature (spec.restore) before the write
// is sent, and persisted with the job so a restart can still restore.

import type { WriteBody } from "../deco/port.ts";
import { GateRefusedError } from "./policy.ts";

// The restore as sent: `lead` goes first, in order, then `body` (verified). One
// request for most writes; IPv6 on the M4 needs two (docs/protocol/ipv6.md).
export type RestoreBodies = { lead: WriteBody[]; body: WriteBody };

export const isEnvelope = (body: unknown): body is WriteBody => {
  const b = body as WriteBody | undefined;
  const params: unknown = b?.params;
  return (
    typeof b?.operation === "string" &&
    typeof params === "object" &&
    params !== null &&
    !Array.isArray(params)
  );
};

// Builds and validates the restore bodies; throws bad_spec if one is not an
// envelope. Called at snapshot time, before anything is sent.
export function buildRestoreBody(
  restore: ((snapshot: unknown) => WriteBody | WriteBody[]) | undefined,
  snapshot: unknown,
): RestoreBodies {
  if (!restore) throw new GateRefusedError("bad_spec", "a non-disruptive write needs a restore");
  const out = restore(snapshot);
  const all = Array.isArray(out) ? out : [out];
  if (all.length === 0 || !all.every(isEnvelope)) {
    throw new GateRefusedError("bad_spec", 'the restore body is not {"operation","params"}');
  }
  return { lead: all.slice(0, -1), body: all.at(-1)! };
}
