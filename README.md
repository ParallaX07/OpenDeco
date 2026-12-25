# Deco Panel

An unofficial local control panel for a TP-Link Deco M4 mesh. It is a small server with a web app for phone and desktop browsers, whose screens follow the Deco app, and an [Android app](#android-app) that opens it full screen.

- Not affiliated with, endorsed by or supported by TP-Link.
- LAN only. It talks to the Deco over the same local protocol the Deco app uses and never calls TP-Link's cloud.
- **Tested only on a Deco M4, hardware v2, firmware 1.8.2.** On any other firmware the panel is read-only by design; other Deco models are untested.

Read [docs/safety.md](docs/safety.md) before pointing it at a real Deco.

## Screenshots

These show the built-in fake Deco, with made-up device and network names.

### Desktop

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/desktop-overview-dark.png">
  <img src="docs/images/desktop-overview.png" alt="Overview on a desktop: download and upload speed, a map of the mesh and the online clients">
</picture>

| Clients | Wi-Fi Settings |
|---|---|
| ![Client list with one client's details open beside it](docs/images/desktop-clients.png) | ![Wi-Fi name, password, security and bands](docs/images/desktop-wifi-settings.png) |

### Phone

| Overview | Dark theme | Clients | More | Wi-Fi Settings |
|---|---|---|---|---|
| ![Overview on a phone](docs/images/phone-overview.png) | ![Overview on a phone, dark theme](docs/images/phone-overview-dark.png) | ![Client list on a phone](docs/images/phone-clients.png) | ![Menu of all features on a phone](docs/images/phone-more.png) | ![Wi-Fi Settings on a phone](docs/images/phone-wifi-settings.png) |

## Try it

The panel starts against a built-in fake Deco, so you can look around without a Deco or any change to your network. With Docker, make a login password hash, then start the demo with it:

```bash
docker run --rm -it ghcr.io/parallax07/opendeco node dist/server/hash-password.mjs
docker run --rm -p 127.0.0.1:47780:47780 -e NODE_ENV=development -e PANEL_PASSWORD_HASH='scrypt:...' ghcr.io/parallax07/opendeco
```

Open `http://127.0.0.1:47780` and log in with that password. This command is for the demo only; [install it](#install-with-docker) to use it.

## Where it runs

| Host | Real Deco | Demo |
|---|---|---|
| Linux, 64-bit (amd64 or arm64): PC, server, NAS, Raspberry Pi | yes | yes |
| Windows 10 or 11, 64-bit, [on Node](#windows) | reading tested on Windows 11, changes not yet | yes |
| Docker Desktop (Windows, macOS) | not supported | [yes](#docker-desktop-demo) |
| macOS on Node | not supported | yes |

Docker Desktop hides which device a request comes from, so the panel's checks against cutting yourself off cannot work there. 32-bit systems are not supported.

The panel host must be on the same LAN as the Deco. Wi-Fi is fine for reading. For changes to the internet connection, LAN, DHCP or Wi-Fi, connect it to the main Deco with a cable and turn off any VPN: a host that loses its own connection halfway cannot undo the change.

## Install with Docker

This is the recommended way. You need Docker with Compose.

1. Get the files and copy the example settings:

   ```bash
   git clone https://github.com/ParallaX07/OpenDeco.git
   cd OpenDeco
   cp .env.example .env
   ```

2. Make the hash of the panel's own login password (not your TP-Link password):

   ```bash
   docker run --rm -it ghcr.io/parallax07/opendeco node dist/server/hash-password.mjs
   ```

3. Edit `.env` (see [Settings](#settings)). `HOST` must be this machine's LAN IP.

4. Start it:

   ```bash
   docker compose up -d
   ```

   This pulls the published image; add `--build` to build from your checkout instead. Then open `http://<LAN IP>:47780` (or your `PORT`).

## Install without Docker

You need Node 22.19 or newer. One bundle serves every platform. On Linux it needs glibc 2.34 or newer (Debian 12, Ubuntu 22.04, Raspberry Pi OS Bookworm) or musl. For the network checks, install `ping` and `tracepath` (Debian: `iputils-ping`, `iputils-tracepath`).

Download the bundle and install it in `/opt/opendeco`:

```bash
curl -LO https://github.com/ParallaX07/OpenDeco/releases/latest/download/opendeco-server.tar.gz
sudo tar -xzf opendeco-server.tar.gz --no-same-owner -C /opt
cd /opt/opendeco
sudo npm ci --omit=dev
npm run hash-password
sudo cp .env.example .env
```

Edit `.env` with `sudo` (see [Settings](#settings)), then run it as a systemd service under its own user:

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin opendeco
sudo chown root:opendeco .env && sudo chmod 640 .env
sudo cp deploy/opendeco.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now opendeco
```

The log is in `journalctl -u opendeco`. The service keeps its database in `/var/lib/opendeco`.

Without systemd (or to try the demo), unpack the bundle anywhere, run `npm ci --omit=dev`, set up `.env` and run `npm start`. For a demo on your own computer set `HOST=127.0.0.1`. The database is then in `./data`.

### Windows

Use PowerShell. You need [Node](https://nodejs.org) 22.19 or newer. If PowerShell says that running scripts is disabled, type `npm.cmd` instead of `npm`.

1. Go to the folder that should hold the panel, such as your user folder. Other accounts must not be able to read it: `.env` and the database hold passwords.

2. Download, unpack and install:

   ```powershell
   curl.exe -LO https://github.com/ParallaX07/OpenDeco/releases/latest/download/opendeco-server.tar.gz
   tar -xzf opendeco-server.tar.gz
   cd opendeco
   npm ci --omit=dev
   ```

   To build the bundle yourself, see [From source](#from-source).

3. Make the hash of the panel's own login password (not your TP-Link password), and copy the line it prints:

   ```powershell
   npm run hash-password
   ```

4. Create the settings file and fill it in (see [Settings](#settings)):

   ```powershell
   Copy-Item .env.example .env
   notepad .env
   ```

   Set `HOST` to `127.0.0.1` to use the panel on this PC only, or to the PC's LAN IP to open it from your phone too.

   On Wi-Fi, use the IP of the Wi-Fi connection (`ipconfig` shows it), and reserve it for the PC in the Deco app (**Address Reservation**): if the PC gets another address, the panel does not start until you change `HOST`. Set the Wi-Fi network's profile to **Private** in Windows' settings, or your phone cannot reach the panel.

5. Start it, then open `http://<HOST>:47780`:

   ```powershell
   npm start
   ```

   This runs the fake Deco. If Windows Firewall asks, allow Node on **private** networks only.

For the real Deco, read [Going live](#going-live) first, then start it like this every time:

```powershell
$env:DECO_MODE = "live"
npm start
```

`$env:DECO_MODE` lasts until you close that PowerShell window.

- **Stop** it with Ctrl+C, so it lets go of the Deco's admin session.
- **Never stop it, close its window, or let the PC sleep or restart while a change is running or waiting for Keep Changes / Revert.** The panel undoes a bad change itself, so it cannot if it is not running. If it happens, start the panel again at once **in live mode**, or put the setting back in the Deco app.
- **On Wi-Fi** everything can be read, and simple changes such as `led` or `clients` need no cable. If the connection drops, the panel reconnects by itself. If it drops in the middle of a Deco login, the panel locks logins and asks for the Deco password again.
- **Keep the PC awake** while the panel should run. Schedules and backups do not run while it sleeps, and the panel does not start with Windows by itself.
- **Update:** read [Update](#update), then stop the panel. In the `opendeco` folder run `Remove-Item -Recurse dist, drizzle, node_modules`, then `cd ..` and repeat step 2. Your `.env` and the database in `data` stay.

What differs from Linux: the Speed Test cannot compare its result with the network card's link speed, the route trace does not report the path MTU, and on a non-English Windows some ping failures show as plain packet loss. The `vp run live:*` scripts cannot check on Windows that the PC is on a cable: some refuse to run, others trust your `--link ethernet`, so never pass it on Wi-Fi.

### Docker Desktop (demo)

On the fake Deco only. Follow [Install with Docker](#install-with-docker), but start it with the override file for Docker Desktop:

```bash
docker compose -f compose.yaml -f compose.desktop.yaml up -d
```

Then open `http://127.0.0.1:47780`. `HOST` in `.env` is not used here.

### From source

Instead of downloading the bundle, build it with [Vite+](https://viteplus.dev):

```bash
git clone https://github.com/ParallaX07/OpenDeco.git
cd OpenDeco
vp install
vp build
vp run build:server
vp run bundle
```

Then copy `dist/bundle/opendeco-server.tar.gz` to the folder that should hold the panel and follow the steps above without the download. Don't run the panel inside `dist/bundle`: the next `vp run bundle` deletes that folder, with your settings and database.

## Settings

All in `.env`; [.env.example](.env.example) lists the optional ones too.

| Variable | Value |
|---|---|
| `DECO_HOST` | the main Deco's IP, e.g. `192.168.68.1` |
| `DECO_EMAIL` | the TP-Link ID that owns the Deco network |
| `DECO_PASSWORD` | its password, checked by the Deco itself. Put it in single quotes if it contains `$` or `#` |
| `PANEL_PASSWORD_HASH` | the line printed by the hash command. Without it nobody can log in |
| `SESSION_SECRET` | a random string, e.g. `openssl rand -base64 32` |
| `HOST` | this machine's LAN IP. The panel refuses to start on `0.0.0.0` or `::` |
| `PORT` | default `47780` |
| `TZ` | your time zone (IANA name). Panel schedules run on this clock |
| `DECO_WRITES` | `off` by default, see [Turning changes on](#turning-changes-on) |
| `DECO_MODE` | leave it at `fake`, see [Going live](#going-live) |

## Going live

Out of the box the panel runs against the fake Deco. Read [docs/safety.md](docs/safety.md) first.

**Docker.** Add the live override file:

```bash
docker compose -f compose.yaml -f compose.live.yaml up -d
```

The container keeps that setting across restarts and reboots. Every later `up`, including an update or a settings change, must name both files. Without `compose.live.yaml` the new container comes up on the fake Deco: harmless, but it shows no real data.

**systemd.** Run `sudo systemctl edit opendeco`, add the two lines below, then `sudo systemctl restart opendeco`:

```ini
[Service]
Environment=DECO_MODE=live
```

**By hand.** `DECO_MODE=live npm start` (PowerShell: see [Windows](#windows)).

`DECO_MODE=live` is refused in `.env`. The log's start line shows `mode=live` or `mode=fake`.

Before the first live change, do the steps in [Before the first live write](docs/safety.md#before-the-first-live-write-do-once).

## First login

Log in with the panel password. On its first connection the panel pins the Deco's SSH host key. If the Deco later presents a different key (a firmware update does this), the panel refuses to connect and asks you to accept the new key; accept only if you expected the change.

The Deco allows one admin session at a time. Use **Release for the app** in the panel when you want to use the Deco app.

## Turning changes on

The panel is read-only until you enable areas in `DECO_WRITES`, a comma-separated list such as `led,clients`. The available names, and those the panel still refuses, are listed in [.env.example](.env.example). Enable one area at a time, then apply it:

- Docker: `docker compose up -d` (live: `docker compose -f compose.yaml -f compose.live.yaml up -d`)
- systemd: `sudo systemctl restart opendeco`
- Windows: stop the panel with Ctrl+C and start it again

## Update

Don't update while a change is in progress or the panel is asking **Keep Changes** / **Revert**.

**Docker:**

```bash
git pull
docker compose pull
docker compose up -d                                             # fake Deco
docker compose -f compose.yaml -f compose.live.yaml up -d        # live
```

If you build from source, skip `docker compose pull` and add `--build` to `up`.

**Windows:** see the update step in [Windows](#windows).

**Linux without Docker:** get the new bundle as above, then replace the program files (`.env` and the database stay):

```bash
sudo systemctl stop opendeco
sudo rm -rf /opt/opendeco/dist /opt/opendeco/drizzle /opt/opendeco/node_modules
sudo tar -xzf opendeco-server.tar.gz --no-same-owner -C /opt
cd /opt/opendeco && sudo npm ci --omit=dev
sudo systemctl start opendeco
```

If the Deco's firmware changes, the panel becomes read-only. It stays that way until the new firmware has been probed, [docs/capabilities.md](docs/capabilities.md) updated and a panel version that expects it installed.

## Android app

The app shows the panel full screen. It needs Android 10 or newer.

1. On your phone, download the `.apk` from the [latest release](https://github.com/ParallaX07/OpenDeco/releases/latest).
2. Open the file and, if Android asks, allow installs from that source.
3. Open **Deco Panel** and enter `http://<LAN IP>:47780` (or your `PORT`). To change it later, long-press the app icon.

The APK contains no panel screens: it opens the ones your server sends, so UI updates come from [updating the server](#update). Your phone must be on your home network.

Without the app, a browser shortcut (Chrome menu (⋮) → **Add to Home screen**) still works.

## Backups

Every night, and at start if today's backup is missing, the panel writes two files to the `backups` folder of its data directory (`/data` in Docker, `/var/lib/opendeco` under systemd, `./data` otherwise) and keeps the newest 14 of each (a panel running the fake Deco writes to `backups/fake` instead):

- `deco-panel-YYYY-MM-DD.sqlite`: a copy of the panel's database (SQLite online backup).
- `snapshot-YYYY-MM-DD.json`: a reference copy of router settings the panel already holds; the backup reads nothing from the Deco. For each kind of read it takes the newer of what the panel has read since it started and the last copy saved before a write, with its time (`readAt`) and where it came from (`source`). So it is not a full or fresh copy: a settings page nobody has opened since the last start, and never written to, is missing, and a backup made right after a start holds only the saved copies.

The `.sqlite` copy contains your Wi-Fi passwords (and may hold other secrets), like the database itself, so keep it private. The JSON file has the passwords removed, but still holds private details such as network names and device addresses.

To restore the database of a live panel (the fake one is `deco-panel.fake.db`), replace the date and run one of these.

Docker (to copy backups off the machine: `docker compose cp deco-panel:/data/backups ./backups`):

```bash
docker compose stop
docker compose run --rm --no-deps deco-panel sh -c \
  'cp /data/backups/deco-panel-YYYY-MM-DD.sqlite /data/deco-panel.db && rm -f /data/deco-panel.db-wal /data/deco-panel.db-shm'
docker compose -f compose.yaml -f compose.live.yaml up -d
```

systemd:

```bash
sudo systemctl stop opendeco
sudo cp /var/lib/opendeco/backups/deco-panel-YYYY-MM-DD.sqlite /var/lib/opendeco/deco-panel.db
sudo rm -f /var/lib/opendeco/deco-panel.db-wal /var/lib/opendeco/deco-panel.db-shm
sudo chown opendeco:opendeco /var/lib/opendeco/deco-panel.db
sudo systemctl start opendeco
```

Windows (stop the panel first, then in the `opendeco` folder):

```powershell
Copy-Item data\backups\deco-panel-YYYY-MM-DD.sqlite data\deco-panel.db
Remove-Item data\deco-panel.db-wal, data\deco-panel.db-shm -ErrorAction SilentlyContinue
```

A restored panel starts with writes stopped, because the settings, a newer stop or a newer login lock may have changed since that night. The login lock and any unfinished write jobs of that night come back too, and newer ones are gone. Check the Deco's settings (in the panel or the Deco app) before you clear the stop. Don't use a restore to get around a lock or a stop.

The JSON file is for re-entering settings by hand, in the panel or the Deco app. The panel never sends it to the router.

## Recovery

See the [Recovery runbook](docs/safety.md#recovery-runbook). The two you are most likely to meet:

- **Login locked.** A rejected Deco login is never retried. Check the password in the Deco app, wait 15 minutes, then re-enter it in the panel.
- **Deco app can't log in.** Press **Release for the app** in the panel.

Keep the official Deco app installed and logged in: it is the fallback for everything.

## Development

Uses [Vite+](https://viteplus.dev) (`vp`) with pnpm; don't call `pnpm` or `npm` directly. Development and tests use the fake Deco.

```bash
vp install
vp dev                  # web app and server
vp check [--fix]        # format, lint, type check
vp test [<filter>]
vp build                # web app
vp run build:server
vp run start            # built server
vp run bundle           # the no-Docker bundle, after both builds
vp run db:generate      # new migration
vp run screenshots      # README images, after both builds; needs Chrome or Chromium
```

### Live scripts

The `vp run live:*` scripts talk to the real Deco. They read `data/router-state.md`; copy [docs/router-state.example.md](docs/router-state.example.md) there first. The Deco allows one admin session, and a script only sees a panel on the machine it runs on, at `HOST:PORT`, so stop a panel running anywhere else before you run one.

## Releasing

Add `releases/vX.Y.Z.md` with the release notes and merge it into `main`. GitHub Actions then tests and builds everything and publishes one release with the APK and the server bundle, and the image `ghcr.io/parallax07/opendeco` tagged `X.Y.Z` and `latest`. Other merges publish nothing. See [releases/README.md](releases/README.md).

Once, in a new repository: run `android/setup-signing.sh` (needs a JDK and a logged-in `gh`) to create the app's signing key and store it in the repository's secrets, back up the files it names, and make the container package public in its settings after the first publish.

## Contributing

Run `vp check` and `vp test` before a pull request. Changes must work against the fake Deco; [docs/safety.md](docs/safety.md) has the rules for anything that writes to a real one.

## Licence and credits

[Apache License 2.0](LICENSE): use, fork and modify it freely, keeping the licence and the [NOTICE](NOTICE) attribution. It ports code and protocol knowledge from other open-source projects; see [NOTICE](NOTICE) and [docs/reuse.md](docs/reuse.md).
