// Advanced -> MAC Clone, WAN Port, IPTV/VLAN: their views and writes. Every write
// goes through the gate (typed word, snapshot, read-back, Keep Changes / Revert)
// and is refused as "Not verified on this Deco yet" until its shape is promoted
// (docs/protocol/wan.md sections 2-4: app-derived (3.10.795), never run on any
// Deco). Only values the Deco reports are shown; bodies come from advancedBody.ts.

import { NOT_VERIFIED_HINT } from "../../../shared/schemas/hints.ts";
import {
  iptvReadSchema,
  vlanReadSchema,
  type IptvSaveRequest,
  type IptvView,
} from "../../../shared/schemas/iptv.ts";
import {
  macCloneClientsSchema,
  macCloneReadSchema,
  normalizeMac,
  type MacCloneSaveRequest,
  type MacCloneView,
} from "../../../shared/schemas/macClone.ts";
import {
  wanPortReadSchema,
  type WanPortSaveRequest,
  type WanPortView,
} from "../../../shared/schemas/wanPort.ts";
import { ENABLED_GUARDED } from "../../deco/denylist.ts";
import { getEntry } from "../../deco/registry.ts";
import type { Gate, WriteSpec } from "../../gate/jobs.ts";
import { GateRefusedError } from "../../gate/policy.ts";
import { getPath, pickPaths } from "../../gate/verify.ts";
import { decodeText } from "../decode.ts";
import { refuse, versionOf, type Started } from "../ipv6/ipv6.ts";
import { readMeta, tryGet, type Reads } from "../reads.ts";
import {
  macCloneBody,
  macClonePaths,
  restoreMacClone,
  restoreVlan,
  restoreWanPort,
  vlanOffBody,
  vlanOffPaths,
  wanPortBody,
  wanPortPaths,
} from "./advancedBody.ts";

type Writable = { ok: boolean; reason: string | null };
type Deps = { reads: Reads; gate: Pick<Gate, "submit"> };

// Why a write would be refused right now, for the screen. The gate decides; this
// only tells the user before they type the confirmation word.
function writeState(write: string): Writable {
  const entry = getEntry(write);
  if (entry?.grade !== "m4-verified") return { ok: false, reason: NOT_VERIFIED_HINT };
  if (!ENABLED_GUARDED.has(entry.opcode)) {
    return { ok: false, reason: "These writes are not enabled yet (guarded, needs an amendment)" };
  }
  return { ok: true, reason: null };
}

// A gate refusal before anything was queued, in words the screen can show.
function refusal(err: unknown): Started {
  if (!(err instanceof GateRefusedError)) throw err;
  const text: Partial<Record<GateRefusedError["reason"], string>> = {
    unverified: `${NOT_VERIFIED_HINT}: ${err.message}`,
    guarded: `${NOT_VERIFIED_HINT}: this write is guarded and not enabled yet.`,
  };
  return refuse(
    err.reason === "unconfirmed" ? "invalid" : "conflict",
    text[err.reason] ?? err.message,
    err.reason,
  );
}

function start(deps: Deps, spec: WriteSpec, invalidate: string[]): Started {
  try {
    const s = deps.gate.submit(spec);
    const finished = s.finished
      .then((job) => [job])
      .finally(() => deps.reads.invalidate(...invalidate));
    return { ok: true, jobId: s.jobId, jobIds: [s.jobId], warning: null, finished };
  } catch (err) {
    return refusal(err);
  }
}

const stale = (what: string) =>
  refuse("conflict", `${what} changed since you opened it. Reload and retry.`, "stale");

const text = (v: string | number | undefined) => (v === undefined ? null : String(v));

