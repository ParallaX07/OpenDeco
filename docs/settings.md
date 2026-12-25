# Settings

The setup writes these for you, and running it again is the easy way to change them. To change one by hand, edit `.env` in the panel's folder and start the panel again.

| Variable | Value |
|---|---|
| `DECO_HOST` | the main Deco's IP, e.g. `192.168.68.1` |
| `DECO_EMAIL` | the TP-Link ID that owns the Deco network |
| `DECO_PASSWORD` | its password, checked by the Deco itself. Put it in single quotes if it contains `$` or `#` |
| `PANEL_PASSWORD_HASH` | [a hash](#make-a-password-hash) of the panel's own password. Without it nobody can log in |
| `SESSION_SECRET` | a random string, e.g. `openssl rand -base64 32` |
| `HOST` | the address the panel listens on: this machine's LAN IP, or `127.0.0.1` for this machine only. The panel refuses to start on `0.0.0.0` or `::` |
| `PORT` | default `47780` |
| `TZ` | your time zone (IANA name). Panel schedules run on this clock |
| `DECO_WRITES` | `off` by default, see [Turning changes on](#turning-changes-on) |
| `DECO_WRITES_FOR` | written by the setup: whether that answer was for the `demo` or your `live` Deco. With `demo`, new changes stay off on a real Deco |

Rarely needed (in the file as lines starting with `#`; remove the `#` to use one):

| Variable | Value |
|---|---|
| `SPEEDTEST_PROVIDER` | `cloudflare` (default), or `off` to remove the Speed Test |
| `DIAG_PUBLIC_V4`, `DIAG_PUBLIC_V6` | addresses Network Diagnostics pings, separated by commas. Default `1.1.1.1,8.8.8.8` and `2606:4700:4700::1111` |
| `DIAG_DNS_NAME` | the name it looks up. Default `example.com` |
| `DATA_DIR` | the folder of the database and backups. Default `./data`; fixed in Docker |
| `MIGRATIONS_DIR`, `CLIENT_DIR` | where the panel finds its own files. Only for development |
| `DECO_MODE` | not in the file: never set `live` here, see [Demo or real Deco](#demo-or-real-deco) |

## Turning changes on

At first the panel only shows things. The setup asks **What may the panel change?**: nothing, everyday things, everything, or one by one. To change your answer, stop the panel, run the setup again (**Change settings** on Windows; for Docker and Linux see your install page) and start it. Begin with something small, like the lights, and check that it works.

The answer is kept in `DECO_WRITES`. By hand, list the names you want, separated by commas:

```ini
DECO_WRITES=led,clients
```

| Name | Allows changes to |
|---|---|
| `led` | the Decos' lights |
| `clients` | device names, blocking, priority |
| `reservations` | address reservations |
| `eco` | ECO Mode |
| `qos` | QoS speeds, while QoS is on |
| `nodes` | the Decos' names and places |
| `optimization` | Network Optimization |
| `wifi` | main, guest and IoT Wi-Fi |
| `ipv6-firewall` | IPv6 firewall rules |
| `nat`, `routes` | port forwarding, static routes |
| `reboot`, `reboot-schedule` | restarting a satellite Deco, the restart schedule |
| `lan` | the DHCP server: **can cut your network** |
| `wan`, `ipv6` | the internet connection: **can cut your internet** |

Some screens still refuse a change with its area on, because that exact change was never proven on a real Deco. `wps`, `mac-clone`, `wan-port`, `iptv`, `ddns` and `report` are also accepted names, but every change in them is refused for now. The setup does not offer those, nor `reboot-schedule`, which cannot make a real change yet.

Before the first change, do the steps in [Before the first live write](safety.md#before-the-first-live-write-do-once).

## Demo or real Deco

The panel runs the demo, a built-in fake Deco, unless it is told otherwise when it starts. `DECO_MODE=live` in `.env` is refused on purpose, so that a settings file alone never points the panel, or a development tool, at your router. The log's start line shows `mode=live` or `mode=fake`.

| How you run it | Real Deco |
|---|---|
| **Start Deco Panel** or `npm run launch` | choose it in the setup. The answer is kept in the file `start-mode` |
| Docker | add `-f compose.yaml -f compose.live.yaml` to every `up` |
| systemd | `Environment=DECO_MODE=live` in `sudo systemctl edit opendeco` |
| `npm start` | `DECO_MODE=live npm start`, or in PowerShell `$env:DECO_MODE = "live"` first |

## Make a password hash

Only needed when you write `.env` by hand. Run one of these and copy the line it prints:

```bash
npm run hash-password
docker run --rm -it ghcr.io/parallax07/opendeco node dist/server/hash-password.mjs
```
