"""E2E (offline): fake dropbear (paramiko server) + fake tmpsvr behind direct-tcpip; run stage_tmp against it."""
import hashlib, json, socket, struct, sys, threading, tempfile
from pathlib import Path
import paramiko
import deco_probe as dp

EMAIL, PW = "Me@Example.com", "pw"
USER = hashlib.sha1(EMAIL.lower().encode()).hexdigest()
key = paramiko.RSAKey.generate(1024)
seen = {}

class S(paramiko.ServerInterface):
    def check_auth_password(self, u, p):
        seen["user"] = u
        return paramiko.AUTH_SUCCESSFUL if (u, p) == (USER, PW) else paramiko.AUTH_FAILED
    def get_allowed_auths(self, u): return "password"
    def check_channel_request(self, kind, cid): return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED
    def check_channel_direct_tcpip_request(self, cid, origin, dest):
        seen["dest"] = dest; return paramiko.OPEN_SUCCEEDED

def recvn(ch, n):
    b = b""
    while len(b) < n:
        c = ch.recv(n - len(b))
        if not c: raise EOFError
        b += c
    return b

def tmpsvr(ch):
    try:
        while True:
            h = recvn(ch, 16); ln = struct.unpack(">H", h[4:6])[0]; p = dp.parse_biz(recvn(ch, ln))
            if p["ptype"] == dp.PT_PUSH:
                ch.sendall(dp.tmp5(dp.biz(p["opcode"], dp.PT_PUSH_ACK, b"", p["txid"]), 1)); continue
            op = p["opcode"]
            if op == 1: body = b"0123456789abcdef0123456789abcdef"
            elif op == 0x4006: body = json.dumps({"error_code": 0, "result": {"enable_ipv6": False, "wan": {"password": "secret"}}}).encode()
            elif op == 0x4012: body = json.dumps({"error_code": 0, "result": {"client_list": [{"mac": "AA-BB-CC-DD-EE-FF"}]}}).encode()
            else:
                ch.sendall(dp.tmp5(struct.pack(">BBHBBHIII", 1, 2, op, 5, 12, p["txid"], 0, 0, 0), 1)); continue
            ch.sendall(dp.tmp5(dp.biz(op, dp.PT_RESP, body, p["txid"]), 1))
    except EOFError:
        pass

srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); srv.bind(("127.0.0.1", 0)); srv.listen(1)
port = srv.getsockname()[1]
def serve():
    c, _ = srv.accept(); t = paramiko.Transport(c); t.add_server_key(key); t.start_server(server=S())
    seen["client_banner"] = t.remote_version
    ch = t.accept(10); tmpsvr(ch)
threading.Thread(target=serve, daemon=True).start()



def test_stage_tmp_end_to_end(tmp_path, monkeypatch):
    monkeypatch.setattr(dp, "READ_OPCODES", ((0x4006, "network/ipv6/read"), (0x4012, "client/client_list/read"), (0x4999, "x/absent/read")))
    monkeypatch.setattr(dp, "REQUEST_GAP_S", 0)
    out = dp.Out(tmp_path, ids=False)
    tdp = {"ssh_port": port, "need_account_digest": True, "tps_banner": False, "ssh_access": True}
    res = dp.stage_tmp("127.0.0.1", EMAIL, PW, {port: True}, {}, tdp, "paramiko", out)
    assert res["available"] and res["lib"] == "paramiko"
    assert [o["opcode"] for o in res["ok"]] == ["0x4006", "0x4012"]
    assert res["failed"][0]["code"] == 12
    assert seen["client_banner"] == "SSH-2.0-JSCH-0.1.54"
    assert seen["user"] == USER and seen["dest"] == ("127.0.0.1", 20002)
    saved = json.loads((tmp_path / "tmp/0x4006_network.ipv6.read.json").read_text())
    assert saved["wan"]["password"].startswith("<redacted")
