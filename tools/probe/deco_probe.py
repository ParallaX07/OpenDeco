#!/usr/bin/env python3
# /// script
# requires-python = ">=3.14"
# dependencies = [
#   "ssh2-python>=1.2",
#   "paramiko>=3.4,<4",
#   "cryptography>=46",
#   "tplink-deco-api==2.2.0",
# ]
# ///
"""Deco feasibility probe: READ-ONLY.

Answers one question before anything gets built: what can this Deco be controlled through?

It never changes a setting. Every TMP request is sent without a "params" key (reads only), and
only opcodes classified read-only in a firmware-derived catalogue are sent. The web (luci) part uses
tplink-deco-api's capability probe, which only sends documented reads.

Stages (each one can be skipped):
  0. tdp     - TP-Link discovery (UDP 20002): model, role, TMP port, username rule, SSH banner type,
               and whether the Deco still accepts SSH or only TLS (TPAP). The Deco may keep its SSH
               port closed until it has seen this probe, so it always runs first.
  1. ports   - TCP connect to 22, 80, 443, 20001, 20002, 30001 (no data sent except SSH banners)
  2. ssh     - SSH pre-auth fingerprint: banner + the algorithms the server offers (no login)
  3. tmp     - ONE login over SSH to the app's TMP daemon, then sweep read-only opcodes
  4. luci    - only after the TMP login worked: ONE web login (https if open, else http, no second
               try) and every documented read. At most one password attempt per run.
If TDP gets no reply, the run stops before any login.

Protocol details are ported from t0mer/Atlantis (Go, tested on a Deco M5: TDP, JSch/TPS banners,
username digest rule, PUSH_ACK/PULL flow) and averagenative/deco-local (Python, X60).

Run (from this folder):
  uv run deco_probe.py --host 192.168.68.1
Credentials are read from DECO_EMAIL / DECO_PASSWORD, or prompted. They are never written to disk.
Output: probe-out/<timestamp>/  (report.md, summary.json, luci.json, tmp/<opcode>.json)
Secrets (Wi-Fi passwords, keys, tokens) are always redacted in the output. Use --redact-ids to also
hash MAC addresses and blank SSIDs/names before sharing the folder.
"""
from __future__ import annotations

import argparse
import dataclasses
import datetime as dt
import getpass
import hashlib
import json
import os
import re
import socket
import struct
import sys
import time
import zlib
from pathlib import Path
from typing import Any

HOST_DEFAULT = "192.168.68.1"
PORTS = (22, 80, 443, 20001, 20002, 30001)
TMP_LOCAL = ("127.0.0.1", 20002)
TMP_ORIGIN = ("127.0.0.1", 54321)
CRC_PLACEHOLDER = 0x5A6B7C8D
PT_PUSH, PT_PUSH_ACK, PT_PULL, PT_RESP = 2, 3, 4, 5
OP_ALLOC = 0x0001
REQUEST_GAP_S = 0.4  # ceiling: the firmware rejects bursts; 0.4 s keeps a 150-opcode sweep near 1-2 min

