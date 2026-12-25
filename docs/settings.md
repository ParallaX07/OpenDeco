# Settings

The setup writes these for you. To change one by hand, edit `.env` in the panel's folder and start the panel again. [.env.example](../.env.example) lists the optional ones too.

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
| `DECO_MODE` | leave it at `fake`, see [Demo or real Deco](#demo-or-real-deco) |

## Turning changes on

The panel only shows things until you list the kinds of change you want in `DECO_WRITES`, separated by commas. Start with the LED, check that it works, then add one at a time:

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
| `lan` | LAN address and DHCP: **can cut your network** |
| `wan`, `ipv6` | the internet connection: **can cut your internet** |

Some screens still refuse a change with its area on, because that exact change was never proven on a real Deco. The rest of the names in [.env.example](../.env.example) are refused completely for now.

Before the first change, do the steps in [Before the first live write](safety.md#before-the-first-live-write-do-once). Then start the panel again: on Windows stop it and double-click **Start Deco Panel**; with Docker run its start command; as a service `sudo systemctl restart opendeco`.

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
