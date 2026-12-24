// The fake Deco: a real `ssh2` server (dropbear-like, two host keys) with the
// TDP responder (UDP) and the TMP responder behind `direct-tcpip` to
// 127.0.0.1:20002, serving the redacted fixtures. Port of
// tools/probe/fake_deco.py, with switches for every protocol branch and
// failure the transport and session must survive.
//
// It binds to 127.0.0.1 only, on random ports, and never talks to anything
// else. Tests and `DECO_MODE=fake` use it; nothing here reaches a real router.

import dgram from "node:dgram";
import net from "node:net";
import { createRequire } from "node:module";
import type { Connection, ServerChannel } from "ssh2";
import {
  FrameReader,
  MAX_BIZ_FRAGMENT,
  PT,
  TMP_CRC_PLACEHOLDER,
  TMP_CTRL,
  crc32,
  encodeBiz,
  encodeTmpData,
  parseBiz,
} from "../frame.ts";
import { intToIpv4, ipv4ToInt } from "../../../shared/ipv4.ts";
import { REGISTRY } from "../registry.ts";
import { sshUsername } from "../tdp.ts";
import { loadFixtures, type Fixtures } from "./fixtures.ts";
import { fingerprintOf, hostKeySet, type HostKeySet } from "./hostKeys.ts";

// ssh2 is CommonJS; Node cannot see `Server` as a named export of it.
const { Server } = createRequire(import.meta.url)("ssh2") as typeof import("ssh2");

export const FAKE_HOST = "127.0.0.1";
// Fake credentials. Not secrets: they only open the fake.
export const FAKE_EMAIL = "panel@example.com";
export const FAKE_PASSWORD = "fake-deco-password";

const OP_ALLOC = 0x0001;
const OP_CLIENT_EVENT = 0x4015;
// Writes the fake applies to their read: the params are merged into the
// read's result, so a gate round-trip really verifies. Add a pair as a
// feature's write gets a fixture-backed read.
const WRITE_APPLIES_TO_READ: Readonly<Record<number, number>> = {
  0x401b: 0x401a, // AUTO_LED_SET -> AUTO_LED_GET
  0x4007: 0x4006, // IPV6_SET -> IPV6_GET
  0x4209: 0x4208, // FAST_ROAMING_SET -> FAST_ROAMING_GET
  0x421c: 0x421b, // BEAMFORMING_SET -> BEAMFORMING_GET
  0x43c3: 0x43c2, // WIFI_SCHEDULE_SETTINGS_SET -> WIFI_SCHEDULE_SETTINGS_GET
};
// Deep-merges partial params into a read result (arrays and scalars replace).
const mergeDeep = (cur: any, p: any): any =>
  cur && p && typeof cur === "object" && typeof p === "object" && !Array.isArray(p)
    ? {
        ...cur,
        ...Object.fromEntries(Object.entries(p).map(([k, v]) => [k, mergeDeep(cur[k], v)])),
      }
    : p;
// Writes that edit a list read, by write opcode: (the read's current result,
// the write's params) -> the new result. Shapes: docs/protocol/clients.md.
type Rows = Record<string, unknown>[];
// `result`: the reply's result (default {}), from the read before the write: the id a list add returns.
export type Applier = {
  read: number;
  apply: (cur: any, params: any) => unknown;
  result?: (cur: any, params: any) => unknown;
  // Other reads the write moves too (given the current reads): a LAN IP change carries the DHCP pool
  // and gateway into the new network. That is an assumption of the fake (docs/protocol/lan.md
  // question 4: not known on a real Deco); tests that need a Deco that does not skip it.
  also?: (get: (opcode: number) => unknown, params: any) => Record<number, unknown>;
};
const listOf = (cur: any, key: string): Rows => (Array.isArray(cur?.[key]) ? cur[key] : []);
// The id the router gives the next list item: one past the largest numeric id.
const nextId = (rows: Rows, key: string) =>
  String(Math.max(0, ...rows.map((r) => Number(r[key]) || 0)) + 1);