# Read-only TMP opcodes. Source: msageha/tplink-deco-be85-api catalog.py (recovered from the BE85
# FW 1.3.0 tmpsvr table, Effect.READ_ONLY only) plus four reads confirmed live by mthsg/pydeco-tmp.
# The M4 firmware has its own table: opcodes it lacks simply return an error, which is the point.
READ_OPCODES: tuple[tuple[int, str], ...] = (
    (0x4001, "component_list/mobile/read"),
    (0x4002, "component_list/bluetooth/read"),
    (0x4004, "network/wan_ipv4/read"),
    (0x4006, "network/ipv6/read"),
    (0x4009, "wireless/wlan/read"),
    (0x400A, "wireless/bridge/read"),
    (0x400C, "network/internet/read"),
    (0x400F, "device/device_list/read"),
    (0x4010, "device/speedtest/read"),
    (0x4012, "client/client_list/read"),
    (0x4014, "client/traffic_stat/list"),
    (0x4018, "client/black_list/list"),
    (0x401A, "device/led/read"),
    (0x4029, "smart_network/patrol_owner/list"),
    (0x40E1, "app/HOMECARE_OWNER_LIST_GET"),
    (0x402D, "smart_network/patrol_owner/get"),
    (0x402F, "smart_network/patrol_insights/get"),
    (0x4031, "smart_network/patrol_insights/history"),
    (0x4035, "smart_network/patrol_filter/table"),
    (0x4036, "smart_network/tm_qos/read"),
    (0x4039, "component_list/profile/read"),
    (0x403A, "smart_network/patrol_filter/list"),
    (0x403B, "security/info/read"),
    (0x403D, "security/history/get"),
    (0x4040, "iot_device/iotdevice/getlist"),
    (0x4049, "iot_device/iotdevice/get"),
    (0x404B, "iot_device/iotdevice/getlist_by_mod"),
    (0x404E, "network/wan_isp/get"),
    (0x4050, "iot_device/iotspace/getlist"),
    (0x4060, "iot_device/iotowner/getlist"),
    (0x4061, "network/mac_clone/read"),
    (0x4063, "network/vlan/read"),
    (0x4070, "iot_automation/iotoneclick/getlist"),
    (0x4079, "iot_automation/iotoneclick/get_history"),
    (0x4080, "iot_automation/iotautomation/get_tasklist"),
    (0x408C, "iot_automation/iotautomation/get_history"),
    (0x4092, "dhcp/dhcp_ap/read"),
    (0x4094, "device/signal_level_list/get"),
    (0x4097, "network/old_setting/read"),
    (0x4098, "wireless/wifi_status/read"),
    (0x40A0, "device/sysmode/read"),
    (0x40A3, "device/detect_mode/read"),
    (0x40B0, "nat/vs/getlist"),
    (0x40C0, "client/addr_reservation/getlist"),
    (0x40D0, "ddns/ddns/get"),
    (0x40F0, "smart_network/patrol_owner_avatar/get"),
    (0x4101, "device/eth_backhual_mode/read"),
    (0x4201, "security/category/read"),
    (0x4202, "security/rule/read"),
    (0x4208, "wireless/ieee80211r/read"),
    (0x420D, "pydeco/iptv_vlan/read"),
    (0x4211, "network/lan_ip/read"),
    (0x4213, "dhcp/dhcp_info/read"),
    (0x4215, "wps/status/get"),
    (0x4219, "smart_network/bandwidth/get"),
    (0x421B, "wireless/beamforming/read"),
    (0x421D, "nat/sip_alg/read"),
    (0x4224, "iptv/iptv/get"),
    (0x4226, "pydeco/mac_clone/read"),
    (0x422F, "device/speedinfo/read"),
    (0x4230, "ipv6_firewall/firewall/read"),
    (0x4234, "ipv6_firewall/client/read"),
    (0x4239, "ga_info/status/get"),
    (0x423A, "smart_network/white_list/get"),
    (0x423D, "client/lease/get"),
    (0x423E, "hybrid_mesh/hybrid_mesh_component/read"),
    (0x4240, "cwmp/cwmp/get"),
    (0x4242, "device/fixed_wan_port/get"),
    (0x4244, "device/fixed_mobile_bridge_port/get"),
    (0x424A, "network/upnp/read"),
    (0x4251, "wireless/bandwidth_enhance/read"),
    (0x4261, "smart_network/tmp_avira/tmp_get_secinfo"),
    (0x4265, "smart_network/tmp_avira/scanGet"),
    (0x4267, "smart_network/tmp_avira/tmp_get_secv2info"),
    (0x4270, "smart_network/tmp_avira/getOwnerInList"),
    (0x4276, "smart_network/tmp_avira/getInsightData"),
    (0x4278, "smart_network/tmp_avira/getFamilyTimeInfo"),
    (0x427C, "device/systime/read"),
    (0x427E, "cloud/auto_upgrade/read"),
    (0x428B, "smart_network/app_block_list/get"),
    (0x4293, "network/mac_clone_list/read"),
    (0x4294, "network/routes_static/getlist"),
    (0x4298, "network/routes_system/getlist"),
    (0x42B9, "usbshare/device/list"),
    (0x42BB, "usbshare/server/read"),
    (0x42E0, "device/reboot/read"),
    (0x42EC, "hybrid_mesh/hybrid_mesh_info/read"),
    (0x42EE, "hybrid_mesh/detect_mode/read"),
    (0x42F0, "wireless/bandwidth_switch/read"),
    (0x42F3, "smart_network/firewall/get"),
    (0x42F7, "device/led/list"),
    (0x4302, "client/client_isolation/read"),
    (0x4317, "device/device_resource/read"),
    (0x4318, "wireless/backhaul_optimization/read"),
    (0x4323, "smart_network/tmp_avira/get_allowed_websites"),
    (0x432B, "time_machine/info/read"),
    (0x4330, "smart_network/tmp_avira/ispGet"),
    (0x4340, "hybrid_mesh/setting/read"),
    (0x4342, "hybrid_mesh/hy_isp_profile_list/read"),
    (0x4348, "hybrid_mesh/hy_band_search/read"),
    (0x434B, "hybrid_mesh/hy_network_search/get_status"),
    (0x434D, "hybrid_mesh/setting/brief"),
    (0x4350, "hybrid_mesh/hy_cellular_data/read"),
    (0x4352, "hybrid_mesh/hy_pin/get"),
    (0x4357, "hybrid_mesh/hy_radio_frequency_info/read"),
    (0x4358, "hybrid_mesh/hy_sms/get_unread_count"),
    (0x4359, "hybrid_mesh/hy_sms/read"),
    (0x435D, "hybrid_mesh/hy_sms/get_send_result"),
    (0x4360, "vpn_server/server/read"),
    (0x4361, "vpn_server/single/read"),
    (0x4370, "vpn_client/config/read"),
    (0x4372, "vpn_client/server/load"),
    (0x4376, "afc/settings/read"),
    (0x4378, "smart_network/app_qos/get"),
    (0x437B, "smart_network/tmp_avira/get_sec_whitelist"),
    (0x437F, "telemetry_collect/telemetry_control/read"),
    (0x4381, "usbshare/device/list_all"),
    (0x4383, "usbshare/server/read_list"),
    (0x4385, "privacy_policy/privacy_policy/read"),
    (0x4390, "wireless/channel_limits/read"),
    (0x4394, "hybrid_mesh/hy_cell_lock_info/read"),
    (0x439B, "hybrid_mesh/hy_ext_antenna/read"),
    (0x43A0, "wireless/smart_antenna/read"),
    (0x43A6, "combo_port/list/read"),
    (0x43AB, "iot_device/matter/check_node_status"),
    (0x43B0, "wireless/mlo_network/read"),
    (0x43B5, "wireless/ofdma/read"),
    (0x43B9, "wifidog/portal_content/read"),
    (0x43BE, "camera_security/camera_security/get"),
    (0x43C0, "device/eco_mode/read"),
    (0x43C2, "wireless/wifi_schedule/read"),
    (0x43C4, "pydeco/blocked_period/read"),
    (0x43C7, "eco_mode/eco_mode/get_period"),
    (0x43CA, "eco_mode/eco_mode/read"),
    (0x43CC, "eco_mode/eco_mode/get_device"),
    (0x43D0, "network/wan_dohdot/read"),
    (0x43E0, "internet_backup/internet_backup/get"),
    (0x43E2, "internet_backup/hotspot/get"),
    (0x4401, "client/apply_list/get_mode"),
    (0x4403, "client/white_list/get_white_list"),
    (0x4406, "client/apply_list/get_apply_list"),
)

