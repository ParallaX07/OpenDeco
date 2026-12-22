// Turns what the check runner gathered (the Deco's reads and the panel host's
// probes) into the evidence list: one DiagCheck per thing looked at. Pure: no
// network, no clock. The decision table (decisionTable.ts) reads these checks.
// Field meanings and the app's titles: docs/protocol/diagnostics.md 1.

import { z } from "zod";
import { ipv4ToInt } from "../../../shared/ipv4.ts";
import type { deviceListResultSchema } from "../../../shared/schemas/deviceList.ts";
import type { CheckStatus, DiagCheck, DiagLayer } from "../../../shared/schemas/diagnostics.ts";
import type { ipv6ReadSchema } from "../../../shared/schemas/ipv6.ts";
import type {
  deviceSignalLevelListResultSchema,
  internetResultSchema,
  ipv4ResultSchema,
} from "../../../shared/schemas/routerReads.ts";
import type { wanPortReadSchema } from "../../../shared/schemas/wanPort.ts";
import { nodeName } from "../decode.ts";
import { limits } from "../../limits.ts";
import type { HostNet } from "../../gate/lanBody.ts";
import { PEER_TYPES } from "../connectivity/connectivity.ts";
import type { DnsLookup, PingStats, TracepathResult } from "../connectivity/connectivity.ts";
import type { OnuEvidence } from "./onu/service.ts";
import {
  NODE_CAUSES,
  pppoeErrorText,
  PPPOE_BAD_CREDENTIALS,
  PPPOE_NO_REPLY,
  PPPOE_NO_REPLY_MSG,
} from "./appWording.ts";

export type RouterFacts = {
  internet: z.infer<typeof internetResultSchema> | null;
  ipv4: z.infer<typeof ipv4ResultSchema> | null;
  ipv6: z.infer<typeof ipv6ReadSchema> | null;
  devices: z.infer<typeof deviceListResultSchema> | null;
  signals: z.infer<typeof deviceSignalLevelListResultSchema> | null;
  wanPort: z.infer<typeof wanPortReadSchema> | null;
  // At least one read was made in this run (the TMP link works), only older ones, or none.
  link: "fresh" | "stale" | "down";
  // Set when some reads are from before this run: the same facts with those filled in,
  // shown as an older reading and never judged. The fields above hold this run's reads only.
  older?: { facts: RouterFacts; ageMs: number };
};

// A ping that was not run (no address to ping) is null.
export type PingFact = { target: string; stats: PingStats | null };

export type HostFacts = {
  nets: HostNet[];
  decoIp: string | null;
  decoPing: PingFact | null;
  // The ISP gateway the Deco reports (the PPPoE peer on PPPoE).
  gatewayPing: PingFact | null;
  publicV4: PingFact[];
  publicV6: PingFact[];
  trace: { target: string; result: TracepathResult } | null;
  pmtu: { target: string; payload: number; stats: PingStats } | null;
  dns: {
    name: string;
    deco: DnsLookup | null;
    direct: { server: string; result: DnsLookup } | null;
    isp: { server: string; result: DnsLookup } | null;
  };
};

// onu: a recent ONU status reading (opt-in, on-link only); absent = no ONU evidence at all.
export type Inputs = { router: RouterFacts; host: HostFacts; onu?: OnuEvidence | null };

type OkStats = Extract<PingStats, { status: "ok" }>;
const isOk = (s: PingStats | null | undefined): s is OkStats => s?.status === "ok";
const answered = (s: PingStats | null | undefined): s is OkStats => isOk(s) && s.received > 0;
const round = (n: number) => Math.round(n * 10) / 10;
const ms = (n: number | null) => (n === null ? "n/a" : `${round(n)} ms`);

function pingText(f: PingFact): string {
  const s = f.stats;
  if (!s) return `${f.target}: not run`;
  if (s.status === "unavailable") return `${f.target}: this host cannot ping`;
  if (s.noRoute) return `${f.target}: no route from this host`;
  if (s.received === 0) return `${f.target}: no reply (${s.sent} sent)`;
  return `${f.target}: ${ms(s.rttAvgMs)} average, ${s.lossPct}% loss`;
}

