// UPNP and SIP ALG (one `enable` key each) and DDNS (read, and turn off). Docs:
// docs/protocol/lan.md sections 2-4. One gate job each, read back on the same read.

import {
  DDNS_PROVIDER_LABELS,
  ddnsReadSchema,
  enableReadSchema,
  type DdnsView,
  type SwitchView,
} from "../../../shared/schemas/nat.ts";
import { refuse, type Started } from "../ipv6/ipv6.ts";
import { readMeta, type Reads } from "../reads.ts";
import { ddnsOffBody, enableBody } from "./body.ts";
import { preflight, start, writeState, type Deps } from "./common.ts";

export type SwitchKind = "upnp" | "sip-alg";
const KINDS = {
  upnp: { read: "UPNP_GET", write: "UPNP_SET", label: "UPNP" },
  "sip-alg": { read: "SIP_ALG_GET", write: "SIP_ALG_SET", label: "SIP ALG" },
} as const;

export async function loadSwitch(reads: Reads, kind: SwitchKind): Promise<SwitchView> {
  const k = KINDS[kind];
  const r = await reads.get(k.read);
  return {
    ...readMeta([r]),
    enabled: enableReadSchema.parse(r.value).enable,
    writable: writeState(k.write),
  };
}

// `writeBack` is for live scripts: it sends the current value again (no route passes it).
export async function saveSwitch(
  deps: Deps,
  kind: SwitchKind,
  enable: boolean,
  opts: { writeBack?: boolean } = {},
): Promise<Started> {
  const k = KINDS[kind];
  const off = preflight(deps, "nat");
  if (off) return off;
  deps.reads.invalidate(k.read);
  const current = enableReadSchema.parse((await deps.reads.get(k.read)).value).enable;
  if (current === enable && !opts.writeBack) {
    return refuse("invalid", `${k.label} is already ${enable ? "on" : "off"}.`, "unchanged");
  }
  return start(
    deps,
    {
      area: "nat",
      write: k.write,
      read: k.read,
      body: enableBody(enable),
      paths: ["enable"],
      expectedPaths: { read: k.read, values: { enable: current } },
      // Puts the snapshot's value back.
      restore: (snap) => enableBody((snap as { enable: boolean }).enable),
    },
    [k.read],
  );
}

export async function loadDdns(reads: Reads): Promise<DdnsView> {
  const r = await reads.get("DDNS_GET");
  const v = ddnsReadSchema.parse(r.value);
  const info = v.ddns_info;
  // Provider, domain and status only: the account in ddns_info is never copied out.
  return {
    ...readMeta([r]),
    enabled: v.ddns_enable === true,
    provider: info?.mode ? (DDNS_PROVIDER_LABELS[info.mode] ?? info.mode) : null,
    domain: info?.domain_name || null,
    status: info?.connection_status ?? null,
    writable: writeState("DDNS_SET"),
  };
}

// Turn DDNS off: the only DDNS write there is. It cannot be undone from here (turning it on
// needs the provider and its account), so the gate treats it as a write with no restore.
export async function turnDdnsOff(deps: Deps): Promise<Started> {
  const off = preflight(deps, "ddns");
  if (off) return off;
  deps.reads.invalidate("DDNS_GET");
  const v = ddnsReadSchema.parse((await deps.reads.get("DDNS_GET")).value);
  if (v.ddns_enable !== true) return refuse("invalid", "DDNS is already off.", "unchanged");
  return start(
    deps,
    {
      area: "ddns",
      write: "DDNS_SET",
      read: "DDNS_GET",
      body: ddnsOffBody(),
      // The read calls the switch `ddns_enable`; the write calls it `ddns_status`.
      paths: ["ddns_enable"],
      expected: { ddns_enable: false },
      expectedPaths: { read: "DDNS_GET", values: { ddns_enable: true } },
      disruptive: true,
      failureNote: "DDNS may still be on: check it in the Deco app (More, Advanced, DDNS)",
    },
    ["DDNS_GET"],
  );
}