export async function loadMacClone(reads: Reads): Promise<MacCloneView> {
  const [r, list] = await Promise.all([
    reads.get("MAC_CLONE_GET"),
    tryGet(reads, "MAC_CLONE_CLIENT_LIST_GET"),
  ]);
  const clients = list ? macCloneClientsSchema.safeParse(list.value) : undefined;
  const v = macCloneReadSchema.parse(r.value);
  return {
    ...readMeta([r, list]),
    enabled: v.enable,
    cloneMode: v.clone_mode ?? null,
    mac: v.mac ?? null,
    devices: clients?.success
      ? clients.data.client_list.map((c) => ({ mac: c.mac, name: decodeText(c.name) }))
      : null,
    writable: writeState("MAC_CLONE_SET"),
    version: versionOf(r.value),
  };
}

export async function saveMacClone(deps: Deps, req: MacCloneSaveRequest): Promise<Started> {
  // The server's own raw read is the base, never anything the client sent.
  const raw = (await deps.reads.get("MAC_CLONE_GET")).value;
  if (versionOf(raw) !== req.version) return stale("MAC Clone");
  const read = macCloneReadSchema.parse(raw);
  const s = req.settings;
  if (s.enable && s.cloneMode === "connected_device") {
    const list = await tryGet(deps.reads, "MAC_CLONE_CLIENT_LIST_GET");
    const clients = list ? macCloneClientsSchema.safeParse(list.value) : undefined;
    if (!clients?.success) {
      return refuse("invalid", "The list of connected devices could not be read", "unsupported");
    }
    const mac = normalizeMac(s.mac);
    if (!clients.data.client_list.some((c) => normalizeMac(c.mac) === mac)) {
      return refuse("invalid", "That device is not in the Deco's list of devices", "unsupported");
    }
  }
  const built = macCloneBody(s);
  if ("why" in built) return refuse("invalid", built.why, "unsupported");
  const paths = macClonePaths(s, read);
  // The read the form was built on must still hold when the gate reads it.
  const held = pickPaths(read, ["enable", "clone_mode", "mac"]);
  return start(
    deps,
    {
      area: "mac-clone",
      write: "MAC_CLONE_SET",
      read: "MAC_CLONE_GET",
      body: built.body,
      paths,
      disruptive: true,
      confirm: req.confirm,
      restore: restoreMacClone,
      allowNewKeys: paths.some((p) => getPath(read, p) === undefined),
      expectedPaths: {
        read: "MAC_CLONE_GET",
        values: Object.fromEntries(Object.entries(held).filter(([, v]) => v !== undefined)),
      },
    },
    ["MAC_CLONE_GET", "IPV4_GET", "INTERNET_GET"],
  );
}

export async function loadWanPort(reads: Reads): Promise<WanPortView> {
  const r = await reads.get("FIXED_WAN_PORT_GET");
  const v = wanPortReadSchema.parse(r.value);
  return {
    ...readMeta([r]),
    mode: v.type ?? null,
    fixedPort: v.fixed_wan_port ?? null,
    linkedPort: v.linked_port ?? null,
    ports: (v.port_list ?? []).map((p) => ({
      port: p.port,
      isIptv: p.is_iptv === true,
      speedMbps: p.ethernet_physical_speed ?? null,
    })),
    writable: writeState("FIXED_WAN_PORT_SET"),
    version: versionOf(r.value),
  };
}

export async function saveWanPort(deps: Deps, req: WanPortSaveRequest): Promise<Started> {
  const raw = (await deps.reads.get("FIXED_WAN_PORT_GET")).value;
  if (versionOf(raw) !== req.version) return stale("WAN Port");
  const read = wanPortReadSchema.parse(raw);
  if (req.mode === "fixed") {
    // Pinning any port but the linked one would make the Deco treat the modem's port as LAN.
    if (typeof read.linked_port !== "number" || read.linked_port < 0) {
      return refuse("invalid", "The Deco reports no linked WAN port", "unsupported");
    }
    if (req.port !== read.linked_port) {
      return refuse(
        "invalid",
        `Only the linked port (${read.linked_port}) can be fixed: another port would cut the internet`,
        "unsupported",
      );
    }
  }
  if (typeof read.type !== "string") {
    return refuse("invalid", "The Deco did not report the WAN port mode", "unsupported");
  }
  const body = wanPortBody(req.mode, req.port);
  const paths = wanPortPaths(req.mode);
  return start(
    deps,
    {
      area: "wan-port",
      write: "FIXED_WAN_PORT_SET",
      read: "FIXED_WAN_PORT_GET",
      body,
      paths,
      disruptive: true,
      confirm: req.confirm,
      restore: restoreWanPort,
      allowNewKeys: paths.some((p) => getPath(read, p) === undefined),
      expectedPaths: {
        read: "FIXED_WAN_PORT_GET",
        values: {
          type: read.type,
          ...(read.linked_port !== undefined && { linked_port: read.linked_port }),
          ...(read.fixed_wan_port !== undefined && { fixed_wan_port: read.fixed_wan_port }),
        },
      },
    },
    ["FIXED_WAN_PORT_GET", "IPV4_GET", "INTERNET_GET"],
  );
}