export const WRITE_APPLIERS: Readonly<Record<number, Applier>> = {
  // Location: the node with that device_id takes the new name (custom_nickname stays if unsent,
  // as unknown on a real Deco).
  0x4003: {
    read: 0x400f,
    apply: (cur, p) => ({
      ...cur,
      device_list: listOf(cur, "device_list").map((n) =>
        n.device_id === p.device_id ? { ...n, ...p } : n,
      ),
    }),
  },
  // QoS bandwidth: bandwidth_mode is write-only, and any write marks the bandwidth as set.
  0x421a: {
    read: 0x4219,
    apply: (cur, { bandwidth_mode: _mode, ...p }) => ({ ...cur, ...p, has_set_bandwidth: true }),
  },
  // Monthly Report switch.
  0x4223: { read: 0x4222, apply: mergeDeep },
  // Reboot: changes no setting; answers the Deco's own estimate (tests drive the rest).
  0x4016: { read: 0x400f, apply: (cur) => cur, result: () => ({ reboot_time: 90 }) },
  // Network Optimization: the Deco picks new channels (which ones is the fake's choice). The
  // result shape of a real reply is unknown: the panel does not read it.
  0x4250: {
    read: 0x4009,
    apply: (cur) =>
      Object.fromEntries(
        Object.entries(cur as Record<string, { backhaul?: { channel?: number } }>).map(
          ([band, b]) => [
            band,
            b.backhaul
              ? { ...b, backhaul: { ...b.backhaul, channel: band === "band2_4" ? 2 : 149 } }
              : b,
          ],
        ),
      ),
  },
  // WPS start / stop: the one item replaces that Deco's row (docs/protocol/wifi.md D).
  0x4216: {
    read: 0x4215,
    apply: (cur, p) => ({
      ...cur,
      wps_list: listOf(cur, "wps_list").map((n) => {
        const sent = (p.wps_list as Record<string, unknown>[])[0]!;
        return n.device_id === sent.device_id ? { ...n, ...sent } : n;
      }),
    }),
  },
  // Reboot Schedule: replaced whole; the M4 drops `day` in every_day mode.
  0x42e1: {
    read: 0x42e0,
    apply: (_cur, p) => {
      const { day: _day, ...rest } = p.setting as Record<string, unknown>;
      return { enable: p.enable, setting: rest.mode === "every_day" ? rest : p.setting };
    },
  },
  // Port Forwarding add / modify / delete (docs/protocol/lan.md section 1): add replies with the
  // new id; the item carries the id as `port_forwarding_id`.
  0x40b1: {
    read: 0x40b0,
    apply: (cur, p) => ({
      ...cur,
      port_forwarding_list: [
        ...listOf(cur, "port_forwarding_list"),
        {
          port_forwarding_id: nextId(listOf(cur, "port_forwarding_list"), "port_forwarding_id"),
          ...p,
        },
      ],
    }),
    result: (cur) => ({
      port_forwarding_id: nextId(listOf(cur, "port_forwarding_list"), "port_forwarding_id"),
    }),
  },
  0x40b2: {
    read: 0x40b0,
    apply: (cur, p) => ({
      ...cur,
      port_forwarding_list: listOf(cur, "port_forwarding_list").map((r) =>
        r.port_forwarding_id === p.port_forwarding_id ? { ...p } : r,
      ),
    }),
  },
  0x40b3: {
    read: 0x40b0,
    apply: (cur, p) => ({
      ...cur,
      port_forwarding_list: listOf(cur, "port_forwarding_list").filter(
        (r) => r.port_forwarding_id !== p.port_forwarding_id,
      ),
    }),
  },
  // DHCP_SET {start_ip, end_ip, dns1, dns2, gateway, ip_amount_in_use} and LAN_IP_SET
  // {lan_ip: {ip, mask}} merge into their reads (docs/protocol/lan.md sections 6 and 8). The fake
  // keeps the rest as it was; a test moves the address the fake answers at (fake/address.ts).
  0x4214: { read: 0x4213, apply: mergeDeep },
  0x4212: {
    read: 0x4211,
    apply: mergeDeep,
    also: (get, p) => {
      const d = get(0x4213) as Record<string, string> | undefined;
      const mask = ipv4ToInt(p.lan_ip.mask);
      const lan = ipv4ToInt(p.lan_ip.ip);
      if (!d || mask === null || lan === null) return {};
      const network = (lan & mask) >>> 0;
      const move = (ip: string) => intToIpv4((network | ((ipv4ToInt(ip) ?? 0) & ~mask)) >>> 0);
      return {
        0x4213: {
          ...d,
          start_ip: move(d.start_ip ?? ""),
          end_ip: move(d.end_ip ?? ""),
          gateway: p.lan_ip.ip,
        },
      };
    },
  },
  // UPNP_SET / SIP_ALG_SET: {enable} merges into the read. DDNS_SET: {ddns_status} sets ddns_enable
  // (the read's name for it); the stored provider details stay.
  0x424b: { read: 0x424a, apply: mergeDeep },
  0x421e: { read: 0x421d, apply: mergeDeep },
  0x40d1: {
    read: 0x40d0,
    apply: (cur, p) => ({ ...cur, ddns_enable: p.ddns_status === true }),
  },
  // Static Routing add / modify / remove (section 5): add replies {id}; remove replies per id.
  0x4299: {
    read: 0x4294,
    apply: (cur, p) => ({
      ...cur,
      route_static_list: [
        ...listOf(cur, "route_static_list"),
        { id: nextId(listOf(cur, "route_static_list"), "id"), ...p },
      ],
    }),
    result: (cur) => ({ id: nextId(listOf(cur, "route_static_list"), "id") }),
  },
  0x4297: {
    read: 0x4294,
    apply: (cur, p) => ({
      ...cur,
      route_static_list: listOf(cur, "route_static_list").map((r) =>
        r.id === p.id ? { ...p } : r,
      ),
    }),
  },
  0x4296: {
    read: 0x4294,
    apply: (cur, p) => ({
      ...cur,
      route_static_list: listOf(cur, "route_static_list").filter(
        (r) => !(p.route_static_id_list as string[]).includes(r.id as string),
      ),
    }),
    result: (_cur, p) => ({
      route_static_list: (p.route_static_id_list as string[]).map((id) => ({ id, error_code: 0 })),
    }),
  },
  // IPV4_SET: the partial {wan: {...}} bodies merge into the wan object (docs/protocol/wan.md 1.5).
  0x4005: { read: 0x4004, apply: mergeDeep },
  // IPV6_FIREWALL_LIST_ADD / REMOVE (docs/protocol/ipv6.md): the router gives each new rule an id.
  0x4231: {
    read: 0x4230,
    apply: (cur, p) => {
      const have = listOf(cur, "firewall_list");
      const next = Math.max(0, ...have.map((r) => Number(r.id) || 0)) + 1;
      const added = (p.firewall_list as Rows).map((r, i) => ({ id: String(next + i), ...r }));
      return { ...cur, firewall_list: [...have, ...added] };
    },
  },
  // MODIFY: the whole rule replaces the one with its id.
  0x4233: {
    read: 0x4230,
    apply: (cur, p) => {
      const [rule] = p.firewall_list as Rows;
      return {
        ...cur,
        firewall_list: listOf(cur, "firewall_list").map((r) =>
          String(r.id) === rule!.id ? { ...rule } : r,
        ),
      };
    },
  },
  0x4232: {
    read: 0x4230,
    apply: (cur, p) => ({
      ...cur,
      firewall_list: listOf(cur, "firewall_list").filter(
        (r) => !(p.firewall_list as { id: string }[]).some((x) => x.id === String(r.id)),
      ),
    }),
  },
  // MAC_CLONE_SET (wan.md section 2): the body is the whole setting, so it replaces the read:
  // {enable:false} drops an earlier mode and MAC.
  0x4227: { read: 0x4226, apply: (_cur, p) => p },
  // FIXED_WAN_PORT_SET (section 3): {type} / {type, fixed_wan_port} merge into the read (the
  // read keeps linked_port and port_list). "auto" resets fixed_wan_port to -1, as a real Deco
  // probably does (so the panel's undo must hold only `type`).
  0x4243: {
    read: 0x4242,
    apply: (cur, p) => ({
      ...mergeDeep(cur, p),
      ...(p?.type === "auto" ? { fixed_wan_port: -1 } : {}),
    }),
  },
  // VLAN_SET (section 4.2): the vlan object merges, so the off body keeps `iptv_port`. A test
  // of a Deco that drops it passes its own port.
  0x420e: { read: 0x420d, apply: mergeDeep },
  // WIRELESS_SET: partial bodies merge into the band objects (docs/protocol/wifi.md).
  0x4008: { read: 0x4009, apply: mergeDeep },
  // CLIENT_LIST_SET: the sparse entries replace the same keys of the client with that MAC.
  0x4013: {
    read: 0x4012,
    apply: (cur, p) => ({
      ...cur,
      client_list: listOf(cur, "client_list").map((c) => {
        const e = (p.client_list as Rows).find((x) => x.mac === c.mac);
        if (!e) return c;
        const { user_set_name_type: _write_only, ...keys } = e;
        return { ...c, ...keys };
      }),
    }),
  },
  // CLIENT_ISOLATION_SET: the master switch.
  0x4303: { read: 0x4302, apply: (cur, p) => ({ ...cur, enable: p.enable }) },
  // CLIENT_LIST_REMOVE: the named entries are gone.
  0x4090: {
    read: 0x4012,
    apply: (cur, p) => ({
      ...cur,
      client_list: listOf(cur, "client_list").filter(
        (c) => !(p.client_list as Rows).some((e) => e.mac === c.mac),
      ),
    }),
  },
  // CLIENT_LIST_BLOCK / BLOCKED_LIST_UNBLOCK
  0x4017: {
    read: 0x4018,
    apply: (cur, p) => ({
      ...cur,
      client_list: [
        ...listOf(cur, "client_list"),
        ...(p.client_list as Rows).filter(
          (e) => !listOf(cur, "client_list").some((b) => b.mac === e.mac),
        ),
      ],
    }),
  },
  0x4019: {
    read: 0x4018,
    apply: (cur, p) => ({
      ...cur,
      client_list: listOf(cur, "client_list").filter(
        (b) => !(p.client_list as string[]).includes(b.mac as string),
      ),
    }),
  },
  // IP_RESERVATION_LIST_ADD / MODIFY (flat original_* + new pair) / REMOVE
  0x40c1: {
    read: 0x40c0,
    apply: (cur, p) => ({
      ...cur,
      reservation_list: [...listOf(cur, "reservation_list"), ...(p.reservation_list as Rows)],
    }),
  },
  0x40c2: {
    read: 0x40c0,
    apply: (cur, p) => ({
      ...cur,
      reservation_list: listOf(cur, "reservation_list").map((r) =>
        r.mac === p.original_mac && r.ip === p.original_ip ? { mac: p.mac, ip: p.ip } : r,
      ),
    }),
  },
  0x40c3: {
    read: 0x40c0,
    apply: (cur, p) => ({
      ...cur,
      reservation_list: listOf(cur, "reservation_list").filter(
        (r) => !(p.reservation_list as string[]).includes(r.mac as string),
      ),
    }),
  },
};
const STATUS_NOT_IMPLEMENTED = 12;
const OP_IPV6_GET = 0x4006;
const OP_INTERNET_GET = 0x400c;
const OP_DEVICE_LIST_GET = 0x400f;
const OP_WIRELESS_GET = 0x4009;
const OP_SCAN = 0x424f;
const OP_OPTIMIZE = 0x4250;
// Not a secret: the fake's session token.
const FAKE_TOKEN = "0123456789abcdef0123456789abcdef";

