# ECO Mode and Wi-Fi Schedule

Scope: Deco M4R v2, firmware `1.8.2 Build 20251027 Rel. 36869`. Researched 2026-12-22, nothing sent.

Sources: behaviour observed in the app 3.10.795 and the upstreams under **Sources**. Bodies use the envelope the test M4 accepts, `{"operation":"set","params":{...}}`. The app itself sends `{config_version, params}` with no `operation`, so for the opcodes below the `operation` value is our convention unless an upstream is named.

| Hex | Name | Kind | Denylist / guarded | Confidence |
|---|---|---|---|---|
| `0x43C0` | ECO_MODE_SETTINGS_GET | read | neither | m4-read |
| `0x43C1` | ECO_MODE_SETTINGS_SET | write | neither | m4-verified (on `all_day` and off, jobs 92-94); a time change inferred |
| `0x43C2` | WIFI_SCHEDULE_SETTINGS_GET | read | neither | m4-read |
| `0x43C3` | WIFI_SCHEDULE_SETTINGS_SET | write | neither | upstream-verified (X60 write-back); on the test M4, job 43 (off -> off, `has_set_wifi_schedule:false`) ended failed; the body the panel builds was never sent |

`0x43C7`, `0x43CA` and `0x43CC` (advanced ECO) answer status 12 here. The M4 has the general ECO mode only. On the M4's app, ECO Mode is a More tile and there is no separate Wi-Fi Schedule row; the app places it inside the ECO screen.

## ECO Mode: `0x43C1`

M4 read:

```json
{"enable": false, "has_set_eco_mode": false,
 "power_mode": {"type": "low_power", "schedule_mode": "all_day", "time_begin": 1320, "time_end": 420},
 "duration": {"eco_mode_duration": 0, "led_control_duration": 0, "wifi_schedule_duration": 0}}
```

Write, read-modify-write of the whole object (deco-local's form):

```json
{"operation": "set", "params": {
  "enable": true, "has_set_eco_mode": true,
  "power_mode": {"type": "low_power", "schedule_mode": "custom", "time_begin": 1320, "time_end": 420},
  "duration": {"eco_mode_duration": 0, "led_control_duration": 0, "wifi_schedule_duration": 0}}}
```

- `power_mode.type`: `low_power`, `normal_power`, `super_low_power` (`auto_power` exists in the app too). `schedule_mode`: `all_day` or `custom`. Times are **ints**, minutes after midnight, in the Deco's zone. Only offer `low_power` until the others are confirmed on the M4.
- `duration` holds counters. The app ignores it when merging. deco-local sent it back as read and the X60 accepted.
- **Gap:** the exact body the app's ECO screen sends was not seen. The app's data model and the X60 write-back are the evidence.
- What it does (app text): affects **2.4 GHz only**, not 5 GHz. "Some wireless clients may lose connection when switching network modes, 15 to 30 seconds to recover." While active, the app locks some Wi-Fi and IoT settings.
- Does not turn radios off by itself in the general mode, as far as the app's text says.
- Undo: write the snapshot. `has_set_eco_mode` may stay `true` (untested), so do not fail verification on it. The builder always sends `has_set_eco_mode:true`, and the test M4 first read `false`; it reads `true` since job 92.
- On the test M4 (2026-12-22, jobs 92-94) off, on (`low_power`, `all_day`, times as read) and off again read back, and `duration.eco_mode_duration` moved 0 -> 2 -> 3 by itself. Turning it on with `custom`, or with times differing from the read, has never been sent: the gate grades it `edit` (inferred) and the panel shows the schedule read-only.
- The panel's gate needs the typed word `eco` for every send, on or off.
- Risk: reversible, brief 2.4 GHz drop. `snapshotReads`: `0x43C0`, `0x43C2`, `0x4001` (`eco_mode_status`), `0x4009` (the main network's band switches are compared after the write). LED settings may be linked (`led_control_duration`), so include the LED read.
- Read back: `enable` and the four `power_mode` keys. Cloud: no evidence of any; a local TMP call.

## Wi-Fi Schedule: `0x43C3` (turns radios off)

Full body and both sources are in `wifi.md` ("Write body: `0x43C3`"). Shape: `{has_set_wifi_schedule: bool, enable: bool, time_begin: int, time_end: int, enable_band2_4: bool}`. The app always sends the two booleans `enable` and `has_set_wifi_schedule`; the other three are left out when unset.

What goes off between the times:

| `enable_band2_4` | Effect |
|---|---|
| `false` | **all** Wi-Fi off on every Deco |
| `true` | 5 GHz off, 2.4 GHz stays on |

- A satellite Deco linked **over Wi-Fi drops off** with its wired clients. The test M4's second unit had a wired backhaul (`docs/capabilities.md`), so it did not apply there; the `backhaul` channels in `0x4009` do not say the link is Wi-Fi.
- Wired clients of the **main** Deco keep working.
- The app warns: "you will not be able to manage Deco locally, but you can still re-open Wi-Fi remotely". It also blocks adding a Deco, updating and switching the main Deco while active.
- Live state: `0x4001` `eco_mode_status.wifi_schedule` = `band24_off`, `band24_on` or `ineffective`.

**Recovery, in order:** (1) from a device wired to the main Deco, turn the schedule off (the panel once the turn-off is verified; until then `live:wifi-extras --step schedule-disable` from that host); (2) wait for the end time. The Deco app shows no Wi-Fi Schedule screen on the M4, so it cannot turn it off. No source says whether a reboot helps; the schedule is stored, so assume it does not.

**Guards needed:** treat an enable as disruptive with a typed word; refuse it unless the panel host is wired to the main Deco; refuse a window that is active now or starts within a safety margin; refuse `time_begin == time_end`; show the recovery steps before sending. The panel cannot rely on a phone browser answering **Keep Changes** if that phone is on Wi-Fi.

Undo: write the snapshot's five keys. `snapshotReads`: `0x43C2`, `0x43C0`, `0x4001`, `0x4009`. Cloud: no evidence of any.

## Safe test plan

1. ECO: write back the current disabled state, read back.
2. ECO on, `low_power`, `all_day`; confirm 2.4 GHz clients return within a minute; restore.
3. Schedule: enable with a window many hours away; read back; disable. Never let the window begin during the test unless the point is to see it, with `enable_band2_4: true` first.

## Sources

- Behaviour observed in the Deco app 3.10.795.
- averagenative/deco-local (MIT) `docs/WRITES.md:57, 58, 61`, `deco_api.py:558-560`.
- Fixtures `0x43c0_*`, `0x43c2_*`; `docs/capabilities.md:73, 221-226`.
