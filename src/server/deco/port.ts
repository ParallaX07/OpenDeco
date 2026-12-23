// RouterPort: the only way feature code talks to a Deco. The live adapter sits
// on the one session; the fake Deco (next block) implements the same interface
// behind the same session, so both are interchangeable.
//
// Reads go by registry name. Writes are refused unless the write gate
// (src/server/gate/) calls them: write() needs a GateTicket that only the gate
// mints. On top of that, a write is refused when its grade is below
// m4-verified (unless `allowUnverified`, which only scripts/live/ may pass),
// and when its opcode is guarded and not enabled. The session then re-checks
// all of that and refuses while the firmware is unverified or changed.

import { ipv6ApkProblem } from "../gate/ipv6Body.ts";
import { classifyDhcpParams, classifyLanIpParams } from "../gate/lanBody.ts";
import { isDdnsOffParams } from "../gate/policy.ts";
import { weakShapeProblem } from "../gate/shapeGrades.ts";
import { isStateChecked } from "../gate/stateMark.ts";
import { ENABLED_GUARDED, isGuardedOpcode } from "./denylist.ts";
import { getEntry, type RegistryEntry } from "./registry.ts";
import type { DecoSession, LinkOptions, ReadOptions } from "./session.ts";
import { isGateTicket, type GateTicket } from "./ticket.ts";

export type PortRefusal =
  | "no_gate_ticket"
  | "unknown_name"
  | "wrong_kind"
  | "wrong_area"
  | "unverified"
  | "guarded"
  | "bad_body"
  | "no_state_check";

// The port refused to send. Nothing reached the router.
export class PortRefusedError extends Error {
  override name = "PortRefusedError";
  readonly reason: PortRefusal;
  constructor(reason: PortRefusal, message: string) {
    super(message);
    this.reason = reason;
  }
}

// The router's write envelope: a body without it answers "invalid args".
export type WriteBody = { operation: string; params: Record<string, unknown> };

export type WriteOptions = {
  ticket: GateTicket;
  // Lets a write below m4-verified through. Only scripts/live/ may pass it,
  // with the user present. It never lifts the denylist or the guarded tier.
  allowUnverified?: boolean;
  // IPV6_SET only (the gate passes it for a job whose user accepted untested settings,
  // amendment 2026-12-20): lifts the per-shape grade, never the entry grade. Refused on
  // any other write.
  acceptUnverifiedShapes?: boolean;
} & LinkOptions;

export interface RouterPort {
  // The `result` of a read, parsed with the registry's schema when it has one.
  read(name: string, opts?: ReadOptions): Promise<unknown>;
  write(name: string, body: WriteBody, opts: WriteOptions): Promise<unknown>;
}

function lookup(name: string, kind: RegistryEntry["kind"]): RegistryEntry {
  const entry = getEntry(name);
  if (!entry) throw new PortRefusedError("unknown_name", `"${name}" is not in the registry`);
  if (entry.kind !== kind) {
    throw new PortRefusedError("wrong_kind", `"${name}" is a ${entry.kind}, not a ${kind}`);
  }
  return entry;
}

export function createLivePort(
  session: Pick<DecoSession, "read" | "write">,
  // Tests only: the guarded opcodes treated as enabled, instead of ENABLED_GUARDED.
  enabledGuarded: ReadonlySet<number> = ENABLED_GUARDED,
): RouterPort {
  return {
    async read(name, opts) {
      const entry = lookup(name, "read");
      const proven = entry.grade === "m4-read" || entry.grade === "m4-verified";
      if (entry.userAction && !proven && !opts?.allowUnverified) {
        throw new PortRefusedError("unverified", `"${name}" is ${entry.grade}, below m4-read`);
      }
      const reply = await session.read(entry.opcode, opts);
      return entry.bodySchema ? entry.bodySchema.parse(reply.result) : reply.result;
    },

    async write(name, body, opts) {
      if (!isGateTicket(opts?.ticket)) {
        throw new PortRefusedError("no_gate_ticket", "writes go through the write gate only");
      }
      const entry = lookup(name, "write");
      if (opts.ticket.area !== entry.area) {
        throw new PortRefusedError(
          "wrong_area",
          `the ticket is for "${opts.ticket.area}", "${name}" is in "${entry.area}"`,
        );
      }
      const unverifiable = entry.grade === "absent" || entry.grade === "rejected";
      if (unverifiable || (entry.grade !== "m4-verified" && !opts.allowUnverified)) {
        throw new PortRefusedError("unverified", `"${name}" is ${entry.grade}, below m4-verified`);
      }
      if ((entry.guarded || isGuardedOpcode(entry.opcode)) && !enabledGuarded.has(entry.opcode)) {
        throw new PortRefusedError("guarded", `"${name}" is in the guarded tier and not enabled`);
      }
      const params: unknown = body?.params;
      // Opcodes whose grade is per body shape: a weak shape is refused whatever
      // the entry's grade, unless the caller passes allowUnverified.
      if (opts.acceptUnverifiedShapes && name !== "IPV6_SET") {
        throw new PortRefusedError("unverified", `accepting untested shapes is not for "${name}"`);
      }
      // An IPV6_SET body the app could never send: refused whatever the caller allows.
      const outside = name === "IPV6_SET" ? ipv6ApkProblem(params) : null;
      if (outside) throw new PortRefusedError("bad_body", `${name} body refused: ${outside}`);
      // DDNS_SET: only the off body, whatever the caller allows (a provider body would make the
      // Deco contact TP-Link or a third party with an account).
      if (name === "DDNS_SET" && !isDdnsOffParams(params)) {
        throw new PortRefusedError("bad_body", 'DDNS_SET body refused: only {"ddns_status":false}');
      }
      // DHCP_SET / LAN_IP_SET: only their whole templates (no lease_time, no extra keys).
      const lan =
        name === "DHCP_SET"
          ? classifyDhcpParams(params)
          : name === "LAN_IP_SET"
            ? classifyLanIpParams(params)
            : undefined;
      if (lan?.kind === "refused") {
        throw new PortRefusedError("bad_body", `${name} body refused: ${lan.why}`);
      }
      const lifted = opts.allowUnverified || opts.acceptUnverifiedShapes === true;
      const weak = lifted ? null : weakShapeProblem(name, params);
      if (weak) throw new PortRefusedError("unverified", weak);
      if (
        typeof body?.operation !== "string" ||
        typeof params !== "object" ||
        params === null ||
        Array.isArray(params)
      ) {
        throw new PortRefusedError("bad_body", 'a write body is {"operation", "params"}');
      }
      if (entry.noBody && (body.operation !== "" || Object.keys(body.params).length > 0)) {
        throw new PortRefusedError("bad_body", `${name} takes no body`);
      }
      // IPV4_SET: only the params the gate checked against the Deco's fresh read
      // (checkIpv4State), whatever the caller allows: a changed MTU or connection type
      // does not show in the body.
      if (entry.opcode === getEntry("IPV4_SET")?.opcode && !isStateChecked(opts.ticket, params)) {
        throw new PortRefusedError("no_state_check", `${name} skipped the gate's state check`);
      }
      const reply = await session.write(entry.opcode, body, opts.ticket, {
        existingLinkOnly: opts.existingLinkOnly,
      });
      return reply.result;
    },
  };
}