export async function loadIptv(reads: Reads): Promise<IptvView> {
  const [r, vlan] = await Promise.all([reads.get("IPTV_GET"), tryGet(reads, "VLAN_GET")]);
  const v = iptvReadSchema.parse(r.value);
  const net = vlan ? vlanReadSchema.safeParse(vlan.value) : undefined;
  const nv = net?.success ? net.data.vlan : undefined;
  return {
    ...readMeta([r, vlan]),
    iptvEnabled: v.enable ?? null,
    mode: v.type ?? null,
    vlanId: text(v.vlan_id),
    vlanPriority: text(v.vlan_priority),
    portMode: v.iptv_port?.port_mode ?? null,
    vlanEnabled: nv?.enable ?? null,
    vlanSupported: nv?.support_tag_802_1q ?? null,
    vlanIptvEnabled: nv?.iptv_enable ?? null,
    profile: decodeText(nv?.isp_name) || null,
    iptvMode: nv?.iptv_mode ?? null,
    internetVlanId: text(nv?.id),
    internetVlanPriority: text(nv?.priority),
    iptvVlanId: text(nv?.iptv_id),
    iptvVlanPriority: text(nv?.iptv_priority),
    canWriteOff: vlan != null && vlanOffBody(vlan.value) !== null,
    writable: writeState("VLAN_SET"),
    version: versionOf(vlan?.value ?? null),
  };
}

// ceiling: only the app's off body (also the write-back of the current off state)
// is sent; see shared/schemas/iptv.ts.
export async function saveIptv(deps: Deps, req: IptvSaveRequest): Promise<Started> {
  const raw = (await deps.reads.get("VLAN_GET")).value;
  if (versionOf(raw) !== req.version) return stale("IPTV/VLAN");
  const body = vlanOffBody(raw);
  if (!body) return refuse("invalid", "The Deco did not report the VLAN settings", "unsupported");
  const paths = vlanOffPaths(raw);
  const held = pickPaths(raw, [
    "vlan.enable",
    "vlan.iptv_enable",
    "vlan.support_tag_802_1q",
    "vlan.iptv_port",
  ]);
  // The off body drops `iptv_port`: the read-back must still show the snapshot's.
  const expected: Record<string, unknown> = { "vlan.enable": false, "vlan.iptv_enable": false };
  if (paths.includes("vlan.iptv_port")) expected["vlan.iptv_port"] = held["vlan.iptv_port"];
  return start(
    deps,
    {
      area: "iptv",
      write: "VLAN_SET",
      read: "VLAN_GET",
      body,
      paths,
      expected,
      disruptive: true,
      confirm: req.confirm,
      restore: restoreVlan,
      expectedPaths: {
        read: "VLAN_GET",
        values: Object.fromEntries(Object.entries(held).filter(([, v]) => v !== undefined)),
      },
      failureNote:
        "The IPTV port map may have been dropped; set IPTV/VLAN back in the Deco app (More, Advanced, IPTV/VLAN)",
    },
    ["VLAN_GET", "IPTV_GET", "IPV4_GET", "INTERNET_GET"],
  );
}
