// What the gate checks before it mints a ticket. The port and the session
// check the same things again (grade, guarded tier, firmware read-only), so a
// bug here cannot reach the router on its own.

import type { Db } from "../db/client.ts";
import { ENABLED_GUARDED, isGuardedOpcode } from "../deco/denylist.ts";
import { getEntry, type RegistryEntry } from "../deco/registry.ts";
import { settingsRepo } from "../repos/settingsRepo.ts";
import { classifyIpv4Params, weakIpv4Shapes } from "./ipv4Body.ts";
import { ipv6ApkProblem, weakIpv6Shapes } from "./ipv6Body.ts";
import {
  ADVANCED_SHAPE_GRADES,
  classifyMacCloneParams,
  classifyVlanParams,
  classifyWanPortParams,
} from "./wanAdvancedBody.ts";
import {
  SCHEDULE_SHAPE_GRADES,
  classifySchedule,
  possibleScheduleShapes,
  nicknameProblem,
  rebootProblem,
  rebootShapeProblem,
} from "./nodeBody.ts";
import { LAN_SHAPE_GRADES, classifyDhcpParams, classifyLanIpParams } from "./lanBody.ts";
import { WIRELESS_SHAPE_GRADES, classifyWirelessParams } from "./wirelessBody.ts";
import { classifyExtra } from "./shapeGrades.ts";
import {
  CLIENT_REMOVE_GRADES,
  CLIENT_SHAPE_GRADES,
  removeShape,
  classifyClient,
  clientWord,
  isolationProblem,
  removeProblem,
} from "./clientBody.ts";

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
  | "bad_spec"
  // Keep Changes while the connectivity check has not passed (failing or unknown).
  | "check_not_passed"
  // Keep Changes on a LAN IP / DHCP change before the Deco's late apply window has passed.
  | "lan_not_settled"
  // Keep Changes on a LAN IP / DHCP change whose setting or guard lists read differently now.
  | "lan_changed"
  // Optimize without a recent scan that asked for it.
  | "no_scan"
  // The gate is draining after an interrupt: only its own undo jobs go out.
  | "draining";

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

// Exactly {"ddns_status": false}, nothing else (docs/protocol/lan.md section 4).
export function isDdnsOffParams(params: unknown): boolean {
  if (params === null || typeof params !== "object" || Array.isArray(params)) return false;
  const keys = Object.keys(params);
  return keys.length === 1 && (params as { ddns_status?: unknown }).ddns_status === false;
}

