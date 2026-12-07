# TypeScript-backend spike (Phase 0)

Read-only. It checks whether the planned Node + `ssh2` backend can do TDP discovery, log in once over SSH, open the TMP channel, ALLOC and read 11 key opcodes on the M4.

```bash
cd tools/ts-spike
pnpm install            # or npm install
DECO_EMAIL='you@example.com' DECO_PASSWORD='...' node spike.mjs --host 192.168.68.1
```

Output: `spike-out/<time>/report.json` (share this one) plus one redacted JSON per read. A rejected password is never retried.

Offline check against the fake Deco:

```bash
cd ../probe && uv run --python 3.14 --with "paramiko<4" --with cryptography fake_deco.py &
cd ../ts-spike && DECO_EMAIL=test@example.com DECO_PASSWORD=pw node spike.mjs --host 127.0.0.1 --tdp-port 20202
```