# Opcodes the probe must never send: the project denylist + guarded tier (docs/safety.md), plus reads
# that make the Deco contact TP-Link's cloud or touch accounts/keys (removed from the sweep after the audit).
DENY_OPCODES: frozenset[int] = frozenset({
    0x401D, 0x4205, 0x400B, 0x401F, 0x4020, 0x4021, 0x4206, 0x420B, 0x4332, 0x4333, 0x4335, 0x4388,
    0x4022, 0x4023, 0x4217, 0x4038, 0x4218, 0x4253, 0x422A, 0x4247, 0x4248, 0x40A1, 0x40A2, 0x43D2,
    0x438A, 0x438B, 0x42ED, 0x4511, 0x43EB, 0x43ED, 0x428F, 0x422E, 0x42F5, 0x4047, 0x4237, 0x4291,
    0x434E, 0x40A9,  # denylist
    0x4005, 0x4007, 0x4008, 0x4016, 0x404F, 0x4058, 0x4059, 0x405A, 0x407C, 0x4093, 0x4212, 0x4214,
    0x420E, 0x4225, 0x4227, 0x4243, 0x42EB, 0x42E1, 0x427F,  # guarded (writes)
    0x401C, 0x401E, 0x4228, 0x4222, 0x424E, 0x4229, 0x4280, 0x43C6, 0x43BB, 0x436D, 0x436E,  # cloud/account/key reads
})


def check_read_opcodes(ops: Any) -> None:
    for op, name in ops:
        if not 0x4000 <= op <= 0x7FFF or op in DENY_OPCODES:
            raise SystemExit(f"refusing to run: 0x{op:04X} ({name}) is denylisted or outside 0x4000-0x7FFF")


check_read_opcodes(READ_OPCODES)

SECRET_KEY_RE = re.compile(r"(pass|psk|key|secret|token|stok|pin|cookie|credential|private)", re.I)
MAC_RE = re.compile(r"\b([0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}\b")
ID_KEY_RE = re.compile(r"(ssid|name|nickname|hostname|email|owner)", re.I)


# --------------------------------------------------------------------------------------- output
def redact(obj: Any, ids: bool, key: str = "") -> Any:
    if isinstance(obj, dict):
        return {k: redact(v, ids, k) for k, v in obj.items()}
    if isinstance(obj, list):
        return [redact(v, ids, key) for v in obj]
    if isinstance(obj, str):
        if key and SECRET_KEY_RE.search(key) and obj not in ("", "none", "None"):
            return f"<redacted len={len(obj)}>"
        if ids:
            if key and ID_KEY_RE.search(key) and obj:
                return f"<id {hashlib.sha256(obj.encode()).hexdigest()[:8]}>"
            return MAC_RE.sub(lambda m: "MAC-" + hashlib.sha256(m.group(0).upper().encode()).hexdigest()[:8], obj)
    return obj