export type FakeBehavior = {
  // PUSH_ACK, then the client's PULL; or the first PULL_ACK straight away.
  pushMode: "ack" | "direct";
  // Bytes of reply body per PULL_ACK (default: the largest the protocol allows).
  chunkSize: number;
  // Opcodes answered with an empty frame (NAK).
  nakOpcodes: number[];
  // Opcodes answered with `{"error_code": n}`.
  rejectOpcodes: Record<number, number>;
  // Opcodes answered with business status 12, although a fixture exists.
  absentOpcodes: number[];
  // Opcodes never answered (request timeout).
  silentOpcodes: number[];
  // Every password login fails.
  rejectLogins: boolean;
  // Hang up as soon as the password arrives.
  closeAfterPassword: boolean;
  // Take the password and never answer (the client's readyTimeout fires).
  stallAfterPassword: boolean;
  // Say bye (and close) in answer to ALLOC or to the first read after it.
  bye: { reason: number; on: "alloc" | "request" } | undefined;
  // Refuse the TMP session at ALLOC.
  assocRefuse: boolean;
  // Never answers the channel open after the login.
  silentForward: boolean;
  // Before each reply: an unsolicited 0x4015 push and a stale reply with the
  // right opcode but the wrong txid.
  unsolicitedPushes: boolean;
  // Which key set the server shows. Switch it to simulate a firmware update.
  hostKeySet: "a" | "b";
  // Replaces `software_ver` in every reply.
  firmware: string | undefined;
  // After a write: hang up and refuse connections for this long.
  lockoutMs: number;
  lockoutCloseAfterMs: number;
  // false: a write is acknowledged but its read does not change (a write that
  // "doesn't stick"), for the gate's verify-mismatch tests.
  writesStick: boolean;
  // The test M4 (22 Dec 2026): a per-client enable_isolation is acknowledged but not
  // applied while the Device Isolation switch (0x4302) is off.
  isolationNeedsSwitch: boolean;
  // The 19 Dec 2026 outage: while IPV6_GET says IPv6 is on, INTERNET_GET's IPv4 is
  // disconnected/offline; turning IPv6 off brings it back (connected/online).
  ipv6OnDropsIpv4: boolean;
  // Opcodes whose Nth write (1-based, counted per opcode) is refused with error_code 1.
  rejectWriteNumber: Record<number, number>;
  // Network Optimization's scan: what it answers, and how late.
  scanNeedsOptimize: boolean;
  scanDelayMs: number;
  scanOptimizeTime: number;
  optimizeAckDelayMs: number;
  optimizeKeepsChannels: boolean;
  // After Optimize: every satellite stays disconnected / the 2.4 GHz switch flips.
  optimizeNodeStaysDown: boolean;
  optimizeMovesBand: boolean;
  // --- Fault injection (the soak test) ---
  // Every reply (ALLOC too) goes out this late.
  replyDelayMs: number;
  // Once: the SSH link is cut on the next request after ALLOC, before the Deco acts on it
  // ("unhandled") or after it did, with no answer ("handled": a write that landed unacknowledged).
  dropNextRequest: "unhandled" | "handled" | undefined;
  // Once: instead of the next reply, junk bytes that break the framing ("stream") or a whole
  // frame that is not a business packet ("packet").
  corruptNextReply: "stream" | "packet" | undefined;
  // Sees every request as it arrives (ALLOC included).
  onRequest: ((opcode: number) => void) | undefined;
  // TDP: stay silent, or merge keys into the discovery result.
  tdpSilent: boolean;
  tdpOverrides: Record<string, unknown>;
};

