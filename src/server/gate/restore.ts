// Restore: put the snapshot value back after a non-disruptive write failed
// verification. One attempt. The body is built from the snapshot by the
// feature (spec.restore) before the write is sent, and persisted with the job
// so a restart can still restore.

import type { WriteBody } from "../deco/port.ts";
import { GateRefusedError } from "./policy.ts";

// Builds and validates the restore body; throws bad_spec if it is not an
// envelope. Called at snapshot time, before anything is sent.
export function buildRestoreBody(
  restore: ((snapshot: unknown) => WriteBody) | undefined,
  snapshot: unknown,
): WriteBody {
  if (!restore) throw new GateRefusedError("bad_spec", "a non-disruptive write needs a restore");
  const body = restore(snapshot);
  const params: unknown = body?.params;
  if (
    typeof body?.operation !== "string" ||
    typeof params !== "object" ||
    params === null ||
    Array.isArray(params)
  ) {
    throw new GateRefusedError("bad_spec", 'the restore body is not {"operation","params"}');
  }
  return body;
}
