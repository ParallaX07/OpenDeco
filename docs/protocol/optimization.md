# Network Optimization

Scope: Deco M4R v2, firmware `1.8.2 Build 20251027 Rel. 36869`. Researched 2026-12-22, nothing sent.

Protocol facts below come from app behaviour (observed in the app 3.10.795), unless another source is named. Bodies use the envelope our M4 accepts, `{"operation":"set","params":{...}}`. The app itself sends `{config_version, params}` with no `operation`, so for the opcodes below the `operation` value is our convention unless an upstream is named.

| Hex | Name | Kind | Denylist / guarded | Confidence |
|---|---|---|---|---|
| `0x424F` | NETWORK_OPTIMIZATION_SCAN | action (sent as a read) | neither | app-derived |
| `0x4250` | NETWORK_OPTIMIZATION_OPTIMIZE | write | neither | app-derived |
| `0x4295` | NETWORK_OPTIMIZATION result get | read | neither | **absent on M4** (status 12) |
| `0x426A` / `0x4269` | NETWORK_OPTIMIZATION_SCHEDULE_GET / SET | read / write | neither | **not on M4** (`0x426A` status 12) |

No upstream has run a scan or an optimize.

## Does the M4 use the v1 flow?

**Yes, by strong inference.** The app has two flows, chosen by the `network_optimization` component version:

| | v1 | v2 (component version exactly 2) |
|---|---|---|
| Scan `0x424F` | the reply **is** the result | reply only gives `scan_time` |
| Then | shows it; never calls `0x4295` | waits, then polls `0x4295` until `status: "idle"` |

Our M4 has no `0x4295`, so v2 could not work. Run from the app on a test M4, the feature works and reports a channel change. The component version itself has not been read. Re-reading `0x4001` with the app's `{role, username}` body would confirm it.

## Scan: `0x424F`

No body. Expected reply:

```json
{"need_optimize": true, "optimize_item": {"channel": true}, "scan_time": 10, "optimize_time": 60}
```

- `need_optimize` and `optimize_item.channel` are booleans; the times are ints in seconds. Example numbers are made up. In v1 `optimize_item.channel` is a plain bool; the v2 result nests `{need_optimize, optimize_time}`.
- The app reads `0x4009` first and keeps each band's `backhaul.channel` for the before/after view. The result does **not** name the proposed channel.
- The app's default request timeout is 30 s, so the reply may be slow. Allow for that in `limits.ts`.
- Changes no setting, but scanning takes radio time. A short Wi-Fi slowdown is possible (inferred). Not for a poll or a sweep. It probably raises `scan_count` in the Monthly Report (inferred).
- `snapshotReads`: `0x4009`.

## Optimize: `0x4250`

No body (the app sends null params). The app counts down `optimize_time` seconds, treats a dropped connection as normal, then re-reads `0x4009` and compares `backhaul.channel`.

- **Effect:** changes Wi-Fi channels across the mesh. Every Wi-Fi client, the phone running the panel and the wireless satellite can drop. The app says "The network may be unstable during optimization." The wired WAN and wired clients of the main Deco should stay up (inferred).
- **Undo: none.** There is no reverse opcode and no "set channel" screen for the M4. The `0x4008` body has `radio.channel` keys, but the panel refuses radio bodies and no source verifies them on this model. Running it again picks a new best channel, not the old one. Record the old channels and say so before sending.
- Risk: disruptive, non-reversible, recovers by itself. Typed word, someone at home, panel host wired. The gate must **not** try an automatic restore.
- Verify: `0x4009` answers and both nodes are online. A changed channel is a result, not a pass condition: the Deco may keep the same one.
- `snapshotReads`: `0x4009`, `0x400F`.
- Open detail: whether the M4 takes a missing body or needs the `{"operation", "params"}` envelope. Try the app's empty body first.
- Cloud: no evidence of any. Both calls are local TMP and the app adds no cloud call.

For the record, `0x4269` is `{enable: bool, mode: "every_day"|"every_week", optimize_time: int, workday: int}`.

## The gate's watch

Done needs the `0x4009` read and every Deco that was online to be listed `connected`. On our M4 the list kept saying `connected` through a 112 s satellite outage (22 Dec 2026, `docs/protocol/nodes.md` 2), so the panel host also pings every Deco that replied just before the send, all through the watch. Each must be replying again, no sooner than `optimizationPingWindowMs` (150 s) after the send. A Deco that never replied (no address, or the host cannot ping) makes the job `done` with an `unproven:` note, and `live:optimization` stops writes on it.

## Safe test plan

1. Scan only, someone at home: record the raw reply and timing.
2. Optimize only if `need_optimize` is true, with its own go-ahead naming "Wi-Fi drops for a minute or more, channels will change, no undo". Poll no faster than 5 s. Allow several minutes for the satellite.