class Out:
    def __init__(self, root: Path, ids: bool):
        self.root = root
        self.ids = ids
        root.mkdir(parents=True, exist_ok=True)
        self.lines: list[str] = []

    def save(self, rel: str, data: Any) -> None:
        p = self.root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(redact(data, self.ids), indent=2, ensure_ascii=False, default=str))

    def log(self, line: str = "") -> None:
        print(line, flush=True)
        self.lines.append(line)



# --------------------------------------------------------------------------------------- stage 0
TDP_PORT = 20002


def _tdp_crc(pkt: bytes) -> int:
    b = bytearray(pkt)
    b[12:16] = struct.pack(">I", CRC_PLACEHOLDER)
    return zlib.crc32(bytes(b)) & 0xFFFFFFFF


def tdp_request(serial: int) -> bytes:
    """Atlantis internal/deco/tmp/tdp: version 2, opcode 1 (discover), unicast flag 0x21."""
    b = bytearray(16)
    b[0] = 2
    b[2:4] = struct.pack(">H", 1)
    b[6] = 0x21
    b[8:12] = struct.pack(">I", serial)
    b[12:16] = struct.pack(">I", _tdp_crc(bytes(b)))
    return bytes(b)


def tdp_parse(b: bytes, serial: int) -> dict[str, Any]:
    if len(b) < 16 or b[0] != 2 or struct.unpack(">I", b[8:12])[0] != serial:
        raise ValueError("reply does not match the request")
    if struct.unpack(">I", b[12:16])[0] != _tdp_crc(b):
        raise ValueError("reply checksum mismatch")
    n = struct.unpack(">H", b[4:6])[0]
    env = json.loads(b[16:16 + n])
    if env.get("error_code", 0) != 0:
        raise ValueError(f"error_code {env.get('error_code')}")
    return env.get("result") or {}


def tdp_info(raw: dict[str, Any]) -> dict[str, Any]:
    tpap = raw.get("tpap") or None
    ssh_ok = tpap is None or not (tpap.get("pake") or tpap.get("noc"))
    if tpap and tpap.get("port"):
        port = tpap["port"]
    elif raw.get("tmp_port"):
        port = raw["tmp_port"][0]
    else:
        port = 22
    return {"model": raw.get("device_model"), "role": raw.get("role"), "ssh_access": ssh_ok,
            "ssh_port": port, "need_account_digest": bool(raw.get("need_account_digest")),
            "tps_banner": raw.get("banner_type") == 1 or raw.get("ssh_banner_type") == 1}


def stage_tdp(host: str, out: Out) -> dict[str, Any]:
    out.log("## 0. Discovery (TDP, UDP 20002)")
    serial = int.from_bytes(os.urandom(4), "big") & 0x0FFFFFFF
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.settimeout(3)
        for _ in range(2):
            s.sendto(tdp_request(serial), (host, TDP_PORT))
            try:
                while True:
                    data, _addr = s.recvfrom(8192)
                    try:
                        raw = tdp_parse(data, serial)
                    except ValueError:
                        continue
                    info = tdp_info(raw)
                    out.save("tdp.json", {"info": info, "raw": raw})
                    for k, v in info.items():
                        out.log(f"- {k}: {v}")
                    return info
            except TimeoutError:
                continue
    out.log("- no reply")
    return {}


# --------------------------------------------------------------------------------------- stage 1
def stage_ports(host: str, out: Out, extra: tuple[int, ...] = ()) -> dict[int, bool]:
    out.log("\n## 1. Ports")
    res: dict[int, bool] = {}
    for port in dict.fromkeys(PORTS + extra):
        try:
            with socket.create_connection((host, port), timeout=3):
                res[port] = True
        except OSError:
            res[port] = False
        out.log(f"- {port}: {'open' if res[port] else 'closed'}")
    return res


# --------------------------------------------------------------------------------------- stage 2
def _read_ssh_packet(sock: socket.socket) -> bytes:
    def recvn(n: int) -> bytes:
        b = b""
        while len(b) < n:
            c = sock.recv(n - len(b))
            if not c:
                raise OSError("closed")
            b += c
        return b
    plen = struct.unpack(">I", recvn(4))[0]
    rest = recvn(plen)
    pad = rest[0]
    return rest[1:plen - pad]


def ssh_fingerprint(host: str, port: int) -> dict[str, Any]:
    """Banner + server KEXINIT name-lists. No authentication, no key exchange completed."""
    info: dict[str, Any] = {"port": port}
    with socket.create_connection((host, port), timeout=5) as s:
        s.settimeout(5)
        banner = b""
        while not banner.endswith(b"\n"):
            c = s.recv(1)
            if not c:
                break
            banner += c
        info["banner"] = banner.decode("ascii", "replace").strip()
        s.sendall(b"SSH-2.0-deco_probe_1.0\r\n")
        payload = _read_ssh_packet(s)
        if payload[0] != 20:
            info["error"] = f"expected KEXINIT, got msg {payload[0]}"
            return info
        off = 17
        names = ["kex", "hostkey", "cipher_c2s", "cipher_s2c", "mac_c2s", "mac_s2c", "comp_c2s", "comp_s2c"]
        for n in names:
            ln = struct.unpack(">I", payload[off:off + 4])[0]
            info[n] = payload[off + 4:off + 4 + ln].decode().split(",")
            off += 4 + ln
    return info


