"""Offline checks for deco_probe: framing matches pydeco-tmp and Zoogara's CRC; Tmp handles
keep-alives, foreign txids, fragmentation and NAKs. Run: uv run --with pytest pytest -q test_framing.py"""
import json
import struct
import zlib

import deco_probe as dp


def test_tmp5_crc_matches_zoogara_closed_form():
    payload = dp.biz(0x4006, dp.PT_PUSH, b'{"config_version":1}', 7)
    frame = dp.tmp5(payload, 3)
    zero = frame[:12] + b"\x00\x00\x00\x00" + frame[16:]
    assert struct.unpack(">I", frame[12:16])[0] == zlib.crc32(zero, 0xE63EB2DE) & 0xFFFFFFFF


def test_biz_header_layout():
    b = dp.biz(0x4012, 2, b"{}", 9)
    p = dp.parse_biz(b)
    assert (p["opcode"], p["ptype"], p["txid"], p["total"], p["body"]) == (0x4012, 2, 9, 2, b"{}")


class FakeChan:
    """Scripted router: replies to each request with prepared frames."""

    def __init__(self, script):
        self.script = script  # list of lists of frames, one list per request sent
        self.buf = b""
        self.sent = []

    def send(self, data):
        self.sent.append(data)
        if data == bytes([1, 1, 4, 0]):
            return
        p = dp.parse_biz(data[16:])
        for f in self.script.pop(0)(p):
            self.buf += f

    def recvn(self, n):
        out, self.buf = self.buf[:n], self.buf[n:]
        assert len(out) == n
        return out


def resp(op, tx, body, total=None, offset=0):
    return dp.tmp5(dp.biz(op, dp.PT_RESP, body, tx, offset)[:12] + struct.pack(">II", total if total is not None else len(body), offset) + body, 1)


def test_request_skips_keepalive_and_foreign_txid_and_pulls_fragments():
    full = json.dumps({"error_code": 0, "result": {"enable_ipv6": True}}).encode()
    a, b = full[:10], full[10:]
    script = [
        lambda p: [bytes([1, 1, 4, 0]), resp(0x4015, 99, b"{}"), resp(p["opcode"], p["txid"], a, total=len(full))],
        lambda p: [resp(p["opcode"], p["txid"], b, total=len(full), offset=len(a))],
    ]
    t = dp.Tmp(FakeChan(script))
    assert json.loads(t.request(0x4006))["result"]["enable_ipv6"] is True
    assert t.pushes == [0x4015]
    sent_bodies = [dp.parse_biz(s[16:]) for s in t.ch.sent if s != bytes([1, 1, 4, 0])]
    assert sent_bodies[0]["ptype"] == dp.PT_PUSH and b'"params"' not in sent_bodies[0]["body"]
    assert sent_bodies[1]["ptype"] == dp.PT_PULL and sent_bodies[1]["offset"] == len(a)


def test_reads_never_carry_params():
    for op, _ in dp.READ_OPCODES[:5]:
        sent = []
        ch = FakeChan([lambda p: [resp(p["opcode"], p["txid"], b'{"error_code":0}')]])
        dp.Tmp(ch).request(op)
        assert b'"params"' not in ch.sent[0]


def test_redaction():
    doc = {"ssid": "Home", "password": "hunter22", "mac": "AA-BB-CC-DD-EE-FF", "x": [{"psk_key": "k"}]}
    r = dp.redact(doc, ids=False)
    assert r["password"].startswith("<redacted") and r["x"][0]["psk_key"].startswith("<redacted") and r["ssid"] == "Home"
    r = dp.redact(doc, ids=True)
    assert r["ssid"].startswith("<id ") and r["mac"].startswith("MAC-")


def test_no_write_opcodes_in_sweep():
    writes = {0x4007, 0x4008, 0x4013, 0x4017, 0x4019, 0x40A1, 0x4209}
    assert not writes & {op for op, _ in dp.READ_OPCODES}


def _tdp_reply(result: dict, serial: int) -> bytes:
    body = json.dumps({"error_code": 0, "result": result}).encode()
    b = bytearray(16) + body
    b[0] = 2
    b[4:6] = struct.pack(">H", len(body))
    b[8:12] = struct.pack(">I", serial)
    b[12:16] = struct.pack(">I", dp._tdp_crc(bytes(b)))
    return bytes(b)


def test_tdp_request_matches_atlantis_layout():
    b = dp.tdp_request(0x01020304)
    assert b[0] == 2 and b[2:4] == b"\x00\x01" and b[6] == 0x21 and b[8:12] == bytes([1, 2, 3, 4])
    want = zlib.crc32(b[:12] + bytes([0x5A, 0x6B, 0x7C, 0x8D])) & 0xFFFFFFFF
    assert struct.unpack(">I", b[12:16])[0] == want


def test_tdp_parse_m5_fixture():
    """M5 reply recorded by Atlantis: port 20001, SHA-1 username, SSH allowed."""
    m5 = json.load(open(__file__.rsplit("/", 1)[0] + "/fixtures/tdp_m5_atlantis.json"))
    info = dp.tdp_info(dp.tdp_parse(_tdp_reply(m5, 77), 77))
    assert info == {"model": "M5", "role": "master", "ssh_access": True, "ssh_port": 20001,
                    "need_account_digest": True, "tps_banner": False}


def test_tdp_tls_only_and_tpap_port():
    info = dp.tdp_info({"tpap": {"port": 30001, "pake": {"v": 1}}})
    assert info["ssh_access"] is False and info["ssh_port"] == 30001


def test_push_ack_then_pull_flow():
    """deco-local/Atlantis flow: PUSH -> PUSH_ACK, PULL@0 -> PULL_ACK with the body."""
    full = json.dumps({"error_code": 0, "result": {"client_list": []}}).encode()

    def ack(p):
        return [dp.tmp5(dp.biz(p["opcode"], dp.PT_PUSH_ACK, b"", p["txid"]), 1)]

    script = [ack, lambda p: [resp(p["opcode"], p["txid"], full)]]
    ch = FakeChan(script)
    assert json.loads(dp.Tmp(ch).request(0x4012))["result"] == {"client_list": []}
    pulls = [dp.parse_biz(s[16:]) for s in ch.sent[1:]]
    assert pulls[0]["ptype"] == dp.PT_PULL and pulls[0]["offset"] == 0
