# Install with Docker

For Linux, 64-bit (amd64 or arm64): a PC, server, NAS or Raspberry Pi on the same network as the Deco. You need Docker with Compose. On Windows or macOS, Docker Desktop can only run the [demo](#docker-desktop-demo).

## Install

1. Make a folder and get the two Compose files:

   ```bash
   mkdir opendeco && cd opendeco
   curl -LO https://raw.githubusercontent.com/ParallaX07/OpenDeco/main/compose.yaml
   curl -LO https://raw.githubusercontent.com/ParallaX07/OpenDeco/main/compose.live.yaml
   ```

2. Answer a few questions. This writes your settings to `.env`:

   ```bash
   docker run --rm -it --network host --user "$(id -u):$(id -g)" -v "$PWD:/setup" \
     ghcr.io/parallax07/opendeco node dist/server/setup.mjs /setup --docker
   ```

3. Start it with the command the setup prints. For your real Deco that is:

   ```bash
   docker compose -f compose.yaml -f compose.live.yaml up -d
   ```

   For the demo it is `docker compose up -d`.

4. Open the address the setup printed and log in with the panel password you chose.

The panel starts again by itself after a reboot.

> [!IMPORTANT]
> For a real Deco, every later `docker compose ... up` must name both files. With `compose.yaml` alone you get the demo: harmless, but it shows no real data.

## Update

Don't update while a change is running or waiting for **Keep Changes** / **Revert**.

```bash
docker compose pull
```

Then run the start command for what you use:

| | |
|---|---|
| Real Deco | `docker compose -f compose.yaml -f compose.live.yaml up -d` |
| Demo | `docker compose up -d` |

## Change settings

Run step 2 again, or edit `.env` ([Settings](settings.md)), then run the start command again.

## Build the image yourself

Clone the repository, run steps 2 and 3 inside it, and add `--build` to the start command. To update, run `git pull`, then the start command with `--build` again (no `docker compose pull`).

## Docker Desktop demo

Docker Desktop hides which device a request comes from, so the panel's checks against cutting yourself off cannot work there. It runs the demo only. In a clone of the repository, with a `.env` that has `PANEL_PASSWORD_HASH` ([how to make one](settings.md#make-a-password-hash)):

```bash
docker compose -f compose.yaml -f compose.desktop.yaml up -d
```

Then open `http://127.0.0.1:47780`. `HOST` in `.env` is not used here.