def stage_ssh(host: str, ports: dict[int, bool], out: Out) -> dict[int, dict]:
    out.log("\n## 2. SSH fingerprint (no login)")
    res: dict[int, dict] = {}
    for port in [p for p in ports if p not in (80, 443, 20002, 30001)]:
        if not ports.get(port):
            continue
        try:
            fp = ssh_fingerprint(host, port)
        except Exception as e:  # noqa: BLE001
            fp = {"port": port, "error": f"{type(e).__name__}: {e}"}
        res[port] = fp
        out.log(f"- port {port}: {fp.get('banner', fp.get('error'))}")
        for k in ("kex", "hostkey", "cipher_c2s", "mac_c2s"):
            if k in fp:
                out.log(f"  - {k}: {', '.join(fp[k])}")
    out.save("ssh_fingerprint.json", res)
    return res


# --------------------------------------------------------------------------------------- stage 3
def _lenient_ssl() -> None:
    """Old Deco firmware may only speak TLS 1.0/1.1 or weak ciphers on 443."""
    import ssl
    from tplink_deco_api.auth import transport as t
    orig_init = t.HttpTransport.__init__

    def init(self, *a, **kw):  # type: ignore[no-untyped-def]
        orig_init(self, *a, **kw)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        ctx.minimum_version = ssl.TLSVersion.MINIMUM_SUPPORTED
        try:
            ctx.set_ciphers("ALL:@SECLEVEL=0")
        except ssl.SSLError:
            pass
        self._ssl_ctx = ctx
    t.HttpTransport.__init__ = init


def _use_http() -> None:
    from tplink_deco_api import endpoints as ep
    ep.login_url = lambda host, form: f"http://{host}/cgi-bin/luci/;stok=/login?form={form}"
    ep.admin_url = lambda host, stok, path, form: f"http://{host}/cgi-bin/luci/;stok={stok}/{path}?form={form}"


def stage_luci(host: str, password: str, ports: dict[int, bool], out: Out) -> dict[str, Any]:
    out.log("\n## 4. Web API (luci)")
    try:
        from tplink_deco_api import DecoClient
    except ImportError as e:
        out.log(f"- skipped: tplink-deco-api not importable ({e})")
        return {"skipped": str(e)}
    _lenient_ssl()
    # One scheme, one login: https if open, else http. Any failure stops luci (lockout risk).
    schemes = ["https"] if ports.get(443) else ["http"] if ports.get(80) else []
    last_err = ""
    for scheme in schemes:
        if scheme == "http":
            _use_http()
        try:
            with DecoClient(host, "admin", password, timeout=15) as deco:
                caps = deco.capabilities.probe(interval=REQUEST_GAP_S)
                rows = [dataclasses.asdict(c) for c in caps]
                ok = [r for r in rows if r["status"] in ("ok", "empty")]
                samples: dict[str, Any] = {}
                for r in ok:
                    if r["status"] != "ok" or r["operation"] not in ("read", "load", "get"):
                        continue
                    try:
                        samples[f"{r['path']}?form={r['form']}&op={r['operation']}"] = deco.request(
                            r["path"], r["form"], {"operation": r["operation"], "params": {"device_mac": "default"}})
                        time.sleep(REQUEST_GAP_S)
                    except Exception as e:  # noqa: BLE001
                        samples[f"{r['path']}?form={r['form']}"] = {"__error__": str(e)}
                out.save("luci.json", {"scheme": scheme, "capabilities": rows})
                out.save("luci_samples.json", samples)
                out.log(f"- login OK over {scheme}")
                out.log(f"- {len(ok)}/{len(rows)} documented reads answered "
                        f"({sum(r['status'] == 'absent' for r in rows)} absent, "
                        f"{sum(r['status'] == 'error' for r in rows)} errors)")
                return {"scheme": scheme, "answered": len(ok), "total": len(rows)}
        except Exception as e:  # noqa: BLE001
            last_err = f"{scheme}: {type(e).__name__}: {e}"
            out.log(f"- {last_err}")
            out.log("- not retrying the web login (one password attempt per run)")
            break
    return {"error": last_err}


# --------------------------------------------------------------------------------------- stage 4
class TmpError(Exception):
    def __init__(self, msg: str, code: int | None = None):
        super().__init__(msg)
        self.code = code


def tmp5(payload: bytes, seq: int) -> bytes:
    base = struct.pack(">BBBBHBBI", 1, 1, 5, 0, len(payload), 0, 0, seq)
    crc = zlib.crc32(base + struct.pack(">I", CRC_PLACEHOLDER) + payload) & 0xFFFFFFFF
    return base + struct.pack(">I", crc) + payload


