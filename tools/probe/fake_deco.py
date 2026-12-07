"""Offline fake Deco for testing the probe and the TS spike: TDP responder (UDP) + dropbear-like
SSH server (paramiko) + tmpsvr behind direct-tcpip. Uses the M5 TDP reply Atlantis recorded.
    uv run --python 3.14 --with "paramiko<4" fake_deco.py --ssh-port 2201 --tdp-port 20202
Credentials: test@example.com / pw"""
import argparse, hashlib, json, socket, struct, threading
from pathlib import Path
import paramiko
import deco_probe as dp

EMAIL, PW = "test@example.com", "pw"
USER = hashlib.sha1(EMAIL.encode()).hexdigest()
READS = {0x400F: {"device_list": [{"device_model": "M4R", "role": "master"}]},
         0x4012: {"client_list": [{"mac": "02-00-00-00-00-01", "name": "cGhvbmU="}]},
         0x4006: {"enable_ipv6": False}}


class Srv(paramiko.ServerInterface):
    def check_auth_password(self, u, p): return paramiko.AUTH_SUCCESSFUL if (u, p) == (USER, PW) else paramiko.AUTH_FAILED
    def get_allowed_auths(self, u): return "password"
    def check_channel_request(self, kind, cid): return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED
    def check_channel_direct_tcpip_request(self, cid, o, d):
        return paramiko.OPEN_SUCCEEDED if d == ("127.0.0.1", 20002) else paramiko.OPEN_FAILED_CONNECT_FAILED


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
            h = recvn(ch, 16); p = dp.parse_biz(recvn(ch, struct.unpack(">H", h[4:6])[0]))
            op = p["opcode"]
            if p["ptype"] == dp.PT_PUSH:
                ch.sendall(dp.tmp5(dp.biz(op, dp.PT_PUSH_ACK, b"", p["txid"]), 1)); continue
            if op == 1: body = b"0" * 32
            elif op in READS: body = json.dumps({"error_code": 0, "result": READS[op]}).encode()
            else:
                ch.sendall(dp.tmp5(struct.pack(">BBHBBHIII", 1, 2, op, 5, 12, p["txid"], 0, 0, 0), 1)); continue
            ch.sendall(dp.tmp5(dp.biz(op, dp.PT_RESP, body, p["txid"]), 1))
    except (EOFError, OSError):
        pass


def ssh_loop(port, key):
    srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); srv.bind(("127.0.0.1", port)); srv.listen(4)
    while True:
        c, _ = srv.accept()
        def handle(c=c):
            t = paramiko.Transport(c); t.add_server_key(key); t.start_server(server=Srv())
            print("client banner:", t.remote_version, flush=True)
            ch = t.accept(15)
            if ch: tmpsvr(ch)
        threading.Thread(target=handle, daemon=True).start()


def tdp_loop(port, ssh_port):
    m5 = json.loads((Path(__file__).parent / "fixtures/tdp_m5_atlantis.json").read_text()) | {"tmp_port": [ssh_port], "device_model": "M4R"}
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.bind(("127.0.0.1", port))
    while True:
        data, addr = s.recvfrom(64)
        serial = struct.unpack(">I", data[8:12])[0]
        body = json.dumps({"error_code": 0, "result": m5}).encode()
        b = bytearray(16) + body; b[0] = 2; b[4:6] = struct.pack(">H", len(body)); b[8:12] = struct.pack(">I", serial)
        b[12:16] = struct.pack(">I", dp._tdp_crc(bytes(b))); s.sendto(bytes(b), addr)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("--ssh-port", type=int, default=2201); ap.add_argument("--tdp-port", type=int, default=20202)
    a = ap.parse_args()
    threading.Thread(target=tdp_loop, args=(a.tdp_port, a.ssh_port), daemon=True).start()
    print(f"fake Deco: ssh 127.0.0.1:{a.ssh_port}, tdp udp {a.tdp_port}", flush=True)
    ssh_loop(a.ssh_port, paramiko.RSAKey.generate(1024))
