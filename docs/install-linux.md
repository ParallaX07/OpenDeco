# Install on Linux without Docker

You need Node 22.19 or newer, on 64-bit Linux with glibc 2.34 or newer (Debian 12, Ubuntu 22.04, Raspberry Pi OS Bookworm) or musl. For the network checks, install `ping` and `tracepath` (Debian: `iputils-ping`, `iputils-tracepath`).

## Try it or run it by hand

```bash
curl -LO https://github.com/ParallaX07/OpenDeco/releases/latest/download/opendeco-server.tar.gz
tar -xzf opendeco-server.tar.gz
cd opendeco
npm ci --omit=dev
npm run launch
```

The first start asks a few questions, then starts the panel. After that, `npm run launch` just starts it. Stop it with Ctrl+C.

## Install it as a service

This starts the panel with the machine, under its own user.

The service needs `node` on the system's own path (`sudo node --version` must work). A Node installed with nvm in your home folder does not.

1. Install the bundle in `/opt/opendeco` and answer the questions. Ignore the start command it prints at the end: steps 2 to 4 start the service instead.

   ```bash
   curl -LO https://github.com/ParallaX07/OpenDeco/releases/latest/download/opendeco-server.tar.gz
   sudo tar -xzf opendeco-server.tar.gz --no-same-owner -C /opt
   cd /opt/opendeco
   sudo npm ci --omit=dev
   sudo npm run setup
   ```

2. Create the user and the service:

   ```bash
   sudo useradd --system --no-create-home --shell /usr/sbin/nologin opendeco
   sudo chown root:opendeco .env && sudo chmod 640 .env
   sudo cp deploy/opendeco.service /etc/systemd/system/
   sudo systemctl daemon-reload
   ```

3. For your real Deco, run `sudo systemctl edit opendeco` and add these two lines. Skip this for the demo. The service does not use the setup's answer to "demo or real Deco".

   ```ini
   [Service]
   Environment=DECO_MODE=live
   ```

4. Start it: `sudo systemctl enable --now opendeco`

The log is in `journalctl -u opendeco`. The database is in `/var/lib/opendeco`.

## Update

Don't update while a change is running or waiting for **Keep Changes** / **Revert**. Your settings and database stay.

```bash
curl -LO https://github.com/ParallaX07/OpenDeco/releases/latest/download/opendeco-server.tar.gz
sudo systemctl stop opendeco
sudo rm -rf /opt/opendeco/dist /opt/opendeco/drizzle /opt/opendeco/node_modules
sudo tar -xzf opendeco-server.tar.gz --no-same-owner -C /opt
cd /opt/opendeco && sudo npm ci --omit=dev
sudo systemctl start opendeco
```

## Change settings

Run `sudo npm run setup` in `/opt/opendeco`, repeat the `chown` and `chmod` line of step 2, then `sudo systemctl restart opendeco`. Or edit `.env` by hand ([Settings](settings.md)).

## macOS

Only the demo is supported on macOS. Use the steps in [Try it or run it by hand](#try-it-or-run-it-by-hand).
