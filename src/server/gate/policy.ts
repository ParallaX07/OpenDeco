// What the gate checks before it mints a ticket. The port and the session
// check the same things again (grade, guarded tier, firmware read-only), so a
// bug here cannot reach the router on its own.

import type { Db } from "../db/client.ts";
import { ENABLED_GUARDED, isGuardedOpcode } from "../deco/denylist.ts";
import { getEntry, type RegistryEntry } from "../deco/registry.ts";
import { settingsRepo } from "../repos/settingsRepo.ts";

export type GateRefusal =
  | "area_off"
  | "wrong_area"
  | "busy"
  | "unknown_write"
  | "unknown_read"
  | "unverified"
  | "guarded"
  | "unconfirmed"
  | "writes_stopped"
  | "read_only"
  | "bad_spec";

// Refused before anything was queued or sent.
export class GateRefusedError extends Error {
  override name = "GateRefusedError";
  readonly reason: GateRefusal;
  constructor(reason: GateRefusal, message: string) {
    super(message);
    this.reason = reason;
  }
}

// app_settings key: set when a disruptive write fails verification or a restore
// fails. Every write is refused until the user clears it.
export const WRITES_STOPPED_SETTING = "gate.writesStopped";

export type WritesStopped = { reason: string; jobId: number; at: number };

export const policyRepo = {
  stopped(db: Db): WritesStopped | undefined {
    return settingsRepo.get(db, WRITES_STOPPED_SETTING) as WritesStopped | undefined;
  },
  stop(db: Db, stop: WritesStopped): void {
    settingsRepo.set(db, WRITES_STOPPED_SETTING, stop, stop.at);
  },
  clear(db: Db): void {
    settingsRepo.remove(db, WRITES_STOPPED_SETTING);
  },
};

export type PolicyInput = {
  area: string;
  write: string;
  read: string;
  enabledAreas: readonly string[];
  // Gate-wide capability, set only by scripts/live/ when it builds a gate.
  allowUnverified: boolean;
  // The typed confirmation word the caller collected (guarded writes only).
  confirm?: string;
  stopped: WritesStopped | undefined;
};

// Returns the write's registry entry, or throws GateRefusedError.
export function checkPolicy(input: PolicyInput): RegistryEntry {
  if (input.stopped) {
    throw new GateRefusedError(
      "writes_stopped",
      `writes are stopped after job ${input.stopped.jobId}: ${input.stopped.reason}`,
    );
  }
  if (!input.enabledAreas.includes(input.area)) {
    throw new GateRefusedError("area_off", `writes are not enabled for "${input.area}"`);
  }
  const entry = getEntry(input.write);
  if (entry?.kind !== "write") {
    throw new GateRefusedError("unknown_write", `"${input.write}" is not a registry write`);
  }
  if (getEntry(input.read)?.kind !== "read") {
    throw new GateRefusedError("unknown_read", `"${input.read}" is not a registry read`);
  }
  if (entry.area !== input.area) {
    throw new GateRefusedError(
      "wrong_area",
      `"${entry.name}" belongs to the "${entry.area}" area, not "${input.area}"`,
    );
  }
  const unverifiable = entry.grade === "absent" || entry.grade === "rejected";
  if (unverifiable || (entry.grade !== "m4-verified" && !input.allowUnverified)) {
    throw new GateRefusedError(
      "unverified",
      `"${entry.name}" is ${entry.grade}, below m4-verified`,
    );
  }
  if ((entry.guarded || isGuardedOpcode(entry.opcode)) && !ENABLED_GUARDED.has(entry.opcode)) {
    throw new GateRefusedError("guarded", `"${entry.name}" is in the guarded tier, not enabled`);
  }
  // Enabled guarded writes (and any write with a confirmWord) need the typed word, every call. No word on
  // the entry means nothing can satisfy it: refused.
  if (
    (entry.guarded || isGuardedOpcode(entry.opcode) || entry.confirmWord) &&
    (!entry.confirmWord || input.confirm !== entry.confirmWord)
  ) {
    throw new GateRefusedError(
      "unconfirmed",
      `"${entry.name}" is guarded: type the confirmation word "${entry.confirmWord ?? "?"}"`,
    );
  }
  return entry;
}
