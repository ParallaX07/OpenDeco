// IPv4 service: the status and settings view, and the writes (Ignore Ping from
// WAN, the Internet Settings form). Reads go through the read layer; every write
// goes through the gate with the registry's typed word and automatic rollback
// (Keep Changes / Revert). The PPPoE password is never read into a view and
// never sent: the field is write-only and its change is refused (planSettings).

import { NOT_VERIFIED_HINT } from "../../../shared/schemas/hints.ts";
import {
  ipv4ReadSchema,
  type Ipv4SaveRequest,
  type Ipv4View,
} from "../../../shared/schemas/ipv4.ts";
import { ipv6ReadSchema } from "../../../shared/schemas/ipv6.ts";
import { ENABLED_GUARDED } from "../../deco/denylist.ts";
import type { WriteBody } from "../../deco/port.ts";
import { getEntry } from "../../deco/registry.ts";
import type { Gate, WriteSpec } from "../../gate/jobs.ts";
import { IPV4_SHAPE_GRADES, type Ipv4Shape } from "../../gate/ipv4Body.ts";
import { GateRefusedError } from "../../gate/policy.ts";
import { decodeText } from "../decode.ts";
import { readMeta, tryGet, type Reads } from "../reads.ts";
import { refuse, registerReadSecrets, versionOf, type Started } from "../ipv6/ipv6.ts";
import { pingBody, planSettings, restorePing, settingsFromRead } from "./body.ts";

const nonEmpty = (v: string | undefined) => (v ? v : null);

// Why a write would be refused right now, for the screen. The gate decides; this
// only tells the user before they type the confirmation word.
// Per screen: the grade is per body shape, so Ignore Ping and the Internet Settings form differ.
function writeState(type: string | undefined): Ipv4View["writable"] {
  const entry = getEntry("IPV4_SET");
  const off =
    entry?.grade !== "m4-verified"
      ? NOT_VERIFIED_HINT
      : !ENABLED_GUARDED.has(entry.opcode)
        ? "IPv4 writes are not enabled yet (guarded, needs an amendment)"
        : null;
  const screen = (shapes: Ipv4Shape[]) => {
    const reason =
      off ??
      (shapes.every((s) => IPV4_SHAPE_GRADES[s] === "m4-verified") ? null : NOT_VERIFIED_HINT);
    return { ok: reason === null, reason };
  };
  // The form's own shapes depend on the type being edited: PPPoE and Manual DNS are
  // verified, the other types are not. The MTU Size field is graded apart (a PPPoE body
  // always carries it, so it counts only when the value changes).
  const own: Ipv4Shape[] =
    type === "pppoe"
      ? ["type-pppoe", "dns"]
      : type === "static_ip"
        ? ["type-static", "static-address", "dns"]
        : ["type-dynamic", "dns"];
  return { ping: screen(["ping"]), settings: screen(own), mtu: screen(["mtu"]) };
}

export async function loadIpv4(reads: Reads): Promise<Ipv4View> {
  const [r, v6] = await Promise.all([reads.get("IPV4_GET"), tryGet(reads, "IPV6_GET")]);
  const read = ipv4ReadSchema.parse(r.value);
  const wan = read.wan;
  const { settings, note } = settingsFromRead(read);
  const ignorePing = typeof wan?.enable_ping === "boolean" ? wan.enable_ping : null;
  if (v6) registerReadSecrets(v6.value);
  const v6read = v6 ? ipv6ReadSchema.safeParse(v6.value) : undefined;
  return {
    ...readMeta([r, v6]),
    writable: writeState(wan?.dial_type),
    ignorePing,
    status: {
      connectionType: wan?.dial_type ?? null,
      ip: nonEmpty(wan?.ip_info?.ip),
      mask: nonEmpty(wan?.ip_info?.mask),
      gateway: nonEmpty(wan?.ip_info?.gateway),
      dns1: nonEmpty(wan?.ip_info?.dns1),
      dns2: nonEmpty(wan?.ip_info?.dns2),
    },
    settings,
    settingsNote: note,
    pppoeService:
      wan?.dial_type === "pppoe" && wan.service_info?.enable !== undefined
        ? {
            enabled: wan.service_info.enable,
            serviceName: decodeText(wan.service_info.service_name),
            concentratorName: decodeText(wan.service_info.server_name),
          }
        : null,
    ipv6FollowsAccount:
      v6read?.success === true &&
      v6read.data.enable_ipv6 &&
      v6read.data.wan?.enable_share_ipv4 === true,
    // Only what the forms edit: the ISP-assigned values change on their own.
    version: versionOf({ ignorePing, settings }),
  };
}

type Deps = { reads: Reads; gate: Pick<Gate, "submit"> };

// A gate refusal before anything was queued, in words the screen can show.
function refusal(err: unknown): Started {
  if (!(err instanceof GateRefusedError)) throw err;
  const text: Partial<Record<GateRefusedError["reason"], string>> = {
    unverified: `${NOT_VERIFIED_HINT}: ${err.message}`,
    guarded: "IPv4 writes are not enabled yet (guarded, needs an amendment).",
  };
  return refuse(
    err.reason === "unconfirmed" ? "invalid" : "conflict",
    text[err.reason] ?? err.message,
    err.reason,
  );
}

// `writeBack` is for live scripts: it sends the current values again (no route passes it).
export async function saveIpv4(
  { reads, gate }: Deps,
  req: Ipv4SaveRequest,
  opts: { writeBack?: boolean } = {},
): Promise<Started> {
  // The server's own raw read is the base, never anything the client sent.
  const raw = (await reads.get("IPV4_GET")).value;
  const read = ipv4ReadSchema.parse(raw);
  const ignorePing = typeof read.wan?.enable_ping === "boolean" ? read.wan.enable_ping : null;
  const shown = settingsFromRead(read).settings;
  if (versionOf({ ignorePing, settings: shown }) !== req.version) {
    return refuse(
      "conflict",
      "The IPv4 settings changed since you opened them. Reload and retry.",
      "stale",
    );
  }

  let body: WriteBody;
  let paths: string[];
  let restore: (snapshot: unknown) => WriteBody;
  let newKeys: boolean;
  let before: Record<string, unknown>;
  if (req.kind === "ping") {
    if (ignorePing === null)
      return refuse("invalid", "The Deco did not report Ignore Ping from WAN", "unsupported");
    if (req.ignorePing === ignorePing && !opts.writeBack) {
      return refuse("invalid", "Nothing changed", "unchanged");
    }
    body = pingBody(req.ignorePing);
    paths = ["wan.enable_ping"];
    restore = restorePing;
    newKeys = false;
    before = { "wan.enable_ping": ignorePing };
  } else {
    const plan = planSettings(req.settings, read, opts);
    if (!plan.ok) return refuse("invalid", plan.why, plan.reason ?? "unsupported");
    ({ body, paths, restore, newKeys, before } = plan);
  }
  const spec: WriteSpec = {
    area: "wan",
    write: "IPV4_SET",
    read: "IPV4_GET",
    body,
    paths,
    disruptive: true,
    confirm: req.confirm,
    restore,
    allowNewKeys: newKeys,
    expectedPaths: { read: "IPV4_GET", values: before },
  };
  try {
    const s = gate.submit(spec);
    const finished = s.finished
      .then((job) => [job])
      .finally(() => reads.invalidate("IPV4_GET", "INTERNET_GET", "IPV6_GET"));
    return { ok: true, jobId: s.jobId, jobIds: [s.jobId], warning: null, finished };
  } catch (err) {
    return refusal(err);
  }
}
