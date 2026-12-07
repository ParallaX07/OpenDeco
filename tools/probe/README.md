# Deco feasibility probe (Phase 0)

Read-only. It never changes a router setting.

## Run it (Arch)

```bash
sudo pacman -S uv            # once
cd tools/probe
export DECO_EMAIL='you@example.com'      # your TP-Link ID (the Deco owner account)
read -rs DECO_PASSWORD && export DECO_PASSWORD
uv run deco_probe.py --host 192.168.68.1
```

`uv` fetches Python 3.14 and the dependencies into a throwaway environment. Close the Deco app on
your phone while it runs. It takes 2-4 minutes.

What it does, in order:

0. Sends one TDP discovery datagram (UDP 20002). The reply says the TMP port, the username rule, the SSH banner type and whether the Deco still accepts SSH. Some firmware keeps the SSH port closed until it sees this.
1. Checks which ports are open (22, 80, 443, 20001, 20002, 30001 + the TDP-reported port).
2. Reads the SSH banner and offered algorithms from each SSH port, without logging in.
3. Logs in **once** to the app's control channel (TMP over SSH) and sweeps the read-only opcodes (cloud, account and firmware reads are excluded).
4. Only if step 3's login worked: one web login (https if open, else http; no second try) and every documented read.

At most one password attempt per run, never retried, because the router rate-limits failed logins. If TDP gets no reply, the run stops before any login.

Useful flags: `--only tmp` (repeatable, to rerun one stage), `--ssh-lib ssh2|paramiko`,
`--redact-ids` (hash MACs and names before sharing the output), `--ssh-lib paramiko|ssh2`
(auto = paramiko 3.x with the app's `SSH-2.0-JSCH-0.1.54` banner, then libssh2).

## Output

`probe-out/<timestamp>/`: `report.md` (the summary to share), `summary.json`, `ssh_fingerprint.json`,
`luci.json`, `luci_samples.json`, `tmp_summary.json`, and `tmp/<opcode>_<name>.json`, one per answered read.
Wi-Fi passwords, keys and tokens are always redacted. The folder is git-ignored. Only a
`--redact-ids` copy goes into `docs/probe/`.

## Fake Deco (offline)

`fake_deco.py` runs a TDP responder plus an SSH/TMP server with the M5 discovery reply Atlantis recorded,
for testing the probe and `tools/ts-spike` without a router (credentials `test@example.com` / `pw`).

## Offline tests

```bash
uv run --python 3.14 --with pytest --with ssh2-python --with "paramiko<4" --with cryptography pytest -q .
```