def biz(opcode: int, ptype: int, body: bytes, txid: int, offset: int = 0) -> bytes:
    crc = zlib.crc32(body) & 0xFFFFFFFF if body else 0
    return struct.pack(">BBHBBHIII", 1, 2, opcode, ptype, 0, txid, crc, len(body), offset) + body


def parse_biz(p: bytes) -> dict[str, Any]:
    (_, _v, opcode, ptype, err, txid, _crc, total, offset) = struct.unpack_from(">BBHBBHIII", p, 0)
    return {"opcode": opcode, "ptype": ptype, "err": err, "txid": txid, "total": total,
            "offset": offset, "body": p[20:]}


class ChannelError(Exception):
    """Channel setup failed. creds_sent says whether the password already went out (then never retry)."""

    def __init__(self, msg: str, creds_sent: bool):
        super().__init__(msg)
        self.creds_sent = creds_sent


class Channel:
    """Byte pipe over an SSH direct-tcpip channel; libssh2 or paramiko underneath."""

    def __init__(self, host: str, port: int, email: str, password: str, lib: str, digest: bool = True,
                 tps_banner: bool = False, timeout: int = 15):
        self.lib = lib
        self.creds_sent = False
        try:
            self._open(host, port, email, password, digest, tps_banner, timeout)
        except Exception as e:
            self.close()  # don't leave a logged-in session or socket behind on a half-open channel
            raise ChannelError(f"{type(e).__name__}: {e}", self.creds_sent) from e

    def _open(self, host: str, port: int, email: str, password: str, digest: bool, tps_banner: bool,
              timeout: int) -> None:
        lib = self.lib
        e = email.strip().lower()
        user = hashlib.sha1(e.encode()).hexdigest() if digest else e
        self.sock = socket.create_connection((host, port), timeout=timeout)
        if lib == "ssh2":
            from ssh2.session import Session
            self.sess = Session()
            self.sess.set_timeout(timeout * 1000)
            self.sess.handshake(self.sock)
            self.hostkey_sha256 = hashlib.sha256(self.sess.hostkey()[0]).hexdigest()
            self.creds_sent = True
            self.sess.userauth_password(decided password)  # ONE attempt
            self.chan = self.sess.direct_tcpip_ex(TMP_LOCAL[0], TMP_LOCAL[1], *TMP_ORIGIN)
        else:
            import paramiko
            self.tr = paramiko.Transport(self.sock)
            # The app is JSch 0.1.54; some firmware checks the banner (TDP banner_type 1 = TPS).
            self.tr.local_version = ("TPS" if tps_banner else "SSH") + "-2.0-JSCH-0.1.54"
            self.tr.start_client(timeout=timeout)
            self.hostkey_sha256 = hashlib.sha256(self.tr.get_remote_server_key().asbytes()).hexdigest()
            self.creds_sent = True
            self.tr.auth_password(decided password)
            self.chan = self.tr.open_channel("direct-tcpip", TMP_LOCAL, TMP_ORIGIN, timeout=timeout)
            self.chan.settimeout(timeout)

    def send(self, data: bytes) -> None:
        if self.lib == "ssh2":
            self.chan.write(data)
        else:
            self.chan.sendall(data)

    def recvn(self, n: int) -> bytes:
        buf = b""
        while len(buf) < n:
            if self.lib == "ssh2":
                rc, chunk = self.chan.read(n - len(buf))
                if rc < 0:
                    raise TmpError(f"libssh2 read error {rc}")
            else:
                chunk = self.chan.recv(n - len(buf))
            if not chunk:
                raise TmpError(f"channel closed ({len(buf)}/{n} bytes)")
            buf += chunk
        return buf

    def close(self) -> None:
        for f in ("chan", "sess", "tr", "sock"):
            o = getattr(self, f, None)
            try:
                if f == "sess" and o is not None:
                    o.disconnect()
                elif o is not None and hasattr(o, "close"):
                    o.close()
            except Exception:  # noqa: BLE001, S110
                pass


