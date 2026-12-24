# QoS: bandwidth, mode, device priority

Scope: Deco M4R v2, firmware `1.8.2 Build 20251027 Rel. 36869`. Researched 2026-12-22, nothing sent.

Protocol facts below come from app behaviour (observed in the app 3.10.795), unless another source is named. Bodies use the envelope our M4 accepts, `{"operation":"set","params":{...}}`. The app itself sends `{config_version, params}` with no `operation`, so for the opcodes below the `operation` value is our convention unless an upstream is named.

| Hex | Name | Kind | Denylist / guarded | Confidence |
|---|---|---|---|---|
| `0x4219` | BANDWIDTH_GET | read | neither | m4-read |
| `0x421A` | BANDWIDTH_SET | write | neither | m4-verified with QoS on before and after (jobs 124-125); off and on from off untried |
| `0x4036` | QOS_MODE_GET | read | neither | m4-read, no mode in it |
| `0x4037` | QOS_MODE_SET | write | neither | app-derived; likely **not on M4** |
| `0x4013` | CLIENT_LIST_SET (priority) | write | neither | m4-verified for 1 hour and off (jobs 126-127); other times inferred |

## Bandwidth: `0x421A`

M4 read:

```json
{"enable": false, "has_set_bandwidth": false, "upstream_bandwidth": 100, "downstream_bandwidth": 100,
 "upstream_bandwidth_max": 1024000, "downstream_bandwidth_max": 1024000}
```

Write: the GET merged, plus `bandwidth_mode`:

```json
{"operation": "set", "params": {
  "enable": true, "has_set_bandwidth": true, "bandwidth_mode": "custom",
  "upstream_bandwidth": 102400, "downstream_bandwidth": 102400,
  "upstream_bandwidth_max": 1024000, "downstream_bandwidth_max": 1024000}}
```

- **Units: Kbps, 1 Mbps = 1024.** All values are ints. The example is 100 Mbps both ways; the max is 1000 Mbps. The app's minimum is 1024 (1 Mbps).
- **The stored `100` means "not set", not 100 Mbps.** Read literally it is about 0.1 Mbps. Turning `enable` on while it still reads 100 could throttle the line to almost nothing. **Refuse `enable: true` below 1024 in either direction.**
- `bandwidth_mode` is `"custom"` or `"speedtest"`. The GET leaves it out, and without it the X60 handler fails ("bad argument #4 to 'set'"). Send `"custom"`.
- The app marks `has_set_bandwidth` and the two max keys as not for sending, but its JSON writer ignores that mark, so they do go out. The full merge therefore matches both the app and deco-local. Leave out `network_services` and `support_service_priority`: the M4 does not return them.
- Turning QoS off: the same body with `enable: false`. The app only sends the on/off switch once a bandwidth has been set.
- **One-way side effect:** any write sets `has_set_bandwidth: true`, even when `false` is sent (X60). The snapshot cannot be fully restored. Verify and restore on `enable` and the two rates only.
- Can cut: nothing by design. The app and upstream treat the rates as the line's limit, but on our M4 downloads several times faster than the configured total were measured (2026-12-23), so it was not enforced as a hard cap on what we measured; how the Deco uses the total is unknown. A low value may still slow the internet, though LAN access and undo work. Job 120 showed a 3.5 s ping gap; jobs 122-125 none.
- **On our M4 (jobs 120-125, 2026-12-23):** a write-back and a change of both rates with QoS on were accepted and read back equal. Turning QoS off, or on from off, has not been sent: the panel refuses both (`gate/qosBody.ts`), and no undo, pressed or not, sends them.
- Risk: reversible (internet-affecting). A connectivity watch is sensible for the first run. `snapshotReads`: `0x4219`, `0x4012`.
- Cloud: none in this body. `"speedtest"` mode relies on TP-Link's speed test, so don't offer it.
- M4 fit: good; the M4's app has a QoS tile. A phone running the app showed "Currently using a manager account and cannot modify these items": an app-side lock from the `bandwidth` component. Whether the Deco also refuses that account is unknown. **Our panel logs in with one of these accounts, so the first write may be rejected.**

**Not the same unit:** the guest network's `bandwidth_limit` uses 1000 per Mbps (see `wifi.md`).

## Device priority: `0x4013`

Body and evidence are in `clients.md`, section 3. In short, the app's switch sends:

```json
{"operation": "set", "params": {"client_list": [{
  "mac": "<as read>", "client_type": "<as read>", "space_id": "<as read>",
  "enable_priority": true, "remain_time": -1, "user_set_name_type": false}]}}
```

- **Prerequisite:** bandwidth set and QoS enabled. Until then the X60 answers `-3501` ("bandwidth unset"). Our M4 met this: QoS was already on.
- App behaviour when QoS is off: it says "Setting this client as high-priority also enables QoS" and sends `0x421A` with `enable: true`. The panel should ask instead of doing this silently.
- `remain_time` is an int in **seconds** (job 126: 3441, then 3349 92 s later): `-1` always, or `3600`, `7200`, `14400`. To turn it off: `enable_priority: false`, `remain_time: -1` (deco-local; job 127, which read back `remain_time` 0). Only `3600` and off have been sent: the panel refuses the other times and Always until they are. `time_period` belongs to newer QoS; the M4 does not return it, so leave it out.
- At most 16 at once (`priority_count_max`, meaning inferred).
- Undo: off with `-1`, or, if the device had priority on, on for `3600` (the only tried time, so an Always or longer priority comes back as one hour). `snapshotReads`: `0x4012`, `0x4219`. Cuts nothing.

## Mode: `0x4037`

App body `{qos_mode, custom_detail}`. Modes: `fair` (shown as Standard), `game`, `streaming_media`, `media`, `surf`, `chat`, `social`, `online_conference`, `custom`. In `custom_detail`, each category is `normal`, `prior` or `restrictive`.

The M4 answers `0x4036` with `{"custom_detail": []}` and **no `qos_mode`**. There is no current value to restore, so a write could not be undone. **Do not build.**

## Safe test plan

Run on our M4 on 2026-12-23 with `live:more`: `qos-writeback`, `qos-rates`, `priority-on`, `priority-off` (jobs 120-127). Still untried: QoS off and on from off, 2 and 4 hours, Always, a renamed device. The steps below are for a Deco where QoS was never set up.

1. With the line's real speed: `enable: false`, rates = measured speed, `bandwidth_mode: "custom"`. Read back. This is a one-way step (`has_set_bandwidth`), so name it in the go-ahead.
2. `enable: true` with the same rates; check speed; `enable: false`.
3. With QoS on, one client's priority for 1 hour, read back, restore.

A write-back of the current `100/100` is **not** a harmless first test: it can flip `has_set_bandwidth` with a 0.1 Mbps value stored.

## Sources

- averagenative/deco-local (MIT) `docs/WRITES.md`, `deco_api.py`. pydeco-tmp (MIT) `src/pydeco/opcodes.py`: same keys, "confirmed: False".
- Fixtures `0x4219_*`, `0x4036_*`, `0x4012_*`.