function judgePing(s: PingStats | null): CheckStatus {
  if (!s) return "unknown";
  if (s.status === "unavailable") return "unavailable";
  if (s.received === 0) return "fail";
  return s.lossPct >= limits.diagLossWarnPct ||
    (s.rttAvgMs !== null && s.rttAvgMs >= limits.diagRttWarnMs)
    ? "warn"
    : "pass";
}

const check = (
  id: string,
  layer: DiagLayer,
  status: CheckStatus,
  title: string,
  evidence: string,
  values: DiagCheck["values"] = {},
): DiagCheck => ({ id, layer, status, title, evidence, values });

const inSubnet = (n: HostNet, ip: string): boolean => {
  const a = ipv4ToInt(n.ip);
  const m = ipv4ToInt(n.mask);
  const b = ipv4ToInt(ip);
  return a !== null && m !== null && b !== null && (a & m) >>> 0 === (b & m) >>> 0;
};

// The levels a node's wireless backhaul is judged by: the satellite's own list
// entry (0x4094) first, else the signal the node list shows for its band.
function backhaulOf(
  d: NonNullable<RouterFacts["devices"]>["device_list"][number],
  signals: RouterFacts["signals"],
): { type: "wired" | "wireless" | null; level: number | null } {
  const conn = d.connection_type ?? [];
  if (conn.includes("wired")) return { type: "wired", level: null };
  const band = conn.includes("band5") ? "band5" : conn.includes("band2_4") ? "band2_4" : null;
  if (!band) return { type: null, level: null };
  const fromList = signals?.device_list.find((s) => s.device_id === d.device_id)?.signal_level;
  const raw = d.signal_level?.[band];
  const level =
    fromList ?? (raw !== undefined && Number.isFinite(Number(raw)) ? Number(raw) : null);
  return { type: "wireless", level };
}
export { backhaulOf };

// The app's 1 = weak; 0 means "no reading" (the app hides the row), so it is no verdict.
export const isWeakLevel = (level: number | null): boolean =>
  level !== null && level > 0 && level < limits.diagSignalMediumLevel;

const NODE_FAIL = new Set([
  "disconnected",
  "disconnected_master",
  "isolated",
  "loop",
  "loop_lan",
  "plc",
  "plc_backhaul_disconnected",
]);
const NODE_WEAK = new Set(["weak", "low_connection"]);
// From the main Deco's own `inet_error_msg`: the WAN cable, the session, the ISP.
const WAN_PORT_MSGS = new Set(["unplugged", "fixed_wan_port_unplugged"]);
const SESSION_MSGS = new Set(["pppoe", "without_ip_pppoe", "without_ip_pppoe_not_respond"]);
const ISP_MSGS = new Set([
  "isp",
  "once_online",
  "with_ip_pppoe",
  "with_ip_dynamic_ip",
  "with_ip_static_ip",
  "with_ip_l2tp",
  "with_ip_pptp",
]);

// The checks that rest on the Deco's reads alone or with them.
const ROUTER_CHECK = /^(node_\d+|wan_port|wan_session|wan_speed|ipv6)$/;