export const DEFAULT_BEHAVIOR: Readonly<FakeBehavior> = {
  pushMode: "ack",
  chunkSize: MAX_BIZ_FRAGMENT,
  nakOpcodes: [],
  rejectOpcodes: {},
  absentOpcodes: [],
  silentOpcodes: [],
  rejectLogins: false,
  closeAfterPassword: false,
  stallAfterPassword: false,
  bye: undefined,
  assocRefuse: false,
  silentForward: false,
  unsolicitedPushes: false,
  hostKeySet: "a",
  firmware: undefined,
  lockoutMs: 0,
  lockoutCloseAfterMs: 50,
  writesStick: true,
  isolationNeedsSwitch: false,
  ipv6OnDropsIpv4: false,
  rejectWriteNumber: {},
  scanNeedsOptimize: true,
  scanDelayMs: 0,
  scanOptimizeTime: 60,
  optimizeAckDelayMs: 0,
  optimizeKeepsChannels: false,
  optimizeNodeStaysDown: false,
  optimizeMovesBand: false,
  replyDelayMs: 0,
  dropNextRequest: undefined,
  corruptNextReply: undefined,
  onRequest: undefined,
  tdpSilent: false,
  tdpOverrides: {},
};

export type FakeStats = {
  connections: number;
  refusedConnections: number;
  // Password attempts the server saw (the "none" probe is not counted).
  authAttempts: number;
  authFailures: number;
  logins: number;
  // TMP channels opened (a login that reached the TMP service).
  channels: number;
  // PUSH requests by opcode, ALLOC (1) included.
  requests: Record<number, number>;
  writes: number;
  tdpRequests: number;
  // The SSH identification the last client sent (software part).
  clientSoftware: string | undefined;
};

