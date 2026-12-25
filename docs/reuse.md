# Reuse map: what we take from whom

Researched 7-8 Dec 2026 (GitHub, Home Assistant community, OpenWrt forum, TP-Link community, PyPI, Medium/dev.to). Every ported file keeps its licence header and appears in `NOTICE`. **GPL sources are reference only**: we use their facts, never their code.

## Primary sources

| Project | Licence | Lang | Tested on | What we take |
|---|---|---|---|---|
| [averagenative/deco-local](https://github.com/averagenative/deco-local) | MIT | Python | X60 fw 1.7.1 | **Write bodies** (`docs/WRITES.md`: envelope rule, partial guest writes, QoS `bandwidth_mode`, client priority, block/unblock, reservations, port forwarding, IPv6 write-back, LED/schedules int times); **`deco-opcodes.json`** (all 577 app opcode names → `src/server/deco/opcodes.json`); feature grouping (`docs/FEATURES.md`) for `docs/parity.md`; disruptive-test harness idea; demo mesh data as a fake-Deco seed. |
| [t0mer/Atlantis](https://github.com/t0mer/Atlantis) | Apache-2.0 | Go + React | **M5 fw 1.9.1** (closest to M4) | **Transport rules**: TDP request/reply + `need_account_digest`, `tmp_port`/`tpap.port`, TPS banner, TLS-only detection (`internal/deco/tmp/tdp`); JSch ident + legacy algorithm order + host-key pinning (`sshconn`); session, heartbeat, PUSH_ACK/PULL (`tmp/session.go`, `appv2.go`); "one admin session" handling and **Release for the app**; write workflow (change → read back → undo → sanitized record); M5 fixtures (`tmpclient/testdata/m5`); fake SSH Deco design; UX: status line, typed confirmations, audit log, secret handling. |
| [PedroGrilo/tplink-deco-dashboard](https://github.com/PedroGrilo/tplink-deco-dashboard) | MIT | TS (Hono, React 19, shadcn, TanStack Query, ssh2) | X55 fw 1.7.5 | **TypeScript TMP transport** starting point (`server/deco/tmp.ts`, ssh2 algorithms), luci client (`transport.ts`, `crypto.ts`); page layouts (clients table, Wi-Fi forms, port-forward dialogs, command palette), demo-mode pattern. Same stack as ours, so components port almost directly. Caution: young, AI-written, partly tested. |
| [ukbodypilot/deco-local](https://github.com/ukbodypilot/deco-local) | MIT | Python | X55 + M5 sats | **Lockout tracker** (`busy.py`: port closes ~5-14 s after a write, reopens ~64-95 s; probe ≥ 5 s; shared lock state; idea only, `src/server/gate/lockout.ts` is our own code); **evidence grades** for writes (verified/upstream/noop/inferred) → our grade system; luci read fallback (`web.py`); redaction-by-default ideas. |
| [mthsg/pydeco-tmp](https://github.com/mthsg/pydeco-tmp) | MIT | Python | (capture-based) | Opcode registry with capture-confirmed vs inferred writes (`opcodes.py`), incl. **parental-control (HomeShield/Avira) inferred shapes**, IPv6/guest/DoH/DDNS captures; framing reference (our probe's framing is byte-identical, tested). |
| [Zoogara/deco-network-optimize](https://github.com/Zoogara/deco-network-optimize) | MIT | Python | X20-DSL | Network-optimization scan/optimize flow (`0x4263/0x4265/0x4266`); CRC closed form (verified equal to ours); TDP broadcast notes. |
| [roquerodrigo/tplink-deco-api](https://github.com/roquerodrigo/tplink-deco-api) | MIT | Python 3.14 | BE65 | luci endpoint catalogue (`docs/endpoints/`), capability `probe()` (used by our feasibility probe), client/QoS field docs (`enable_priority`, bandwidth prerequisite). |
| [AlexandrErohin/TP-Link-Archer-C6U](https://github.com/AlexandrErohin/TP-Link-Archer-C6U) (`tplinkrouterc6u`) | MIT | Python | **Deco M4 (luci)** | Mature luci login for older Decos; fallback reference if the M4's web API needs it. |

## UI components

- [shadcn/ui](https://github.com/shadcn-ui/ui) (MIT, shadcn): generated components in `src/client/components/ui/`. The [`cn`](https://github.com/shadcn-ui/cn) package (MIT, shadcn) is the class-name merge helper.

## Reference only (do not copy code)

| Project | Licence | Why we look |
|---|---|---|
| [msageha/tplink-deco-be85-api](https://github.com/msageha/tplink-deco-be85-api) | GPL | Firmware-recovered opcode → controller/form/operation table with read-only/destructive classification (BE85 FW 1.3.0); TLS+SPAKE2+ (TPAP) transport for newer Decos; it shaped our denylist and the probe's read-only sweep list (facts only). |
| [ropbear/tmpcli](https://github.com/ropbear/tmpcli) | — | Original TMP reverse-engineering. |
| [seclab-ucr CCS'24 mesh write-up](https://seclab-ucr.github.io/CCS24Mesh/TP-Link) | — | dropbear on 20001, 512-bit host keys: background on why legacy SSH support is needed. |
| [amosyuen/ha-tplink-deco](https://github.com/amosyuen/ha-tplink-deco), [fcrespo82/deco-web](https://github.com/fcrespo82/deco-web), [fullo/deco-mcp](https://github.com/fullo/deco-mcp), [hell0world69/deco-monitor](https://github.com/hell0world69/deco-monitor), [MrMarble/deco](https://github.com/mrmarble/deco) (Go, M4 luci) | various | luci-based reads, history/alerts ideas, M4 web-API confirmation. |

## Not found

No open-source native Android Deco client. Few Stack Overflow answers beyond the luci login. TP-Link states there's no public Deco API. OpenWrt supports M4R v1/v2/v4 (alternative path, parked).

## Ported files

| Our file | From | Licence | Notes |
|---|---|---|---|
| `src/server/deco/opcodes.json` | averagenative/deco-local `deco-opcodes.json` | MIT | content unchanged (whitespace reformatted); used by `denylist.ts` for the "not in the app's table" rule and for registry names |
| `src/server/deco/frame.ts` | our `tools/ts-spike/spike.mjs`, `tools/probe/deco_probe.py`; Atlantis `internal/deco/tmp/frame.go`, `appv2.go` | Apache-2.0 | control frames (heartbeat, bye), CRC and version checks, compressed payloads |
| `src/server/deco/tdp.ts` | our spike/probe; Atlantis `internal/deco/tmp/tdp` | Apache-2.0 | |
| `src/server/deco/transport.ts` | our spike/probe; Atlantis `tmp/session.go`, `tmp/sshconn`; PedroGrilo `server/deco/tmp.ts` | Apache-2.0, MIT | host key pinned by SHA-256 with a fixed algorithm order; bye reasons 3/7/16 = app holds the session |
| `src/server/deco/session.ts` | Atlantis `internal/session/session.go` | Apache-2.0 | back-off 30 s doubling to 10 min, Release for the app; the stop is persisted (`login_lock`) |
| `src/server/features/diagnostics/speedtest.ts` | cloudflare/speedtest (`BandwidthEngine`, `defaultConfig`) | MIT, Copyright (c) 2023 Cloudflare, Inc. | endpoints and latency method only (median time to first byte less `server-timing`), rewritten for Node (undici); our own parallel fixed-time bandwidth method; never `__results` |

## Bundled programs

| What | From | Licence | Notes |
|---|---|---|---|
| `node/node.exe` in the Windows download | [nodejs/node](https://github.com/nodejs/node) | MIT, plus the licences of its components | the unmodified official file, checked by SHA-256 (`scripts/bundle-windows.ts`); its licence ships as `node/LICENSE` |

## Data

| Our file | From | Licence | Notes |
|---|---|---|---|
| `src/server/features/clients/oui.txt` | IEEE Registration Authority public listings MA-L, MA-M, MA-S (`https://standards-oui.ieee.org/`), downloaded 22 Dec 2026 | published by IEEE for public download; no licence text is attached | only the prefix and organisation name are kept, rebuilt with `vp run vendor-list` (`scripts/vendor-list.ts`); never fetched at runtime |

## Verified in this repo

- Probe framing is byte-identical to pydeco-tmp, and the CRC matches Zoogara's closed form (`tools/probe/test_framing.py`).
- TDP parsing matches Atlantis's M5 fixture.
- Python (paramiko 3.5) and Node (ssh2 1.17) both negotiate `ssh-rsa` + SHA-1 KEX, verify 512-bit RSA, and send the JSch ident. Paramiko 5 can't (`ssh-rsa` removed).
- Both the probe and the TS spike complete TDP → login → ALLOC → reads against `tools/probe/fake_deco.py`.