class Tmp:
    def __init__(self, ch: Channel):
        self.ch = ch
        self.seq = 1
        self.txid = 0
        self.pushes: list[int] = []

    def _read_tmp5(self) -> bytes:
        while True:
            head = self.ch.recvn(4)
            typ = head[2]
            if typ == 4:
                self.ch.send(bytes([1, 1, 4, 0]))
                continue
            if typ == 2:
                continue
            if typ == 5:
                rest = self.ch.recvn(12)
                length = struct.unpack(">H", (head + rest)[4:6])[0]
                return self.ch.recvn(length)
            raise TmpError(f"unexpected TMP type {typ}")

    def request(self, opcode: int) -> bytes:
        tx = self.txid
        self.txid = (self.txid + 1) & 0xFFFF
        body = b"" if opcode == OP_ALLOC else json.dumps(
            {"config_version": int(time.time() * 1000)}, separators=(",", ":")).encode()  # no "params": read
        self.ch.send(tmp5(biz(opcode, PT_PUSH, body, tx), self.seq))
        self.seq += 1
        data = bytearray()
        while True:
            raw = self._read_tmp5()
            if not raw:
                raise TmpError(f"empty frame (NAK) for 0x{opcode:04X}")
            p = parse_biz(raw)
            if p["txid"] != tx or p["opcode"] != opcode:
                self.pushes.append(p["opcode"])
                continue
            if p["err"] != 0:
                raise TmpError(f"business err {p['err']}", p["err"])
            if p["ptype"] == PT_PUSH_ACK:
                # Some firmware acks the push and waits for PULLs (deco-local, Atlantis); others
                # answer with PULL_ACK directly (pydeco). Handle both.
                self._pull(opcode, tx, 0)
                continue
            data += p["body"]
            if p["total"] == 0 or len(data) >= p["total"]:
                return bytes(data)
            self._pull(opcode, tx, len(data))

    def _pull(self, opcode: int, tx: int, offset: int) -> None:
        self.ch.send(tmp5(biz(opcode, PT_PULL, b"", tx, offset=offset), self.seq))
        self.seq += 1


def stage_tmp(host: str, email: str, password: str, ports: dict[int, bool], ssh: dict[int, dict],
              tdp: dict[str, Any], lib: str, out: Out) -> dict[str, Any]:
    check_read_opcodes(READ_OPCODES)
    out.log("\n## 3. App protocol (TMP over SSH)")
    if tdp and not tdp.get("ssh_access", True):
        out.log("- TDP says this Deco only accepts TP-Link's TLS transport (TPAP): SSH path closed")
        return {"available": False, "tls_only": True}
    cand = [p for p in ([tdp["ssh_port"]] if tdp.get("ssh_port") else []) + [20001, 22] if ports.get(p)]
    if not cand:
        out.log("- no SSH port open: TMP-over-SSH not available on this firmware")
        return {"available": False}
    port = cand[0]
    digest = tdp.get("need_account_digest", True) if tdp else True
    libs = [lib] if lib != "auto" else ["paramiko", "ssh2"]  # 2nd lib only if nothing was sent to the Deco yet
    ch = None
    errors: list[str] = []
    for lb in libs:
        try:
            out.log(f"- connecting to port {port} with {lb} (single login attempt)")
            ch = Channel(host, port, email, password, lb, digest=digest,
                         tps_banner=bool(tdp.get("tps_banner")))
            break
        except Exception as e:  # noqa: BLE001
            msg = f"{lb}: {e}"
            errors.append(msg)
            out.log(f"  - failed: {msg}")
            # Once the password has been sent (or if unsure), never try again with another library.
            sent = getattr(e, "creds_sent", True)
            if "authentication" in msg.lower() or "password" in msg.lower():
                out.log("  - authentication rejected: not retrying (lockout risk). Check DECO_EMAIL/DECO_PASSWORD.")
                return {"available": False, "port": port, "errors": errors, "auth_failed": True}
            if sent:
                out.log("  - login attempt already sent: not trying another SSH library (lockout risk)")
                return {"available": False, "port": port, "errors": errors, "creds_sent": True}
    if ch is None:
        return {"available": False, "port": port, "errors": errors}
    t = Tmp(ch)
    result: dict[str, Any] = {"available": True, "port": port, "lib": ch.lib, "hostkey_sha256": ch.hostkey_sha256}
    try:
        token = t.request(OP_ALLOC).decode("ascii", "replace")
        result["alloc_token_len"] = len(token)
        out.log(f"- login + ALLOC OK (lib={ch.lib}, host key sha256 {ch.hostkey_sha256[:16]}...)")
        ok, empty, failed = [], [], []
        for i, (op, name) in enumerate(READ_OPCODES):
            time.sleep(REQUEST_GAP_S)
            try:
                raw = t.request(op)
                doc: Any = json.loads(raw.decode("utf-8", "replace")) if raw else None
                ec = doc.get("error_code") if isinstance(doc, dict) else None
                if ec not in (None, 0):
                    failed.append({"opcode": f"0x{op:04X}", "name": name, "error_code": ec})
                    continue
                res = doc.get("result", doc) if isinstance(doc, dict) else doc
                (ok if res else empty).append({"opcode": f"0x{op:04X}", "name": name})
                out.save(f"tmp/0x{op:04X}_{name.replace('/', '.')}.json", res)
            except TmpError as e:
                failed.append({"opcode": f"0x{op:04X}", "name": name, "error": str(e), "code": e.code})
                if "closed" in str(e) or "read error" in str(e):
                    out.log(f"- channel lost at 0x{op:04X} ({e}); stopping sweep after {i} opcodes")
                    break
            if (i + 1) % 25 == 0:
                out.log(f"  - {i + 1}/{len(READ_OPCODES)} swept")
        result.update(ok=ok, empty=empty, failed=failed, pushes_seen=sorted({f"0x{x:04X}" for x in t.pushes}))
        out.log(f"- {len(ok)} opcodes returned data, {len(empty)} empty, {len(failed)} rejected/absent")
    except TmpError as e:
        result["error"] = str(e)
        out.log(f"- TMP session error: {e}")
    finally:
        ch.close()
    out.save("tmp_summary.json", result)
    return result