export type PolicyInput = {
  area: string;
  write: string;
  read: string;
  enabledAreas: readonly string[];
  // Gate-wide capability, set only by scripts/live/ when it builds a gate.
  allowUnverified: boolean;
  // Per request, from the panel (amendment 2026-12-20): lets IPV6_SET's body shapes below
  // m4-verified through, with the typed word. Nothing else: any other write or area that
  // carries it is refused, and the entry grade, the guarded tier and the word still apply.
  acceptUnverifiedShapes?: boolean;
  // The typed confirmation word the caller collected (guarded writes only).
  confirm?: string;
  // The write's params: WIRELESS_SET is sorted (guest / main / refused) by its body.
  params?: unknown;
  // Guarded opcodes enabled by amendment. Default: ENABLED_GUARDED. Only tests
  // pass another set (the gate's `enabledGuarded` dep); the port and the
  // session always use ENABLED_GUARDED.
  enabledGuarded?: ReadonlySet<number>;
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
  if (input.acceptUnverifiedShapes && (entry.name !== "IPV6_SET" || input.area !== "ipv6")) {
    throw new GateRefusedError(
      "bad_spec",
      `accepting untested shapes is only for IPV6_SET, not "${entry.name}"`,
    );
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
  // DDNS_SET is only ever the off body. Anything else would make the Deco call an outside
  // provider with credentials (TP-Link mode: the TP-Link cloud): refused whatever the caller allows.
  if (entry.name === "DDNS_SET" && !isDdnsOffParams(input.params)) {
    throw new GateRefusedError(
      "bad_spec",
      `"${entry.name}" body refused: only {"ddns_status":false} (turn DDNS off) is ever sent`,
    );
  }
  // Node writes: each body is one whole template (gate/nodeBody.ts), whatever the caller allows.
  const schedule =
    entry.name === "REBOOT_SCHEDULE_SET" ? classifySchedule(input.params) : undefined;
  // Client writes: each body is one whole template (gate/clientBody.ts).
  const client = entry.name === "CLIENT_LIST_SET" ? classifyClient(input.params) : undefined;
  const clientProblem =
    client?.kind === "refused"
      ? client.why
      : entry.name === "CLIENT_ISOLATION_SET"
        ? isolationProblem(input.params)
        : entry.name === "CLIENT_LIST_REMOVE"
          ? removeProblem(input.params)
          : null;
  if (clientProblem) {
    throw new GateRefusedError("bad_spec", `"${entry.name}" body refused: ${clientProblem}`);
  }
  const nodeProblem =
    entry.name === "NICKNAME_SET"
      ? nicknameProblem(input.params)
      : entry.name === "DEVICE_LIST_REBOOT"
        ? rebootProblem(input.params)
        : schedule?.kind === "refused"
          ? schedule.why
          : null;
  if (nodeProblem) {
    throw new GateRefusedError("bad_spec", `"${entry.name}" body refused: ${nodeProblem}`);
  }
  const unverifiable = entry.grade === "absent" || entry.grade === "rejected";
  if (unverifiable || (entry.grade !== "m4-verified" && !input.allowUnverified)) {
    throw new GateRefusedError(
      "unverified",
      `"${entry.name}" is ${entry.grade}, below m4-verified`,
    );
  }
  if (
    client?.kind === "ok" &&
    !client.shapes.some((s) => CLIENT_SHAPE_GRADES[s] === "m4-verified") &&
    !input.allowUnverified
  ) {
    throw new GateRefusedError(
      "unverified",
      `${entry.name} shape ${client.shapes.join(", ")} is below m4-verified`,
    );
  }
  if (entry.name === "CLIENT_LIST_REMOVE" && !input.allowUnverified) {
    const shape = removeShape(input.params);
    if (CLIENT_REMOVE_GRADES[shape] !== "m4-verified") {
      throw new GateRefusedError("unverified", `${entry.name} shape ${shape} is below m4-verified`);
    }
  }
  if (entry.name === "DEVICE_LIST_REBOOT" && !input.allowUnverified) {
    const why = rebootShapeProblem(input.params);
    if (why) throw new GateRefusedError("unverified", `${entry.name}: ${why}`);
  }
  const word = clientWord(entry.name, input.params);
  if (word && input.confirm !== word) {
    throw new GateRefusedError("unconfirmed", `type the confirmation word "${word}"`);
  }
  if (
    schedule?.kind === "ok" &&
    !possibleScheduleShapes(schedule.shape).some(
      (s) => SCHEDULE_SHAPE_GRADES[s] === "m4-verified",
    ) &&
    !input.allowUnverified
  ) {
    throw new GateRefusedError(
      "unverified",
      `${entry.name} shape ${schedule.shape} is below m4-verified`,
    );
  }
  // The three Advanced WAN writes (checked before the guarded tier, so a body that could never
  // be allowed is refused as such): each body must be one of its whole templates, and every
  // shape has its own grade (gate/wanAdvancedBody.ts, docs/protocol/wan.md sections 2-4).
  const advanced =
    entry.name === "MAC_CLONE_SET"
      ? classifyMacCloneParams(input.params)
      : entry.name === "FIXED_WAN_PORT_SET"
        ? classifyWanPortParams(input.params)
        : entry.name === "VLAN_SET"
          ? classifyVlanParams(input.params)
          : undefined;
  if (advanced) {
    if (advanced.kind === "refused") {
      throw new GateRefusedError("bad_spec", `"${entry.name}" body refused: ${advanced.why}`);
    }
    const weak = advanced.shapes.filter((x) => ADVANCED_SHAPE_GRADES[x] !== "m4-verified");
    if (weak.length > 0 && !input.allowUnverified) {
      throw new GateRefusedError(
        "unverified",
        `${entry.name} shape ${weak.join(", ")} is below m4-verified`,
      );
    }
  }
  // The two LAN writes: each body must be its whole template (gate/lanBody.ts), graded per shape.
  const lan =
    entry.name === "DHCP_SET"
      ? classifyDhcpParams(input.params)
      : entry.name === "LAN_IP_SET"
        ? classifyLanIpParams(input.params)
        : undefined;
  if (lan) {
    if (lan.kind === "refused") {
      throw new GateRefusedError("bad_spec", `"${entry.name}" body refused: ${lan.why}`);
    }
    const weak = lan.shapes.filter((x) => LAN_SHAPE_GRADES[x] !== "m4-verified");
    if (weak.length > 0 && !input.allowUnverified) {
      throw new GateRefusedError(
        "unverified",
        `${entry.name} shape ${weak.join(", ")} is below m4-verified`,
      );
    }
  }
  // ECO Mode, Wi-Fi Schedule, WPS: each body is one whole template, graded per shape.
  const extra = classifyExtra(entry.name, input.params);
  if (extra) {
    if ("refused" in extra) {
      throw new GateRefusedError("bad_spec", `"${entry.name}" body refused: ${extra.refused}`);
    }
    if (extra.weak.length > 0 && !input.allowUnverified) {
      throw new GateRefusedError(
        "unverified",
        `${entry.name} shape ${extra.weak.join(", ")} is below m4-verified`,
      );
    }
  }
  if (
    (entry.guarded || isGuardedOpcode(entry.opcode)) &&
    !(input.enabledGuarded ?? ENABLED_GUARDED).has(entry.opcode)
  ) {
    throw new GateRefusedError("guarded", `"${entry.name}" is in the guarded tier, not enabled`);
  }
  // WIRELESS_SET is one opcode for two risk levels: the body decides. A guest-only partial is a
  // normal write (no typed word, IoT too); a main-network body keeps the guarded word; anything else is refused.
  let normalWifi = false;
  if (entry.name === "WIRELESS_SET") {
    const cls = classifyWirelessParams(input.params);
    if (cls.kind === "refused") {
      throw new GateRefusedError("bad_spec", `"${entry.name}" body refused: ${cls.why}`);
    }
    normalWifi = cls.kind !== "main";
    // Each shape has its own grade, whatever the opcode's grade says.
    const weak =
      cls.kind === "main"
        ? []
        : cls.shapes.filter((x) => WIRELESS_SHAPE_GRADES[x] !== "m4-verified");
    if (weak.length > 0 && !input.allowUnverified) {
      throw new GateRefusedError(
        "unverified",
        `WIRELESS_SET shape ${weak.join(", ")} is below m4-verified`,
      );
    }
  }
  // IPV4_SET: the body decides, and every shape has its own grade.
  if (entry.name === "IPV4_SET") {
    const cls = classifyIpv4Params(input.params);
    if (cls.kind === "refused") {
      throw new GateRefusedError("bad_spec", `"${entry.name}" body refused: ${cls.why}`);
    }
    const weak = weakIpv4Shapes(cls.shapes);
    if (weak.length > 0 && !input.allowUnverified) {
      throw new GateRefusedError(
        "unverified",
        `IPV4_SET shape ${weak.join(", ")} is below m4-verified`,
      );
    }
  }
  // IPV6_SET is m4-verified for some shapes only (gate/ipv6Body.ts).
  if (entry.name === "IPV6_SET") {
    // A body the app could never send is refused whatever the caller allows.
    const outside = ipv6ApkProblem(input.params);
    if (outside) {
      throw new GateRefusedError("bad_spec", `"${entry.name}" body refused: ${outside}`);
    }
    const weak = weakIpv6Shapes(input.params);
    // The user accepted untested settings for this change, and typed the word.
    const accepted = input.acceptUnverifiedShapes === true && input.confirm === entry.confirmWord;
    if (weak.length > 0 && !input.allowUnverified && !accepted) {
      throw new GateRefusedError(
        "unverified",
        `IPV6_SET shape ${weak.join(", ")} is below m4-verified`,
      );
    }
  }
  // Enabled guarded writes (and any write with a confirmWord) need the typed word, every call. No word on
  // the entry means nothing can satisfy it: refused.
  if (
    !normalWifi &&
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
