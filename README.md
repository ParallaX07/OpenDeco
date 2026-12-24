# Deco Panel

An unofficial local control panel for a TP-Link Deco M4 mesh. It is a small server with a web app for phone and desktop browsers, whose screens follow the Deco app, and an [Android app](#android-app) that opens it full screen.

- Not affiliated with, endorsed by or supported by TP-Link.
- LAN only. It talks to the Deco over the same local protocol the Deco app uses and never calls TP-Link's cloud.
- Built and checked against a Deco M4, hardware v2, firmware 1.8.2.

Read [docs/safety.md](docs/safety.md) before pointing it at a real Deco.

## Install on server

You need Docker with Compose, on a machine on the same LAN as the Deco (on Ethernet to the main Deco if you can).

1. Clone this repository and copy the example settings:

   ```bash
   git clone <repository URL> deco-panel && cd deco-panel
   cp .env.example .env
   ```

2. Make the hash of the panel's own login password (not your TP-Link password). With Vite+ installed:

   ```bash
   vp install
   vp run hash-password
   ```

   With Docker only:

   ```bash
   docker build --target build -t deco-panel:tools .
   docker run --rm -it --entrypoint vp deco-panel:tools run hash-password
   ```

3. Edit `.env`:

   | Variable | Value |
   |---|---|
   | `DECO_HOST` | the main Deco's IP, e.g. `192.168.68.1` |
   | `DECO_EMAIL` | the TP-Link ID that owns the Deco network |
   | `DECO_PASSWORD` | its password, checked by the Deco itself. Put it in single quotes if it contains `$` or `#` |
   | `PANEL_PASSWORD_HASH` | the line printed in step 2 |
   | `SESSION_SECRET` | a random string, e.g. `openssl rand -base64 32` |
   | `HOST` | this machine's LAN IP. The panel refuses to start on `0.0.0.0` or `::` |
   | `TZ` | your time zone (IANA name). Panel schedules run on this clock; without it they use UTC |
   | `DECO_MODE` | leave it at `fake`; compose ignores it (see [Going live](#going-live)) |

4. Start it:

   ```bash
   docker compose up -d --build
   ```

   Then open `http://<LAN IP>:47780` (or your `PORT`).

### Going live

Out of the box the panel runs against a built-in fake Deco, so you can try it without touching your network.

When you are ready for the real one, add the live override file:

```bash
docker compose -f compose.yaml -f compose.live.yaml up -d
```

The container keeps that setting across restarts and reboots. Every later `up`, including an update or a settings change, must name both files. Without `compose.live.yaml` the new container comes up on the fake Deco: harmless, but it shows no real data. `docker compose logs deco-panel` shows `mode=live` or `mode=fake` on the start line. `DECO_MODE` in `.env` does not change the container's mode; keep it at `fake`.

Before the first live change, do the steps in [Before the first live write](docs/safety.md#before-the-first-live-write-phase-3-do-once).

## First login

Log in with the panel password. On its first connection the panel pins the Deco's SSH host key. If the Deco later presents a different key (a firmware update does this), the panel refuses to connect and asks you to accept the new key; accept only if you expected the change.

The Deco allows one admin session at a time. Use **Release for the app** in the panel when you want to use the Deco app.

## Turning changes on

The panel is read-only until you enable areas in `DECO_WRITES` in `.env`, a comma-separated list such as `led,clients`. The available names, and those the panel still refuses, are listed in [.env.example](.env.example). Enable one area at a time, then run `docker compose up -d` (if you are live, `docker compose -f compose.yaml -f compose.live.yaml up -d`).

## Update

Running it as a server custom app? Follow [deploy/server/README.md](deploy/server/README.md) instead.

```bash
git pull
docker compose up -d --build                                              # fake Deco
docker compose -f compose.yaml -f compose.live.yaml up -d --build         # live
```

If the Deco's firmware changes, the panel becomes read-only. It stays that way until the new firmware has been probed, [docs/capabilities.md](docs/capabilities.md) updated and a panel version that expects it installed.

## Android app

The app shows the panel full screen. It needs Android 10 or newer.

1. On your phone, open this repository's **Releases** page and download the `.apk` from the latest one. The repository is private, so you need to be logged in to GitHub with an account that has access.
2. Open the file and, if Android asks, allow installs from that source.
3. Open **Deco Panel** and enter `http://<LAN IP>:47780` (or your `PORT`). To change it later, long-press the app icon.

The APK contains no panel screens: it opens the ones your server sends, so UI updates come from [updating the server](#update). Your phone must be on your home network.

Without the app, a browser shortcut (Chrome menu (⋮) → **Add to Home screen**) still works.

## Backups

Every night, and at start if today's backup is missing, the panel writes two files to `/data/backups` and keeps the newest 14 of each (a panel running the fake Deco writes to `/data/backups/fake` instead):

- `deco-panel-YYYY-MM-DD.sqlite`: a copy of the panel's database (SQLite online backup).
- `snapshot-YYYY-MM-DD.json`: a reference copy of router settings the panel already holds; the backup reads nothing from the Deco. For each kind of read it takes the newer of what the panel has read since it started and the last copy saved before a write, with its time (`readAt`) and where it came from (`source`). So it is not a full or fresh copy: a settings page nobody has opened since the last start, and never written to, is missing, and a backup made right after a start holds only the saved copies.

The `.sqlite` copy contains your Wi-Fi passwords (and may hold other secrets), like the database itself, so keep the volume private. The JSON file has the passwords removed, but still holds private details such as network names and device addresses. To copy them off the machine:

```bash
docker compose cp deco-panel:/data/backups ./backups
```

To restore the database of a live panel (the fake one is `/data/deco-panel.fake.db`), replace the date and run:

```bash
docker compose stop
docker compose run --rm --no-deps deco-panel sh -c \
  'cp /data/backups/deco-panel-YYYY-MM-DD.sqlite /data/deco-panel.db && rm -f /data/deco-panel.db-wal /data/deco-panel.db-shm'
docker compose -f compose.yaml -f compose.live.yaml up -d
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
vp run db:generate      # new migration
```

### Live scripts

The `vp run live:*` scripts talk to the real Deco. The Deco allows one admin session, and a script only sees a panel on the machine it runs on, at `HOST:PORT`. It cannot see a container elsewhere, so run `docker compose stop` on the server machine before any `vp run live:*` from another machine.

### Releasing the Android app

1. Once: run `android/setup-signing.sh`. It needs a JDK and a logged-in `gh`. It creates the signing key and stores it in the repository's secrets; back up the files it names.
2. Add the release notes as `releases/vX.Y.Z.md` (see [releases/README.md](releases/README.md)).
3. Merge into `main`. GitHub Actions builds, signs and publishes the APK.

The APK contains no panel screens, so a UI change needs a server update, not a new app release.

## Licence and credits

This project ports code and protocol knowledge from other open-source projects. See [NOTICE](NOTICE) and [docs/reuse.md](docs/reuse.md).
