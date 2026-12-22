// QoS bandwidth (docs/protocol/qos.md): one gate job, watched, with the old values sent back on a
// failed check or no answer. Device priority is a client write (features/clients/settings.ts).

import {
  bandwidthIsSet,
  bandwidthReadSchema,
  QOS_KBPS_PER_MBPS,
  type BandwidthRead,
  type BandwidthRequest,
  type QosView,
} from "../../../shared/schemas/qos.ts";
import { clientListResultSchema } from "../../../shared/schemas/routerReads.ts";
import type { WriteBody } from "../../deco/port.ts";
import type { Gate } from "../../gate/jobs.ts";
import { QOS_ON_UNSET, QOS_SWITCH_UNTESTED } from "../../gate/qosBody.ts";
import { sameValue } from "../../gate/verify.ts";
import { decodeText } from "../decode.ts";
import { fromGate, refuse, type Started } from "../ipv6/ipv6.ts";
import { writeState } from "../lan/common.ts";
import { readMeta, tryGet, type Reads } from "../reads.ts";

export type Deps = {
  reads: Reads;
  gate: Pick<Gate, "submit"> & Partial<Pick<Gate, "preflight">>;
  // Below m4-verified: only the live script, with explicit approval, sets this.
  verifiedShapes?: boolean;
};

type Rates = { enable: boolean; up: number; down: number };

// The app sends the whole object with bandwidth_mode "custom" added; the fields it leaves out of
// a change (network_services) are left out here too.
export const buildBandwidth = (read: BandwidthRead, v: Rates): WriteBody => ({
  operation: "set",
  params: {
    enable: v.enable,
    has_set_bandwidth: true,
    bandwidth_mode: "custom",
    upstream_bandwidth: v.up,
    downstream_bandwidth: v.down,
    upstream_bandwidth_max: read.upstream_bandwidth_max,
    downstream_bandwidth_max: read.downstream_bandwidth_max,
  },
});

export async function loadQos(reads: Reads): Promise<QosView> {
  const [bw, list] = await Promise.all([
    reads.get("BANDWIDTH_GET"),
    tryGet(reads, "CLIENT_LIST_GET"),
  ]);
  const read = bandwidthReadSchema.safeParse(bw.value);
  const clients = list ? clientListResultSchema.safeParse(list.value) : undefined;
  const set = read.success && bandwidthIsSet(read.data);
  const mbps = (kbps: number) => Math.round((kbps / QOS_KBPS_PER_MBPS) * 100) / 100;
  return {
    ...readMeta([bw, ...(list ? [list] : [])]),
    bandwidth: read.success
      ? {
          enabled: read.data.enable,
          downMbps: set ? mbps(read.data.downstream_bandwidth) : null,
          upMbps: set ? mbps(read.data.upstream_bandwidth) : null,
          maxDownMbps: mbps(read.data.downstream_bandwidth_max),
          maxUpMbps: mbps(read.data.upstream_bandwidth_max),
        }
      : null,
    writable: writeState("BANDWIDTH_SET"),
    devices: (clients?.success ? clients.data.client_list : [])
      .filter((c) => c.enable_priority === true)
      .map((c) => ({
        mac: c.mac,
        name: decodeText(c.name) || c.mac,
        remainTime: c.remain_time ?? null,
      })),
    countMax: (clients?.success ? clients.data.priority_count_max : undefined) ?? null,
  };
}

export async function setBandwidth(
  deps: Deps,
  req: BandwidthRequest,
  opts: { writeBack?: boolean } = {},
): Promise<Started> {
  if (!deps.verifiedShapes && !writeState("BANDWIDTH_SET").ok) {
    return refuse(
      "conflict",
      "This change is not supported yet: the Deco's format for it is unconfirmed.",
      "unverified",
    );
  }
  try {
    deps.gate.preflight?.("qos");
  } catch (err) {
    return fromGate(err);
  }
  const untested = () =>
    refuse(
      "conflict",
      `${QOS_SWITCH_UNTESTED[0]!.toUpperCase()}${QOS_SWITCH_UNTESTED.slice(1)}.`,
      "unverified_shape",
    );
  if (!deps.verifiedShapes && !req.enable) return untested();
  deps.reads.invalidate("BANDWIDTH_GET");
  const parsed = bandwidthReadSchema.safeParse((await deps.reads.get("BANDWIDTH_GET")).value);
  if (!parsed.success) {
    return refuse("conflict", "The Deco's bandwidth settings were not readable.", "unsupported");
  }
  const read = parsed.data;
  // Switching it off from this state could never be verified on the way back.
  if (read.enable && !bandwidthIsSet(read)) return refuse("conflict", QOS_ON_UNSET, "unsupported");
  if (!deps.verifiedShapes && !read.enable) return untested();
  const given = req.downMbps !== undefined && req.upMbps !== undefined;
  if (!given && !bandwidthIsSet(read)) {
    return refuse("invalid", "Enter the download and upload speed first.", "not_set");
  }
  const next: Rates = {
    enable: req.enable,
    up: given ? Math.round(req.upMbps! * QOS_KBPS_PER_MBPS) : read.upstream_bandwidth,
    down: given ? Math.round(req.downMbps! * QOS_KBPS_PER_MBPS) : read.downstream_bandwidth,
  };
  if (next.up > read.upstream_bandwidth_max || next.down > read.downstream_bandwidth_max) {
    return refuse("invalid", "That is above the most the Deco accepts.", "above_max");
  }
  const now = {
    enable: read.enable,
    upstream_bandwidth: read.upstream_bandwidth,
    downstream_bandwidth: read.downstream_bandwidth,
  };
  const want = {
    enable: next.enable,
    upstream_bandwidth: next.up,
    downstream_bandwidth: next.down,
  };
  if (sameValue(want, now) && !opts.writeBack) {
    return refuse("invalid", "It is already set to that.", "unchanged");
  }
  try {
    const s = deps.gate.submit({
      area: "qos",
      write: "BANDWIDTH_SET",
      read: "BANDWIDTH_GET",
      body: buildBandwidth(read, next),
      paths: Object.keys(want),
      expected: want,
      expectedPaths: { read: "BANDWIDTH_GET", values: now },
      disruptive: true,
      confirm: req.confirm,
      // With rates never set there is nothing to put back but the switch: the Deco's stored
      // placeholder is never written, so the new rates stay, switched off.
      restore: (snap) => {
        const was = bandwidthReadSchema.parse(snap);
        return buildBandwidth(
          was,
          bandwidthIsSet(was)
            ? { enable: was.enable, up: was.upstream_bandwidth, down: was.downstream_bandwidth }
            : { enable: false, up: next.up, down: next.down },
        );
      },
      failureNote: "Check QoS in the Deco app and turn it off if the internet is slow",
    });
    const finished = s.finished
      .then((job) => [job])
      .finally(() => deps.reads.invalidate("BANDWIDTH_GET"));
    return { ok: true, jobId: s.jobId, jobIds: [s.jobId], warning: null, finished };
  } catch (err) {
    return fromGate(err);
  }
}