# --------------------------------------------------------------------------------------- verdict
KEY_FEATURES = {
    "IPv6": [0x4006],
    "Client list": [0x4012],
    "Blocked list": [0x4018],
    "Wi-Fi (host+guest)": [0x4009],
    "Parental controls (HomeCare owners)": [0x4029, 0x40E1],
    "Parental controls (HomeShield/Avira)": [0x4270, 0x4278],
    "QoS / priority": [0x4036, 0x4219],
    "DHCP reservations": [0x40C0],
    "Port forwarding": [0x40B0],
    "Deco nodes": [0x400F],
}


def verdict(ports: dict, luci: dict, tmp: dict, out: Out) -> None:
    out.log("\n## Verdict")
    have = {int(x["opcode"], 16) for x in tmp.get("ok", []) + tmp.get("empty", [])}
    if tmp.get("available") and have:
        out.log("- TMP: WORKS. The app's protocol is reachable; parity path is open.")
        for feat, ops in KEY_FEATURES.items():
            mark = "yes" if any(o in have for o in ops) else "no"
            out.log(f"  - {feat}: {mark}")
    elif tmp.get("auth_failed"):
        out.log("- TMP: login rejected. Fix credentials, wait 15 min, rerun with --only tmp.")
    else:
        out.log("- TMP: NOT reachable this way. See errors above; the plan falls back to luci-only "
                "(or OpenWrt) - consult the advisor before Phase 1.")
    if luci.get("answered"):
        out.log(f"- luci: WORKS over {luci['scheme']} ({luci['answered']}/{luci['total']} reads).")
    else:
        out.log(f"- luci: not working ({luci.get('error') or luci.get('skipped')}).")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default=os.environ.get("DECO_HOST", HOST_DEFAULT))
    ap.add_argument("--only", choices=["tdp", "ports", "ssh", "luci", "tmp"], action="append",
                    help="run only these stages (repeatable); tdp and ports always run")
    ap.add_argument("--ssh-lib", choices=["auto", "paramiko", "ssh2"], default="auto",
                    help="auto = paramiko 3.x (sets the JSch banner), then libssh2")
    ap.add_argument("--redact-ids", action="store_true", help="also hash MACs and blank names/SSIDs")
    ap.add_argument("--out", default="probe-out")
    a = ap.parse_args()
    stages = set(a.only or ["ssh", "luci", "tmp"])
    if "luci" in stages:
        stages.add("tmp")  # luci only runs after a successful TMP login in the same run

    out = Out(Path(a.out) / dt.datetime.now().strftime("%Y%m%d-%H%M%S"), a.redact_ids)
    out.log(f"# Deco probe - {a.host} - {dt.datetime.now().isoformat(timespec='seconds')}")
    out.log("Read-only. Close the Deco app on your phone while this runs.\n")

    tdp = stage_tdp(a.host, out)
    ports = stage_ports(a.host, out, (tdp["ssh_port"],) if tdp.get("ssh_port") else ())
    ssh = stage_ssh(a.host, ports, out) if "ssh" in stages or "tmp" in stages else {}
    luci: dict[str, Any] = {"skipped": "not requested"}
    tmp: dict[str, Any] = {}
    if "tmp" in stages and not tdp:
        out.log("\nTDP got no reply: not logging in (the Deco's discovery answer is needed first). "
                "Check --host and that this machine is on the Deco's LAN, then rerun.")
        tmp = {"available": False, "no_tdp": True}
        luci = {"skipped": "no TDP reply"}
    elif "tmp" in stages:
        email = os.environ.get("DECO_EMAIL") or input("TP-Link ID email: ")
        password = os.environ.get("DECO_PASSWORD") or getpass.getpass("TP-Link ID password: ")
        tmp = stage_tmp(a.host, email, password, ports, ssh, tdp, a.ssh_lib, out)
        if "luci" in stages:
            if tmp.get("available"):
                luci = stage_luci(a.host, password, ports, out)
            else:
                luci = {"skipped": "TMP login did not succeed"}
    verdict(ports, luci, tmp, out)
    out.save("summary.json", {"host": a.host, "tdp": tdp, "ports": ports, "ssh": ssh, "luci": luci,
                              "tmp": {k: v for k, v in tmp.items() if k not in ("ok", "empty", "failed")}})
    (out.root / "report.md").write_text("\n".join(out.lines) + "\n")
    print(f"\nWrote {out.root}/ (report.md is the part to share)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