export type FakeDecoOptions = {
  email?: string;
  password?: string;
  behavior?: Partial<FakeBehavior>;
  fixtures?: Fixtures;
};

export type FakeDeco = {
  host: string;
  sshPort: number;
  tdpPort: number;
  email: string;
  password: string;
  // The SSH login name the fake accepts.
  username: string;
  // Pinned-format fingerprints of both host keys of each set. The client
  // negotiates the ecdsa key first.
  hostKeys: Record<"a" | "b", { ecdsa: string; rsa: string }>;
  behavior: FakeBehavior;
  set(change: Partial<FakeBehavior>): void;
  stats: FakeStats;
  resetStats(): void;
  // The read as the fake holds it now (fixture plus applied writes), for tests.
  readState(opcode: number): unknown;
  // Puts every read the writes changed back to its fixture and ends a lockout.
  resetState(): void;
  // SSH connections open right now.
  openConnections(): number;
  // Ends every open SSH connection (the Deco rebooting, say).
  dropConnections(): void;
  // Drops every connection and refuses new ones for `ms`.
  shutPort(ms: number): void;
  // The Deco app logs in: open TMP sessions get bye "kicked out", and for `ms` every new one
  // is answered bye "client limit".
  appTakesSession(ms: number): void;
  stop(): Promise<void>;
};

const newStats = (): FakeStats => ({
  connections: 0,
  refusedConnections: 0,
  authAttempts: 0,
  authFailures: 0,
  logins: 0,
  channels: 0,
  requests: {},
  writes: 0,
  tdpRequests: 0,
  clientSoftware: undefined,
});

function withFirmware(value: unknown, firmware: string): unknown {
  if (Array.isArray(value)) return value.map((v) => withFirmware(v, firmware));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        k === "software_ver" ? firmware : withFirmware(v, firmware),
      ]),
    );
  }
  return value;
}

