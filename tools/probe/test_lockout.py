"""Offline: one password attempt per run, TDP gate, and the read-opcode denylist filter."""
import hashlib, socket, sys, threading
import paramiko
import pytest
import deco_probe as dp

EMAIL, PW = "Me@Example.com", "pw"
USER = hashlib.sha1(EMAIL.lower().encode()).hexdigest()
KEY = paramiko.RSAKey.generate(1024)


class Srv(paramiko.ServerInterface):
    def __init__(self, attempts):
        self.attempts = attempts

    def check_auth_password(self, u, p):
        self.attempts.append((u, p))
        return paramiko.AUTH_SUCCESSFUL if (u, p) == (USER, PW) else paramiko.AUTH_FAILED

    def get_allowed_auths(self, u): return "password"
    def check_channel_request(self, kind, cid): return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED


def fake_ssh():
    """Accepts any number of connections; records every password attempt."""
    attempts: list = []
    srv = socket.socket()
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", 0))
    srv.listen(4)

    def loop():
        while True:
            try:
                c, _ = srv.accept()
            except OSError:
                return
            t = paramiko.Transport(c)
            t.add_server_key(KEY)
            try:
                t.start_server(server=Srv(attempts))
            except Exception:
                pass

    threading.Thread(target=loop, daemon=True).start()
    return srv, attempts


def test_wrong_password_is_one_attempt_even_with_auto_lib(tmp_path):
    srv, attempts = fake_ssh()
    port = srv.getsockname()[1]
    out = dp.Out(tmp_path, ids=False)
    tdp = {"ssh_port": port, "need_account_digest": True, "tps_banner": False, "ssh_access": True}
    res = dp.stage_tmp("127.0.0.1", EMAIL, "wrong", {port: True}, {}, tdp, "auto", out)
    srv.close()
    assert res["auth_failed"] and not res["available"]
    assert len(attempts) == 1  # no second SSH library, no retry


def test_wrong_password_skips_luci(tmp_path, monkeypatch):
    srv, attempts = fake_ssh()
    port = srv.getsockname()[1]
    tdp = {"ssh_port": port, "need_account_digest": True, "tps_banner": False, "ssh_access": True}
    monkeypatch.setattr(dp, "stage_tdp", lambda host, out: tdp)
    monkeypatch.setattr(dp, "stage_ports", lambda host, out, extra=(): {port: True})
    monkeypatch.setattr(dp, "stage_luci", lambda *a, **k: pytest.fail("luci must not run after a failed TMP login"))
    monkeypatch.setenv("DECO_EMAIL", EMAIL)
    monkeypatch.setenv("DECO_PASSWORD", "wrong")
    monkeypatch.setattr(sys, "argv", ["deco_probe", "--host", "127.0.0.1", "--out", str(tmp_path)])
    assert dp.main() == 0
    srv.close()
    assert len(attempts) == 1


def test_no_tdp_reply_means_no_login(tmp_path, monkeypatch):
    monkeypatch.setattr(dp, "stage_tdp", lambda host, out: {})
    monkeypatch.setattr(dp, "stage_ports", lambda host, out, extra=(): {})
    monkeypatch.setattr(dp, "stage_tmp", lambda *a, **k: pytest.fail("no login without a TDP reply"))
    monkeypatch.setattr(dp, "stage_luci", lambda *a, **k: pytest.fail("no login without a TDP reply"))
    monkeypatch.setenv("DECO_EMAIL", EMAIL)
    monkeypatch.setenv("DECO_PASSWORD", PW)
    monkeypatch.setattr(sys, "argv", ["deco_probe", "--host", "127.0.0.1", "--out", str(tmp_path)])
    assert dp.main() == 0


def test_read_opcodes_never_include_denylisted_or_out_of_range(tmp_path, monkeypatch):
    dp.check_read_opcodes(dp.READ_OPCODES)  # module-load check
    assert not {op for op, _ in dp.READ_OPCODES} & dp.DENY_OPCODES
    assert all(0x4000 <= op <= 0x7FFF for op, _ in dp.READ_OPCODES)
    for bad in (0x401C, 0x4228, 0x436D, 0x401D, 0x4008, 0x4005, 0x8001, 0x0001):
        with pytest.raises(SystemExit):
            dp.check_read_opcodes(((0x4006, "ok"), (bad, "bad")))
    # stage_tmp re-checks before any login
    monkeypatch.setattr(dp, "READ_OPCODES", ((0x401E, "cloud/firmware/read"),))
    with pytest.raises(SystemExit):
        dp.stage_tmp("127.0.0.1", EMAIL, PW, {}, {}, {}, "paramiko", dp.Out(tmp_path, False))