const ageText = (ms: number) =>
  ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`;

// Judged from this run's reads. Where those say nothing, the older reading is shown with its
// age, as "could not tell", so it never decides the verdict.
export function buildChecks(inputs: Inputs): DiagCheck[] {
  const judged = judge(inputs);
  const older = inputs.router.older;
  if (!older) return judged;
  const shown = judge({ ...inputs, router: { ...older.facts, older: undefined } });
  const fromBefore = (c: DiagCheck): DiagCheck => ({
    ...c,
    status: "unknown",
    evidence: `Older reading, ${ageText(older.ageMs)} before this run: ${c.evidence}`,
    values: { ...c.values, reason: "older" },
  });
  const out = judged.map((c) => {
    if (c.status !== "unknown" || !ROUTER_CHECK.test(c.id)) return c;
    const was = shown.find((x) => x.id === c.id);
    return was && was.evidence !== c.evidence ? fromBefore(was) : c;
  });
  const missing = shown.filter((c) => ROUTER_CHECK.test(c.id) && !out.some((x) => x.id === c.id));
  return [...out, ...missing.map(fromBefore)];
}

function judge({ router, host, onu }: Inputs): DiagCheck[] {
  const out: DiagCheck[] = [];
  const devices = router.devices?.device_list ?? [];
  const master = devices.find((d) => d.role === "master");
  const masterMsg = master?.inet_error_msg ?? null;
  const v4 = router.internet?.ipv4;
  // No answer from the PPPoE server and no address: the cable to the ONU, the ONU or the ISP.
  const noReply =
    !v4?.ip_info?.ip && (masterMsg === PPPOE_NO_REPLY_MSG || v4?.error_code === PPPOE_NO_REPLY);
  // Our M4 reads "plugged" with the ONU cable pulled out, so while there is no session the
  // port's state says nothing about the cable.
  const portUnproven = noReply || (!!v4 && !v4.ip_info?.ip && v4.dial_status !== "connected");

  // --- 1 Panel host link ---
  {
    const list = host.nets.map((n) => `${n.name} ${n.ip}`).join(", ");
    const onDecoNet = host.decoIp ? host.nets.some((n) => inSubnet(n, host.decoIp!)) : true;
    out.push(
      host.nets.length === 0
        ? check(
            "host_link",
            "host_link",
            "fail",
            "Panel host network",
            "This computer has no LAN address",
            { interfaces: 0 },
          )
        : !onDecoNet
          ? check(
              "host_link",
              "host_link",
              "warn",
              "Panel host network",
              `${list}: not on the Deco's network (${host.decoIp})`,
              { interfaces: host.nets.length, onDecoNetwork: false },
            )
          : check("host_link", "host_link", "pass", "Panel host network", list, {
              interfaces: host.nets.length,
              onDecoNetwork: true,
            }),
    );
  }

  // --- 2 Deco LAN ---
  {
    const dp = host.decoPing;
    let status = judgePing(dp?.stats ?? null);
    let reason = "";
    if (status === "fail") {
      // The Deco does not answer a ping: down if its control link is down too.
      if (router.link === "fresh") {
        status = "warn";
        reason = "ping_only";
      } else reason = "unreachable";
    }
    out.push(
      check(
        "deco_ping",
        "deco_lan",
        status,
        "Deco on the LAN",
        dp ? pingText(dp) : "No address known for the Deco",
        {
          target: dp?.target ?? null,
          reason,
          rttMs: isOk(dp?.stats) ? (dp.stats.rttAvgMs ?? null) : null,
          lossPct: isOk(dp?.stats) ? dp.stats.lossPct : null,
        },
      ),
    );
    out.push(
      router.link === "fresh"
        ? check(
            "router_reads",
            "deco_lan",
            "pass",
            "Deco status read",
            "The Deco's status was read",
            {
              link: "fresh",
            },
          )
        : check(
            "router_reads",
            "deco_lan",
            // Not a failure of the network: the Deco may only be busy with the app or locked.
            "warn",
            "Deco status read",
            router.link === "stale"
              ? "Showing the last status read: the Deco's control link is not answering now"
              : "The Deco's status could not be read (login locked, released for the app, or the link is down)",
            { link: router.link },
          ),
    );
  }

  // --- 3 Mesh / nodes ---
  devices.forEach((d, i) => {
    const name = nodeName(d.nickname) || `Deco ${i + 1}`;
    const msg = d.inet_error_msg ?? null;
    const bh = d.role === "master" ? { type: null, level: null } : backhaulOf(d, router.signals);
    let status: CheckStatus = "pass";
    let reason = "";
    if (
      (d.group_status !== undefined && d.group_status !== "connected") ||
      (msg && NODE_FAIL.has(msg))
    ) {
      status = "fail";
      reason = msg && NODE_FAIL.has(msg) ? msg : "disconnected";
    } else if (msg && NODE_WEAK.has(msg)) {
      status = "warn";
      reason = msg;
    } else if (bh.type === "wireless" && isWeakLevel(bh.level)) {
      status = "warn";
      reason = "weak_backhaul";
    } else if (d.role !== "master" && d.speed_diagnose === true) {
      status = "warn";
      reason = "backhaul_speed";
    }
    const cause = reason ? NODE_CAUSES[reason]?.title : undefined;
    const link =
      d.role === "master"
        ? "main Deco"
        : bh.type === "wired"
          ? "Ethernet backhaul"
          : bh.type === "wireless"
            ? `Wi-Fi backhaul, signal ${bh.level ?? "unknown"} of 3`
            : "backhaul unknown";
    out.push(
      check(
        `node_${i + 1}`,
        "mesh",
        status,
        name,
        `${name}: ${d.group_status ?? "status unknown"}, ${link}${cause ? `, ${cause}` : ""}`,
        {
          name,
          role: d.role ?? null,
          groupStatus: d.group_status ?? null,
          inetErrorMsg: msg,
          backhaul: bh.type,
          backhaulLevel: bh.level,
          reason,
        },
      ),
    );
  });

  // --- 4 WAN port ---
  {
    const link = router.internet?.link_status ?? null;
    const port = router.wanPort?.port_list?.find((p) => p.port === router.wanPort?.linked_port);
    const speed = port?.ethernet_physical_speed ?? null;
    const unplugged = link === "unplugged" || (masterMsg !== null && WAN_PORT_MSGS.has(masterMsg));
    out.push(
      !router.internet && !masterMsg
        ? check(
            "wan_port",
            "wan_port",
            "unknown",
            "Deco WAN port",
            "The WAN port state was not read",
          )
        : unplugged
          ? check(
              "wan_port",
              "wan_port",
              "fail",
              "Deco WAN port",
              `No cable link on the Deco's WAN port (${link ?? masterMsg})`,
              { linkStatus: link, masterMsg, reason: "unplugged", speedMbps: speed },
            )
          : check(
              "wan_port",
              "wan_port",
              portUnproven ? "unknown" : "pass",
              "Deco WAN port",
              `The Deco reports its WAN port as connected${speed ? ` at ${speed} Mb/s` : ""}${
                portUnproven ? ". It can say so with the cable pulled out" : ""
              }`,
              { linkStatus: link, masterMsg, reason: "", speedMbps: speed },
            ),
    );
  }

  // Whether the internet answers from this host: public pings, or the direct DNS server.
  const publicAnswered = host.publicV4.filter((p) => answered(p.stats));
  const pingsAvailable = host.publicV4.some((p) => isOk(p.stats));
  const dnsDirectOk = host.dns.direct?.result.status === "ok";
  const internetFine = publicAnswered.length > 0 || (!pingsAvailable && dnsDirectOk);
  // Pings ran and not one public target answered.
  const publicDead = pingsAvailable && publicAnswered.length === 0;

  // --- 5a ONU / fibre (only with a recent reading; sorted before the WAN session) ---
  if (onu) out.push(onuCheck(onu));

  // --- 5 PPPoE / WAN session ---
  {
    const peerType = PEER_TYPES.includes(v4?.connect_type ?? "");
    const dial = v4?.dial_status ?? null;
    const code = v4?.error_code ?? 0;
    const ip = v4?.ip_info?.ip || null;
    const base = { connectType: v4?.connect_type ?? null, dialStatus: dial, errorCode: code };
    const noSession = (reason?: string): DiagCheck => {
      const message = code !== 0 ? pppoeErrorText(code) : null;
      return check(
        "wan_session",
        "pppoe",
        "fail",
        "WAN session",
        `No session with the ISP (${dial ?? "unknown"})${message ? `: ${message}` : ""}`,
        {
          ...base,
          reason:
            reason ??
            (code === PPPOE_BAD_CREDENTIALS
              ? "bad_credentials"
              : noReply
                ? "no_reply"
                : "no_session"),
          message,
        },
      );
    };
    let c: DiagCheck;
    if (
      masterMsg !== null &&
      SESSION_MSGS.has(masterMsg) &&
      !(dial === "connected" && ip && !publicDead)
    ) {
      // The main Deco's own cause, whether or not INTERNET_GET was read, unless the
      // session reads connected with an address and the internet answers (a lagging flag).
      c = check(
        "wan_session",
        "pppoe",
        "fail",
        "WAN session",
        `The main Deco reports ${masterMsg}`,
        { ...base, reason: noReply ? "no_reply" : "no_session", message: null },
      );
    } else if (!router.internet) {
      c = check("wan_session", "pppoe", "unknown", "WAN session", "The WAN session was not read");
    } else if ((dial === "connecting" || dial === "disconnecting") && !(!ip && publicDead)) {
      // The app waits for a settled state before it judges (diagnostics.md 1.1): so do we,
      // unless the session is stuck with no address and the public targets are dead too.
      c = check(
        "wan_session",
        "pppoe",
        "unknown",
        "WAN session",
        `The Deco is ${dial}: run again in a few seconds`,
        {
          ...base,
          reason: "settling",
        },
      );
    } else if (dial === "connecting" || dial === "disconnecting") {
      c = noSession();
    } else if (dial === "disconnected" || (peerType && dial !== "connected" && !ip)) {
      c = noSession();
    } else if (!ip) {
      c = check("wan_session", "pppoe", "fail", "WAN session", "The Deco has no WAN IP address", {
        ...base,
        reason: "no_address",
        message: null,
      });
    } else {
      c = check(
        "wan_session",
        "pppoe",
        "pass",
        "WAN session",
        `Session up, WAN IP set (${v4?.connect_type ?? "unknown"})`,
        {
          ...base,
          reason: "",
        },
      );
    }
    out.push(c);
  }

  // --- 7 ISP gateway ---
  {
    const gw = host.gatewayPing;
    const peer = PEER_TYPES.includes(v4?.connect_type ?? "");
    const decoSaysIsp =
      router.internet !== null &&
      v4?.dial_status === "connected" &&
      (v4.inet_status === "offline" || (masterMsg !== null && ISP_MSGS.has(masterMsg)));
    const stats = gw?.stats ?? null;
    let status: CheckStatus;
    let reason = "";
    let evidence: string;
    if (!gw) {
      status = decoSaysIsp && !internetFine ? "fail" : "unknown";
      evidence = "No gateway address to ping";
    } else if (stats?.status === "unavailable" || !stats) {
      status = decoSaysIsp && !internetFine ? "fail" : "unknown";
      evidence = pingText(gw);
    } else if (stats.received > 0) {
      // The gateway answers: the fault is beyond it, and the "beyond" row carries it.
      status = "pass";
      evidence = pingText(gw);
    } else if (peer) {
      // ceiling: the PPPoE peer often drops echo requests, so silence is evidence only
      // (connectivity.ts keeps the same rule); the Deco's own status decides.
      status = decoSaysIsp && !internetFine ? "fail" : "unknown";
      evidence = `${pingText(gw)} (an ISP gateway often does not answer a ping)`;
    } else {
      status = internetFine ? "warn" : "fail";
      evidence = pingText(gw);
    }
    if (status === "fail") reason = decoSaysIsp ? "deco_isp" : "gateway_silent";
    out.push(
      check("isp_gateway", "isp_gateway", status, "ISP gateway", evidence, {
        target: gw?.target ?? null,
        answered: answered(stats),
        peer,
        decoSaysIsp,
        reason,
      }),
    );
  }

  // --- 8 Beyond ---
  {
    const tried = host.publicV4.length;
    const status: CheckStatus =
      tried === 0
        ? "unknown"
        : !pingsAvailable
          ? dnsDirectOk
            ? "pass"
            : "unavailable"
          : publicAnswered.length === 0
            ? "fail"
            : publicAnswered.some((p) => judgePing(p.stats) === "warn")
              ? "warn"
              : "pass";
    const lossy = publicAnswered.find((p) => judgePing(p.stats) === "warn");
    out.push(
      check(
        "beyond",
        "beyond",
        status,
        "Internet beyond the ISP",
        pingsAvailable
          ? host.publicV4.map(pingText).join("; ")
          : dnsDirectOk
            ? "This host cannot ping; the public DNS server answered"
            : "This host cannot ping, so the internet was not tested",
        {
          tried,
          answered: publicAnswered.length,
          reason: status === "fail" ? "no_reply" : lossy ? "lossy" : "",
          worstLossPct: Math.max(
            0,
            ...publicAnswered.map((p) => (isOk(p.stats) ? p.stats.lossPct : 0)),
          ),
          viaDns: !pingsAvailable && dnsDirectOk,
        },
      ),
    );
    if (host.trace) {
      const t = host.trace.result;
      if (t.status === "unavailable") {
        out.push(
          check(
            "tracepath",
            "beyond",
            "unavailable",
            "Route to the internet",
            "tracepath is not available on this host",
          ),
        );
      } else {
        const text = t.hops
          .map(
            (h) =>
              `${h.ttl}: ${h.address ?? "no reply"}${h.rttMs !== null ? ` ${ms(h.rttMs)}` : ""}`,
          )
          .join(" | ");
        out.push(
          // Evidence only: silent hops are normal, so a trace never passes or fails a layer.
          check(
            "tracepath",
            "beyond",
            t.reached ? "pass" : "unknown",
            "Route to the internet",
            text || "No hops answered",
            {
              target: host.trace.target,
              hops: t.hops.length,
              reached: t.reached,
              pmtu: t.pmtu,
              hop2: t.hops.find((h) => h.ttl === 2)?.address ?? null,
            },
          ),
        );
      }
    }
  }

  // --- 9 DNS ---
  {
    const { deco, direct, isp } = host.dns;
    const word = (r: DnsLookup | null | undefined) =>
      !r ? "not run" : r.status === "unavailable" ? "n/a" : r.status === "ok" ? "ok" : "fail";
    const decoOk = deco?.status === "ok";
    const directOk = direct?.result.status === "ok";
    const known = (r: DnsLookup | null | undefined) => !!r && r.status !== "unavailable";
    let status: CheckStatus;
    let reason = "";
    if (!known(deco) && !known(direct?.result)) status = "unknown";
    else if (decoOk) status = known(direct?.result) && !directOk ? "warn" : "pass";
    else if (!known(deco)) status = "unknown";
    else if (directOk) {
      status = "fail";
      reason = "deco_dns";
    } else if (known(direct?.result)) {
      // Neither answers. With the internet down that is only a consequence (the earlier
      // layers take the blame); otherwise DNS itself is blocked or broken.
      status = internetFine || publicAnswered.length > 0 ? "fail" : "warn";
      reason = "dns_dead";
    } else {
      status = "unknown";
    }
    out.push(
      check(
        "dns",
        "dns",
        status,
        "DNS",
        `${host.dns.name}: through the Deco ${word(deco)}${deco?.status === "ok" ? ` (${ms(deco.ms)})` : ""}; at ${direct?.server ?? "a public resolver"} ${word(direct?.result)}; at the ISP's server ${word(isp?.result)}`,
        {
          name: host.dns.name,
          deco: word(deco),
          direct: word(direct?.result),
          isp: word(isp?.result),
          reason,
        },
      ),
    );
  }

  // --- 10 IPv6 (only when the Deco has it on) ---
  {
    const enabled = router.ipv6?.enable_ipv6 ?? null;
    const v6 = router.internet?.ipv6;
    if (enabled !== true) {
      out.push(
        check(
          "ipv6",
          "ipv6",
          "unknown",
          "IPv6",
          enabled === false
            ? "IPv6 is off on the Deco, so it was not judged"
            : "IPv6 settings were not read",
          { enabled },
        ),
      );
    } else {
      const decoOffline = v6?.inet_status === "offline";
      const hostAnswered = host.publicV6.filter((p) => answered(p.stats));
      const hostTried = host.publicV6.filter((p) => isOk(p.stats) && !p.stats.noRoute);
      const hostBroken = hostTried.length > 0 && hostAnswered.length === 0;
      const status: CheckStatus =
        decoOffline || hostBroken ? "fail" : router.internet ? "pass" : "unknown";
      out.push(
        check(
          "ipv6",
          "ipv6",
          status,
          "IPv6",
          `The Deco reports IPv6 ${v6?.inet_status ?? "unknown"} (${v6?.dial_status ?? "unknown"}, code ${v6?.error_code ?? "n/a"}); ${
            host.publicV6.map(pingText).join("; ") || "no IPv6 ping run"
          }`,
          {
            enabled: true,
            decoStatus: v6?.inet_status ?? null,
            dialStatus: v6?.dial_status ?? null,
            errorCode: v6?.error_code ?? null,
            hostAnswered: hostAnswered.length,
            hostTried: hostTried.length,
            reason: status === "fail" ? (decoOffline ? "deco_offline" : "host_no_reply") : "",
          },
        ),
      );
    }
  }

  // --- Path: MTU and negotiated speed ---
  {
    const p = host.pmtu;
    if (!p) {
      out.push(
        check("path_mtu", "path", "unknown", "Path MTU", "Not tested (no public target answered)"),
      );
    } else if (p.stats.status === "unavailable") {
      out.push(
        check("path_mtu", "path", "unavailable", "Path MTU", "This host cannot send a big ping"),
      );
    } else if (answered(p.stats)) {
      out.push(
        check(
          "path_mtu",
          "path",
          "pass",
          "Path MTU",
          `A ${p.payload}-byte packet passes unfragmented to ${p.target}`,
          {
            payload: p.payload,
            reason: "",
          },
        ),
      );
    } else {
      const big = p.stats as OkStats;
      const tooBig = big.tooBig;
      out.push(
        check(
          "path_mtu",
          "path",
          "warn",
          "Path MTU",
          tooBig
            ? `A ${p.payload}-byte packet is too big for the path${big.mtu ? ` (MTU ${big.mtu})` : ""}`
            : `A ${p.payload}-byte packet got no reply although smaller ones do`,
          { payload: p.payload, mtu: big.mtu, reason: tooBig ? "mtu_low" : "mtu_blackhole" },
        ),
      );
    }

    const port = router.wanPort?.port_list?.find((x) => x.port === router.wanPort?.linked_port);
    const speed = port?.ethernet_physical_speed ?? null;
    const slow = router.internet?.speed_diagnose === true || master?.speed_diagnose === true;
    const lowPort = speed !== null && speed < limits.diagWanFullSpeedMbps;
    out.push(
      !router.internet && !master
        ? check("wan_speed", "path", "unknown", "WAN link speed", "Not read")
        : slow || lowPort
          ? check(
              "wan_speed",
              "path",
              "warn",
              "WAN link speed",
              `The Deco reports a low WAN port speed${speed !== null ? ` (${speed} Mb/s)` : ""}`,
              { speedMbps: speed, speedDiagnose: slow, reason: "wan_speed" },
            )
          : check(
              "wan_speed",
              "path",
              "pass",
              "WAN link speed",
              `The Deco reports no low WAN port speed${speed !== null ? ` (${speed} Mb/s)` : ""}`,
              {
                speedMbps: speed,
                speedDiagnose: false,
                reason: "",
              },
            ),
    );
  }

  return out;
}