export async function startFakeDeco(opts: FakeDecoOptions = {}): Promise<FakeDeco> {
  const email = opts.email ?? FAKE_EMAIL;
  const password = opts.password ?? FAKE_PASSWORD;
  const fixtures = opts.fixtures ?? loadFixtures();
  const behavior: FakeBehavior = { ...DEFAULT_BEHAVIOR, ...opts.behavior };
  let stats = newStats();
  let lockedUntil = 0;
  let appUntil = 0;
  // Says bye on each open TMP channel.
  const kicks = new Set<(reason: number) => void>();
  // Reads as the router now holds them: the fixtures plus applied writes.
  let reads = new Map(fixtures.reads);
  // Writes seen per opcode (rejectWriteNumber).
  let writesByOpcode: Record<number, number> = {};
  const connections = new Set<Connection>();
  const sockets = new Set<net.Socket>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, fn: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      fn();
    }, ms);
    timers.add(timer);
  };

  const needDigest = () =>
    (behavior.tdpOverrides.need_account_digest ?? fixtures.tdp.need_account_digest) === true;
  const expectedUsername = () => sshUsername(email, needDigest());

  // --- TMP responder (one per direct-tcpip channel) ---

  function serveTmp(channel: ServerChannel, client: Connection): void {
    const reader = new FrameReader();
    const pending = new Map<string, Buffer>();
    let seq = 1;
    const send = (frame: Buffer) => {
      if (channel.writable) channel.write(frame);
    };
    const reply = (p: {
      opcode: number;
      ptype: number;
      txid: number;
      body?: Buffer;
      offset?: number;
      total?: number;
      err?: number;
    }) => {
      const packet = encodeBiz(p);
      if (p.total !== undefined) packet.writeUInt32BE(p.total, 12);
      packet[5] = p.err ?? 0;
      send(encodeTmpData(packet, seq++));
    };
    const chunk = (opcode: number, txid: number, offset: number) => {
      const key = `${opcode}:${txid}`;
      const body = pending.get(key);
      if (!body) return send(encodeTmpData(Buffer.alloc(0), seq++)); // NAK
      const slice = body.subarray(offset, offset + behavior.chunkSize);
      reply({ opcode, ptype: PT.PULL_ACK, txid, body: slice, offset, total: body.length });
      if (offset + slice.length >= body.length) pending.delete(key);
    };
    const hangUp = (control: Buffer) => {
      send(control);
      channel.end();
    };
    const kick = (reason: number) => hangUp(Buffer.from([1, 1, TMP_CTRL.BYE, reason]));
    kicks.add(kick);
    channel.on("close", () => kicks.delete(kick));

    const answer = (opcode: number, requestBody: Buffer): Buffer | "absent" => {
      if (opcode === OP_ALLOC) return Buffer.from(FAKE_TOKEN);
      const json = (doc: unknown) => Buffer.from(JSON.stringify(doc));
      const rejected = behavior.rejectOpcodes[opcode];
      if (rejected !== undefined)
        return json({ error_code: rejected, msg: "rejected by the fake" });
      const entry = REGISTRY.find((e) => e.opcode === opcode);
      if (entry?.kind === "write") {
        // A write needs the {"operation","params"} envelope, like the router.
        let body: unknown;
        try {
          body = JSON.parse(requestBody.toString("utf8"));
        } catch {
          body = undefined;
        }
        // Optimize takes no body (the app sends none): only the config_version wrapper.
        const ok = entry.noBody
          ? body !== null && typeof body === "object" && !("params" in body)
          : body !== null &&
            typeof body === "object" &&
            typeof (body as { operation?: unknown }).operation === "string" &&
            typeof (body as { params?: unknown }).params === "object";
        if (!ok) return json({ error_code: 1, msg: "invalid args" });
        writesByOpcode[opcode] = (writesByOpcode[opcode] ?? 0) + 1;
        if (behavior.rejectWriteNumber[opcode] === writesByOpcode[opcode]) {
          return json({ error_code: 1, msg: "rejected by the fake" });
        }
        stats.writes++;
        const { params = {} } = body as { params?: Record<string, unknown> };
        const applier =
          opcode === OP_OPTIMIZE && behavior.optimizeKeepsChannels
            ? undefined
            : WRITE_APPLIERS[opcode];
        const target = applier?.read ?? WRITE_APPLIES_TO_READ[opcode];
        const current = target === undefined ? undefined : reads.get(target);
        const global = reads.get(0x4302) as { enable?: unknown } | undefined;
        if (behavior.isolationNeedsSwitch && opcode === 0x4013 && global?.enable !== true) {
          for (const e of (params.client_list ?? []) as Record<string, unknown>[]) {
            delete e.enable_isolation;
          }
        }
        let result: unknown = {};
        try {
          result = applier?.result?.(structuredClone(current), params) ?? {};
        } catch {
          // a body of the wrong shape: the apply below answers invalid args
        }
        if (behavior.writesStick && current && typeof current === "object") {
          try {
            reads.set(
              target!,
              applier
                ? applier.apply(structuredClone(current), structuredClone(params))
                : { ...current, ...structuredClone(params) },
            );
            const moved = applier?.also?.((op) => structuredClone(reads.get(op)), params) ?? {};
            for (const [op, value] of Object.entries(moved)) reads.set(Number(op), value);
          } catch {
            return json({ error_code: 1, msg: "invalid args" }); // params of the wrong shape
          }
        }
        const v6 = reads.get(OP_IPV6_GET) as { enable_ipv6?: unknown } | undefined;
        const net = reads.get(OP_INTERNET_GET) as { ipv4?: object } | undefined;
        if (behavior.ipv6OnDropsIpv4 && v6 && net && typeof net === "object") {
          const down = v6.enable_ipv6 === true;
          reads.set(OP_INTERNET_GET, {
            ...net,
            ipv4: {
              ...net.ipv4,
              dial_status: down ? "disconnected" : "connected",
              inet_status: down ? "offline" : "online",
            },
          });
        }
        if (opcode === OP_OPTIMIZE && behavior.optimizeNodeStaysDown) {
          const list = reads.get(OP_DEVICE_LIST_GET) as { device_list: Rows };
          reads.set(OP_DEVICE_LIST_GET, {
            ...list,
            device_list: list.device_list.map((n) =>
              n.role === "master" ? n : { ...n, group_status: "disconnected" },
            ),
          });
        }
        if (opcode === OP_OPTIMIZE && behavior.optimizeMovesBand) {
          reads.set(
            OP_WIRELESS_GET,
            mergeDeep(reads.get(OP_WIRELESS_GET), { band2_4: { host: { enable: true } } }),
          );
        }
        if (behavior.lockoutMs > 0) {
          lockedUntil = Date.now() + behavior.lockoutMs;
          later(behavior.lockoutCloseAfterMs, () => client.end());
        }
        return json({ error_code: 0, result });
      }
      // The scan answers with its own result (docs/protocol/optimization.md), no fixture: it has
      // never run on a real M4.
      if (opcode === OP_SCAN && !behavior.absentOpcodes.includes(opcode)) {
        return json({
          error_code: 0,
          result: {
            need_optimize: behavior.scanNeedsOptimize,
            optimize_item: { channel: behavior.scanNeedsOptimize },
            scan_time: 10,
            optimize_time: behavior.scanOptimizeTime,
          },
        });
      }
      if (behavior.absentOpcodes.includes(opcode) || !reads.has(opcode)) return "absent";
      let result = reads.get(opcode);
      if (behavior.firmware) result = withFirmware(result, behavior.firmware);
      return json({ error_code: 0, result });
    };

    channel.on("data", (data: Buffer) => {
      let frames;
      try {
        frames = reader.push(data);
      } catch {
        return channel.destroy();
      }
      for (const frame of frames) {
        if (frame.kind !== "data" || frame.payload.length === 0) continue;
        let p;
        try {
          p = parseBiz(frame.payload);
        } catch {
          continue;
        }
        if (p.ptype === PT.PULL) {
          chunk(p.opcode, p.txid, p.offset);
          continue;
        }
        if (p.ptype !== PT.PUSH) continue;

        stats.requests[p.opcode] = (stats.requests[p.opcode] ?? 0) + 1;
        const isAlloc = p.opcode === OP_ALLOC;
        behavior.onRequest?.(p.opcode);
        if (isAlloc && Date.now() < appUntil) return kick(3);
        const drop = isAlloc ? undefined : behavior.dropNextRequest;
        if (drop) {
          behavior.dropNextRequest = undefined;
          if (drop === "handled") answer(p.opcode, p.body);
          return client.end();
        }
        if (isAlloc && behavior.assocRefuse) {
          return hangUp(Buffer.from([1, 1, TMP_CTRL.ASSOC_REFUSE, 0]));
        }
        if (
          behavior.bye &&
          (isAlloc ? behavior.bye.on === "alloc" : behavior.bye.on === "request")
        ) {
          return hangUp(Buffer.from([1, 1, TMP_CTRL.BYE, behavior.bye.reason]));
        }
        if (behavior.silentOpcodes.includes(p.opcode)) continue;
        if (behavior.nakOpcodes.includes(p.opcode)) {
          send(encodeTmpData(Buffer.alloc(0), seq++));
          continue;
        }
        if (behavior.unsolicitedPushes && !isAlloc) {
          reply({
            opcode: OP_CLIENT_EVENT,
            ptype: PT.PUSH,
            txid: 0x7001,
            body: Buffer.from('{"client_list":[]}'),
          });
          // The same txid as the request (only the opcode tells them apart), junk inside.
          reply({ opcode: OP_CLIENT_EVENT, ptype: PT.PUSH, txid: p.txid, body: Buffer.from("{") });
          reply({
            opcode: p.opcode,
            ptype: PT.PULL_ACK,
            txid: (p.txid + 1) & 0xffff,
            body: Buffer.from('{"error_code":0,"result":{"stale":true}}'),
          });
        }
        const body = answer(p.opcode, p.body);
        const corrupt = isAlloc ? undefined : behavior.corruptNextReply;
        if (corrupt) {
          behavior.corruptNextReply = undefined;
          send(
            corrupt === "stream" ? Buffer.from("garbage!") : encodeTmpData(Buffer.from("?"), seq++),
          );
          continue;
        }
        if (body === "absent") {
          reply({
            opcode: p.opcode,
            ptype: PT.PULL_ACK,
            txid: p.txid,
            err: STATUS_NOT_IMPLEMENTED,
          });
          continue;
        }
        pending.set(`${p.opcode}:${p.txid}`, body);
        const { opcode, txid } = p;
        const respond = () => {
          if (behavior.pushMode === "ack") {
            reply({ opcode, ptype: PT.PUSH_ACK, txid });
          } else {
            chunk(opcode, txid, 0);
          }
        };
        const delay: Record<number, number> = {
          [OP_SCAN]: behavior.scanDelayMs,
          [OP_OPTIMIZE]: behavior.optimizeAckDelayMs,
        };
        const wait = (delay[opcode] ?? 0) + behavior.replyDelayMs;
        if (wait > 0) later(wait, respond);
        else respond();
      }
    });
    channel.on("error", () => {});
  }

  // --- SSH servers (one per host key set; sockets are injected) ---

  const onConnection = (
    client: Connection,
    info: { header: { versions: { software: string } } },
  ) => {
    stats.connections++;
    stats.clientSoftware = info.header.versions.software;
    connections.add(client);
    client.on("error", () => {});
    client.on("close", () => connections.delete(client));
    client.on("authentication", (ctx) => {
      if (ctx.method !== "password") return ctx.reject(["password"]);
      stats.authAttempts++;
      if (behavior.closeAfterPassword) return client.end();
      if (behavior.stallAfterPassword) return;
      if (
        behavior.rejectLogins ||
        ctx.username !== expectedUsername() ||
        ctx.password !== password
      ) {
        stats.authFailures++;
        return ctx.reject(["password"]);
      }
      stats.logins++;
      ctx.accept();
    });
    client.on("ready", () => {
      client.on("tcpip", (accept, reject, request) => {
        if (behavior.silentForward) return;
        if (request.destIP !== "127.0.0.1" || request.destPort !== 20002) return reject();
        stats.channels++;
        serveTmp(accept(), client);
      });
    });
  };

  const sshServers = (["a", "b"] as const).map((which) => {
    const keys: HostKeySet = hostKeySet(which);
    return new Server(
      { hostKeys: [keys.ecdsa, keys.rsa], ident: "dropbear_2020.81" },
      onConnection,
    );
  });
  const serverFor = (which: "a" | "b") => sshServers[which === "a" ? 0 : 1]!;

  const listener = net.createServer((socket) => {
    socket.on("error", () => {});
    // Small frames back and forth: Nagle plus delayed ACKs would add 40 ms each.
    socket.setNoDelay(true);
    if (Date.now() < lockedUntil) {
      stats.refusedConnections++;
      return socket.destroy();
    }
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    serverFor(behavior.hostKeySet).injectSocket(socket);
  });
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, FAKE_HOST, resolve);
  });
  const sshPort = (listener.address() as net.AddressInfo).port;

  // --- TDP responder ---

  const udp = dgram.createSocket("udp4");
  udp.on("error", () => {});
  udp.on("message", (request, rinfo) => {
    if (request.length < 16 || request[0] !== 2) return;
    stats.tdpRequests++;
    if (behavior.tdpSilent) return;
    const result = { ...fixtures.tdp, tmp_port: [sshPort], ...behavior.tdpOverrides };
    const body = Buffer.from(JSON.stringify({ error_code: 0, result }));
    const packet = Buffer.concat([Buffer.alloc(16), body]);
    packet[0] = 2;
    packet.writeUInt16BE(body.length, 4);
    request.copy(packet, 8, 8, 12); // the request's serial
    packet.writeUInt32BE(TMP_CRC_PLACEHOLDER, 12);
    packet.writeUInt32BE(crc32(packet), 12);
    udp.send(packet, rinfo.port, rinfo.address);
  });
  await new Promise<void>((resolve, reject) => {
    udp.once("error", reject);
    udp.bind(0, FAKE_HOST, resolve);
  });
  const tdpPort = udp.address().port;

  const fingerprints = (which: "a" | "b") => {
    const keys = hostKeySet(which);
    return { ecdsa: fingerprintOf(keys.ecdsa), rsa: fingerprintOf(keys.rsa) };
  };

  return {
    host: FAKE_HOST,
    sshPort,
    tdpPort,
    email,
    password,
    username: expectedUsername(),
    hostKeys: { a: fingerprints("a"), b: fingerprints("b") },
    behavior,
    set: (change) => void Object.assign(behavior, change),
    get stats() {
      return stats;
    },
    resetStats: () => {
      stats = newStats();
    },
    readState: (opcode) => reads.get(opcode),
    resetState: () => {
      reads = new Map(fixtures.reads);
      writesByOpcode = {};
      lockedUntil = 0;
      appUntil = 0;
    },
    openConnections: () => connections.size,
    shutPort(ms) {
      lockedUntil = Date.now() + ms;
      for (const c of connections) c.end();
    },
    appTakesSession(ms) {
      appUntil = Date.now() + ms;
      for (const kick of kicks) kick(16);
    },
    dropConnections: () => {
      for (const client of connections) client.end();
    },
    async stop() {
      for (const timer of timers) clearTimeout(timer);
      for (const client of connections) client.end();
      for (const socket of sockets) socket.destroy();
      udp.close();
      await new Promise<void>((resolve) => listener.close(() => resolve()));
    },
  } satisfies FakeDeco;
}
