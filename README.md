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

## Install

Pick the computer that will run the panel. It must be on the same network as the Deco. Every way starts with the choice between a **demo** with made-up data and **your real Deco**.

| You have | Do this | Real Deco |
|---|---|---|
| A Windows 10 or 11 PC | [Windows](#windows): download, unzip, double-click | yes |
| A Linux PC, server, NAS or Raspberry Pi with Docker | [Install with Docker](#install-with-docker) | yes |
| Linux without Docker | [Install without Docker](#install-without-docker) | yes |
| A Mac | [Demo only](docs/install-linux.md#macos) | no |

You need the TP-Link ID (email and password) you use in the Deco app. The Deco itself checks it; the panel never sends it to TP-Link's cloud.

### Windows

1. Download [opendeco-windows.zip](https://github.com/ParallaX07/OpenDeco/releases/latest/download/opendeco-windows.zip) and extract it.
2. Double-click **Start Deco Panel** in the extracted folder.
3. Answer the questions. Your browser opens the panel.

Phone access, starting with Windows and updating: [Install on Windows](docs/install-windows.md).

### Install with Docker

```bash
mkdir opendeco && cd opendeco
curl -LO https://raw.githubusercontent.com/ParallaX07/OpenDeco/main/compose.yaml
curl -LO https://raw.githubusercontent.com/ParallaX07/OpenDeco/main/compose.live.yaml
docker run --rm -it --network host --user "$(id -u):$(id -g)" -v "$PWD:/setup" \
  ghcr.io/parallax07/opendeco node dist/server/setup.mjs /setup --docker
```

Answer the questions, then run the start command it prints. Updating and more: [Install with Docker](docs/install-docker.md).

### Install without Docker

With Node 22.19 or newer:

```bash
curl -LO https://github.com/ParallaX07/OpenDeco/releases/latest/download/opendeco-server.tar.gz
tar -xzf opendeco-server.tar.gz
cd opendeco
npm ci --omit=dev
npm run launch
```

To run it as a service that starts with the machine: [Install on Linux without Docker](docs/install-linux.md).

## First steps

- **Log in** with the panel password you chose, not your TP-Link password.
- **One at a time.** The Deco allows one admin session. Press **Release for the app** in the panel when you want to use the Deco app.
- **Keep the Deco app.** You need it for first-time setup and firmware updates, and it is the fallback for everything.
- **Changes are off at first.** You can look at everything. The setup asks what the panel may change; run it again to change your answer. More in [Turning changes on](docs/settings.md#turning-changes-on).
- **Use a cable for big changes.** Wi-Fi is fine for looking around. For changes to the internet connection, LAN, DHCP or Wi-Fi, connect the panel's computer to the main Deco with a cable and turn off any VPN: a computer that loses its own connection halfway cannot undo the change.

## Android app

The app shows the panel full screen. It needs Android 10 or newer.

1. On your phone, download the `.apk` from the [latest release](https://github.com/ParallaX07/OpenDeco/releases/latest).
2. Open the file and, if Android asks, allow installs from that source.
3. Open **Deco Panel** and enter `http://<LAN IP>:47780` (or your `PORT`). To change it later, long-press the app icon.

The APK contains no panel screens: it opens the ones your server sends, so UI updates come from updating the server. Your phone must be on your home network.

Without the app, a browser shortcut (Chrome menu (⋮) → **Add to Home screen**) still works.

## If something goes wrong

- **Login locked.** The panel never retries a Deco login that was refused. Check the password in the Deco app first. If you mistyped it in the setup, stop the panel, run the setup again (**Change settings** on Windows) and start the panel. Then wait 15 minutes from the refused login and enter the password in the panel to unlock it.
- **The Deco app can't log in.** Press **Release for the app** in the panel.
- **The panel asks about a new host key.** A firmware update or a restart of the Deco can do this. Accept it only if one of those just happened.
- **The panel became read-only after a firmware update.** It stays that way until a panel version that supports the new firmware is out.

Anything else: the [recovery steps](docs/safety.md#recovery-runbook).

## More

| | |
|---|---|
| [Settings](docs/settings.md) | every setting, turning changes on, demo or real Deco |
| [Backups](docs/backups.md) | what is saved every night and how to restore it |
| [Safety](docs/safety.md) | what the panel will never do, and what protects your Deco |
| [Development](docs/development.md) | building, testing, releasing and contributing |

## Licence and credits

[Apache License 2.0](LICENSE): use, fork and modify it freely, keeping the licence and the [NOTICE](NOTICE) attribution. It ports code and protocol knowledge from other open-source projects; see [NOTICE](NOTICE) and [docs/reuse.md](docs/reuse.md).