const PON_STATE_NAMES: Record<string, string> = {
  O1: "initial",
  O2: "standby",
  O3: "serial number",
  O4: "ranging",
  O5: "operation",
  O6: "intermittent LOS",
  O7: "emergency stop",
};

// The ONU's PON state and received optical power (diagnostics.md 3.3, 6 row 6). Only O5 is healthy;
// Rx outside the receiver's range fails, outside the "optimal" window warns.
function onuCheck(onu: OnuEvidence): DiagCheck {
  const { ponState, rxDbm, txDbm } = onu;
  const parts = [
    ponState
      ? `PON ${ponState}${PON_STATE_NAMES[ponState] ? ` (${PON_STATE_NAMES[ponState]})` : ""}`
      : null,
    rxDbm !== null ? `Rx ${rxDbm} dBm` : null,
    txDbm !== null ? `Tx ${txDbm} dBm` : null,
  ].filter((p): p is string => p !== null);
  const rxBad =
    rxDbm !== null && (rxDbm < limits.onuRxFailMinDbm || rxDbm > limits.onuRxFailMaxDbm);
  const rxWarn =
    rxDbm !== null && (rxDbm < limits.onuRxWarnMinDbm || rxDbm > limits.onuRxWarnMaxDbm);
  const stateBad = ponState !== null && ponState !== "O5";
  const status: CheckStatus =
    stateBad || rxBad
      ? "fail"
      : rxWarn
        ? "warn"
        : ponState === null && rxDbm === null
          ? "unknown"
          : "pass";
  return check("onu", "pppoe", status, "ONU / fibre", parts.join(", ") || "No reading", {
    ponState,
    rxDbm,
    txDbm,
    readAt: onu.readAt,
    reason: stateBad ? "pon_state" : rxBad || rxWarn ? "rx_power" : "",
  });
}
