# Wi-Fi and guest network (WIRELESS_GET / WIRELESS_SET, 11R, beamforming, Wi-Fi schedule)

Scope: Deco M4R v2, firmware `1.8.2 Build 20251027 Rel. 36869`, two units.
Research date: 2026-12-09. No router or cloud was contacted for this document. Sources are upstream code read at the commits listed under **Sources**, plus (for "Additions 2026-12-22") the behaviour of the Deco app 3.10.795. In the first version the only app-level source was PedroGrilo, which says its Wi-Fi shapes follow app 3.10.795 and were "not yet exercised on real hardware". msageha/tplink-deco-be85-api is GPL: facts only (route names, which fields were accepted), nothing copied.

**Headline.**
- Guest on/off has a verified partial body on two other models: `{"band2_4":{"guest":{"enable":b}},"band5_1":{"guest":{"enable":b}}}` (deco-local X60, also msageha BE85). Atlantis verified the same change on an **M5** (the closest model) with the whole guest object per band.
- Main-network name and password are verified on an M5 (Atlantis), sending the whole 5-key `host` object per band. The M4's `host` object has exactly those 5 keys.
- Guest name, password and security (open ↔ WPA2) are verified on the M5 (Atlantis). Hide Network, Band (per-band on/off), the main network's Security, guest duration, local access and bandwidth limit are **app-derived or missing**.
- Fast roaming `0x4209 {enable}` is **capture-confirmed** (pydeco). Beamforming `0x421C {enable}` and the Wi-Fi schedule `0x43C3` (full 5-key object) are **upstream-verified** by idempotent write-back only (X60).
- `0x4252` (HT160) and `0x42F1` (channel width) have **no usable body for the M4**. `WPS_SET 0x4216` is guarded: built (see Additions, D) but not enabled.

## Opcodes

| Hex | Name (`src/server/deco/opcodes.json`) | Registry name | Kind | TMP route (msageha catalog, fact) | Denylist / guarded | Grade on our M4 |
|---|---|---|---|---|---|---|
| `0x4009` (16393) | `TMP_APPV2_OP_WIRELESS_GET` | `WIRELESS_GET` | read | `wireless/wlan/read` | neither | `m4-read` |
| `0x4008` (16392) | `TMP_APPV2_OP_WIRELESS_SET` | `WIRELESS_SET` | write | `wireless/wlan/write` | **guarded** (`denylist.ts`, `GUARDED` 0x4008; `docs/safety.md`: guarded "for the **main** network (guest/IoT partials are normal writes)"). Not in `ENABLED_GUARDED` yet | `upstream-verified` (X60 guest delta; M5 host/guest/IoT) |
| `0x4208` (16904) | `TMP_APPV2_OP_11R_GET` | `FAST_ROAMING_GET` | read | `wireless/ieee80211r/read` | neither | `m4-read` |
| `0x4209` (16905) | `TMP_APPV2_OP_11R_SET` | registered | write | `wireless/ieee80211r/write` | neither | `capture-confirmed` (pydeco) |
| `0x421B` (16923) | `TMP_APPV2_OP_BEAMFORMING_GET` | `BEAMFORMING_GET` | read | `wireless/beamforming/read` | neither | `m4-read` |
| `0x421C` (16924) | `TMP_APPV2_OP_BEAMFORMING_SET` | registered | write | `wireless/beamforming/write` | neither | `upstream-verified` (X60, write-back only) |
| `0x43C2` (17346) | `TMP_APPV2_OP_WIFI_SCHEDULE_SETTINGS_GET` | `WIFI_SCHEDULE_SETTINGS_GET` | read | `wireless/wifi_schedule/read` | neither | `m4-read` (fixture exists) |
| `0x43C3` (17347) | `TMP_APPV2_OP_WIFI_SCHEDULE_SETTINGS_SET` | registered | write | `wireless/wifi_schedule/write` | neither | `upstream-verified` (X60, write-back only) |
| `0x4251` (16977) | `TMP_APPV2_OP_WIRELESS_BANDWIDTH_ENHANCE_GET` | `WIRELESS_BANDWIDTH_ENHANCE_GET` | read | `wireless/bandwidth_enhance/read` | neither | `m4-read` |
| `0x4252` (16978) | `TMP_APPV2_OP_WIRELESS_BANDWIDTH_ENHANCE_SET` | — | write | `wireless/bandwidth_enhance/write` | neither | app-derived (`{enable_ht160: bool}`), but the feature is not offered on the M4. See "Additions 2026-12-22" |
| `0x42F0` (17136) | `TMP_APPV2_OP_BANDWIDTH_SWITCH_INFO_GET` | `BANDWIDTH_SWITCH_INFO_GET` | read | `wireless/bandwidth_switch/read` | neither | `m4-read` |
| `0x42F1` (17137) | `TMP_APPV2_OP_BANDWIDTH_SWITCH_INFO_SET` | — | write | `wireless/bandwidth_switch/write` | neither | app-derived for another shape; **does not fit the M4 read** |
| `0x4215` (16917) | `TMP_APPV2_OP_WPS_GET` | `WPS_GET` | read | `wps/status/get` | neither | `m4-read` |
| `0x4216` (16918) | `TMP_APPV2_OP_WPS_SET` | — | write | `wps/state/set` | **guarded** (`denylist.ts` GUARDED, amendment 2026-12-08) | `capture-confirmed` outer key (pydeco), item keys app-derived. See "Additions 2026-12-22" |

The app table calls `0x4208/0x4209` `11R_GET/11R_SET`. Our registry names the read `FAST_ROAMING_GET` (`registry.ts`). A new registry entry for the write should keep the same convention (`FAST_ROAMING_SET`, with a comment naming `TMP_APPV2_OP_11R_SET`).

Related reads for checks: `0x4012` CLIENT_LIST_GET (`interface` is `"main"` on every client in our fixture; guest clients presumably show `"guest"`, as Atlantis filters clients by main/guest/IoT network, its README), `0x43C0` ECO_MODE_SETTINGS_GET (has `duration.wifi_schedule_duration`), `0x400F` DEVICE_LIST_GET.

## Envelope and `operation`

- Our M4 has accepted `{"operation":"set","params":{...}}` for `AUTO_LED_SET` and `IPV6_SET` (`docs/capabilities.md`). Use the same envelope for every write here, with `operation: "set"`.
- deco-local sends `{"operation":"set","params":...}` for `WIRELESS_SET`, beamforming and the Wi-Fi schedule (its `deco_api.py`) and says `{"params":...}` alone also works (its `docs/WRITES.md`).
- Atlantis, pydeco and PedroGrilo send `{"config_version": <ms>, "params": {...}}` with no `operation` (Atlantis `internal/deco/tmp/session.go`; pydeco `transport.py`; PedroGrilo `server/deco/tmp.ts`, "the app wraps every mesh command as TMPParams {config_version, params}"). This is what the app sends.
- The M4 accepted the deco-local envelope. Keep it; do not mix the two styles per feature.

## Read shapes on our M4

### `0x4009` WIRELESS_GET (`src/server/deco/fixtures/0x4009_WIRELESS_GET.json`)

The top level has two bands, `band2_4` and `band5_1`, each with the same five objects. No `band5_2`/`band6`/`band60`, no `config_spec`, no `owe_support`, no `has_set_guest_network`, no `mlo`. Fixture SSIDs are redaction placeholders (`RGVjby1NYWlu` = "Deco-Main", `RGVjby1HdWVzdA==` = "Deco-Guest", `RGVjby1Jb1Q=` = "Deco-IoT"); passwords are `<masked>`.

`band*.host` (main network):

| Key | Type on M4 | Notes |
|---|---|---|
| `ssid` | string, **base64** (UTF-8) | same value on both bands |
| `password` | string, **base64** | redacted in fixtures; returned in clear base64 by the router |
| `encryption_mode` | string | `"wpa2"` on both bands |
| `enable` | bool | **per-band main radio on/off: the app's Band setting.** It has been seen both `false` (the fixture keeps that) and `true` on the same unit, with Wi-Fi schedule and eco mode off; the cause is unknown |
| `enable_hide_ssid` | bool | Hide Network |

No `enable_wpa3` in `host` (the IoT object has it). Under PedroGrilo's rule (`wifi.ts`) that means the app offers WPA2-PSK (`wpa2`), WPA/WPA2 (`wpa2+wpa`) and open (`none`), but not WPA3. This is inferred; the app UI notes show only "Security (WPA2)" (`docs/app-ui-notes.md`).

`band*.guest`:

| Key | Type on M4 | Notes |
|---|---|---|
| `enable` | bool | guest on/off, false on both bands |
| `ssid` | string, base64 | |
| `password` | string, base64; **`""` while open** | M4 fixture and snapshot: empty string with `encryption_mode: "none"` |
| `encryption_mode` | string | `"none"` (open). The other value verified on the M5 is `"wpa2"` |
| `access_duration` | **string** `"-1"` | guest duration in seconds; `-1` = always. M5 reads `"14400"` (4 h). The app sends an **int** (deco-local; PedroGrilo `shared/wifi.ts`: `[3600, 14400, 86400, -1, 0]`) |
| `host_isolation` | bool | `true`. The app's "local access" switch is its inverse (PedroGrilo `wifi.ts`) |
| `need_set_vlan` | bool | `true`; not in the M5 guest object |
| `vlan_id` | int | `591`; not in the M5 guest object |
| `bandwidth_limit` | object | `{enable: bool false, downstream_bandwidth: int 102400, upstream_bandwidth: int 102400}`. Units are probably Kbps (deco-local: QoS limits are Kbps with 1 Mbps = 1024, `WRITES.md`), so 102400 = 100 Mbps |

Not on the M4 read but seen on the M5 **after** a guest write: `remain_time` (int seconds countdown, e.g. `14388`), and `bandwidth_limit.*_bandwidth` turned into **strings** (`"102400"`) (`testdata/m5/wifi_probe_guest_enable.json`, `change.after`). Expect both on the M4 once guest is written. No `client_isolation` on the M4 guest object.

`band*.iot` (IoT network, not covered by the first Wi-Fi screen but the same opcode): `ssid` (b64), `password` (b64), `encryption_mode` `"wpa2"`, `enable` false, `need_set_vlan` false, `enable_wpa3` false.

`band*.radio`: `hwmode` string (`"11ng"` / `"11ac"`), `htmode` string (`"HT40"` / `"HT80"`), `channel` **string** `"0"` (0 = auto), `enable` bool true. No upstream writes `radio` from the app's screens; it is not part of any recommended body.

`band*.backhaul`: `{channel: int}` (it changes between reads). Read-only; never send.

### `0x4208` FAST_ROAMING_GET (`fixtures/0x4208_FAST_ROAMING_GET.json`)

`{"enable": false}` (bool). App: Advanced → Fast Roaming (Disabled) (`docs/app-ui-notes.md`).

### `0x421B` BEAMFORMING_GET (`fixtures/0x421b_BEAMFORMING_GET.json`)

`{"enable": true}` (bool). App: Advanced → Beamforming (Enabled).

### `0x43C2` WIFI_SCHEDULE_SETTINGS_GET (`fixtures/0x43c2_WIFI_SCHEDULE_SETTINGS_GET.json`)

`{"has_set_wifi_schedule": false, "enable": false, "time_begin": 0, "time_end": 420, "enable_band2_4": false}`. Times are **ints**, minutes after midnight in the router's time zone (00:00 to 07:00, the app's default per PedroGrilo `wifi.ts`). Same keys as the X60 (deco-local `docs/FEATURES.md`). The app does not show this screen on the M4 (`docs/parity.md`), so it is a Beyond-the-app feature. `enable_band2_4` means "keep 2.4 GHz on during the off window" per PedroGrilo (`wifi.ts`, `keep24`; app-derived reading).

### Other Wi-Fi reads

- `0x4251` WIRELESS_BANDWIDTH_ENHANCE_GET: `{"enable_ht160": "1"}` (**string** "1"). Meaning: 160 MHz channel width (msageha README, fact). The M4's 5 GHz radio reads `HT80`.
- `0x42F0` BANDWIDTH_SWITCH_INFO_GET: `{"notice": false, "bandwidth": 80, "auto_switch": false}`. This is PedroGrilo's "v1" flat shape (`wifi.ts`), but **without** `support_bandwidth`, which PedroGrilo needs to offer any width (`wifi.ts`), so its code would treat the setting as not offered on the M4.
- `0x4215` WPS_GET: `{"wps_list": [{device_id, wps_state: "idle", client_accessed: bool, remaing_time: int (sic), last_error_code: int}, ...one per Deco], "scanning_time": 120}`.

## Write bodies: `0x4008` WIRELESS_SET

### General rules

- **Always partial.** Send only the bands and the one network being changed: `{"band2_4": {"<network>": {...}}, "band5_1": {"<network>": {...}}}`. Never send `radio`, `backhaul`, another network, or the whole GET object. A full WIRELESS object with guest **on** fails with `attempt to compare string with number` (deco-local X60).
- **Both bands at once.** Every upstream writes the network on every band that has it, with the same value (Atlantis `wifi.go`, which refuses single-band changes as unverified; deco-local `deco_features.py`; PedroGrilo `wifi.ts`). The only per-band exception is the main network's `enable` (Band).
- **base64:** `ssid` and `password` are standard base64 of the UTF-8 text (Atlantis `wifi.go`, `base64.StdEncoding`; deco-local `deco_features.py`). An open guest network sends `password: ""` (PedroGrilo `wifi.ts`; matches the M4 read).
- **Validation before sending** (Atlantis `wifi.go`, deco-local `deco_features.py`): SSID 1-32 bytes, no control characters; password 8-63 printable ASCII. A secured network needs a password in the same request when it has none (Atlantis `wifi.go`).
- **Never invent keys.** Atlantis refuses a field the device does not report for that network (`wifi.go`). The M4 builder should do the same.

### 1. Guest on/off (**upstream-verified**: X60 delta; M5 full guest object)

Recommended (deco-local / app toggle):

```json
{"operation": "set",
 "params": {"band2_4": {"guest": {"enable": true}},
            "band5_1": {"guest": {"enable": true}}}}
```

- deco-local: verified live on X60, on then off (`WRITES.md`, `deco_disruptive_test.py`); "which is what the app sends".
- PedroGrilo (app form): a toggle alone sends exactly `{guest: {enable}}` per band (`wifi.ts`). Only when `has_set_guest_network === false` does the app send a full first-time object; the M4 does not report that key, so the toggle path applies.
- msageha (GPL, fact): `{band: {guest: {enable}}}` for all non-separate bands in one write, verified on BE85 fw 1.2.4 (its README).
- Atlantis (M5): sends the **whole guest object as read**, with `enable` patched, per band: `{access_duration: "14400" (string), bandwidth_limit, enable, encryption_mode, host_isolation, password, ssid}`. On and off passed (`testdata/m5/wifi_probe_guest_enable.json`). This shows a guest object carrying a **string** `access_duration` was accepted on the M5 with guest turning on, so the X60 trap's cause is not proven to be `access_duration` alone. The delta avoids the question.

Read-back: `band2_4.guest.enable` and `band5_1.guest.enable` equal the sent value. Ignore `remain_time` and the type of `bandwidth_limit.*_bandwidth`. Restore: the same body with the snapshot value.

### 2. Guest Network Name, Password, Security (**upstream-verified on M5**, delta form not yet sent anywhere for these fields)

Recommended (delta, same envelope as 1, only the edited keys):

```json
{"operation": "set",
 "params": {"band2_4": {"guest": {"ssid": "<b64>"}},
            "band5_1": {"guest": {"ssid": "<b64>"}}}}
```

- Password: `{"password": "<b64>"}`. Security open → WPA2: `{"encryption_mode": "wpa2", "password": "<b64>"}` in one request (Atlantis probe patched `["password", "encryption"]` together). WPA2 → open: `{"encryption_mode": "none", "password": ""}` (PedroGrilo `wifi.ts`; Atlantis restored with `encryption_mode` only and left the password as it was).
- Verified values: Atlantis M5, guest `ssid`, guest `password` + `encryption_mode` (`none` ↔ `wpa2`), each changed, read back and restored (`testdata/m5/wifi_probe_guest_ssid.json`, `wifi_probe_guest_encryption.json`; `wifi.go`). Atlantis sent the whole guest object per band (see 1).
- deco-local implements exactly this delta (`deco_features.py`, `secured` → `encryption_mode` `"wpa2"`/`"none"`), but its docs record only the `enable` delta as run on hardware.
- App form (PedroGrilo `wifi.ts`, app-derived): a name or password edit sends a **fresh guest object** per band `{ssid, password, enable, encryption_mode, vlan_id}` (each kept from the read except the edited one; `enable_wpa3` too where reported, not on the M4). If the delta is refused on the M4 this is the fallback, and it is still within the guest object (no `access_duration`).
- Allowed security values: `none` and `wpa2` only (the only ones verified, Atlantis `wifi.go`).

Read-back: decoded `ssid` / `password` and `encryption_mode` equal the sent values on both bands. Restore: same shape with the snapshot values (for a password, the snapshot's base64 string as read).

### 3. Guest duration (**app-derived**; lives in WIRELESS, not a separate opcode)

```json
{"operation": "set",
 "params": {"band2_4": {"guest": {"access_duration": 14400}},
            "band5_1": {"guest": {"access_duration": 14400}}}}
```

- Key `access_duration`, **int seconds** in the request (PedroGrilo `wifi.ts`; deco-local `deco_api.py`: "the app sends an Integer"). Values the app offers: `3600`, `14400`, `86400`, `-1` (always), `0` (PedroGrilo `shared/wifi.ts`, comment "0 = off when idle"; unclear, do not offer `0`).
- The GET returns it as a string (`"-1"`); compare with `Number()` on read-back.
- **Contradiction:** msageha writes it back as a **string** on BE85 (its `src/deco/tmp.py`, fact) and says a same-value write-back was accepted (its README). Use int (the app's type and the X60 fix); if the M4 answers `attempt to compare`, that is the type question.
- PedroGrilo's `mapGuest` only reads a numeric `access_duration` (`wifi.ts`), so it would show "no duration" on the M4 (string). Do not port that check.
- With a finite duration the router adds `remain_time` (int seconds) and presumably turns the guest network off when it reaches 0 (M5 read-back shows the countdown; the auto-off is inferred).

### 4. Guest local access / bandwidth limit (**inferred / missing**; park)

**Superseded by "Additions 2026-12-22", sections A and B.**

- Local access: PedroGrilo sends `{host_isolation: !on, client_isolation: !on}` per band (`wifi.ts`). The M4 guest object has no `client_isolation`, so sending it would be an invented key for this model. No upstream changed it on hardware.
- Bandwidth limit: no TMP body source except msageha's same-value write-back with the numbers as **strings** (GPL, fact). Park both until the app's behaviour or a capture settles them.

### 5. Main network Name and Password (**upstream-verified on M5**; guarded, disruptive)

```json
{"operation": "set",
 "params": {"band2_4": {"host": {"enable": <as read>, "ssid": "<b64>", "password": "<b64>",
                                 "encryption_mode": "<as read>", "enable_hide_ssid": <as read>}},
            "band5_1": {"host": {...same, with band5_1's own enable...}}}}
```

- Atlantis (M5): reads, copies the whole `host` object per band, patches `ssid`/`password`, sends only `{band: {host: obj}}` (`wifi.go`); verified with `atlantis ssh set-wifi` (`wifi.go`, README). The M5 and M4 `host` objects have the **same 5 keys**.
- PedroGrilo (app form): the same 5 keys, a fresh host object per band with that band's own `enable` (`wifi.ts`). Both sources produce the same body on the M4.
- Each band keeps its own `enable` as read. **Never send `enable: false` on both bands.** Atlantis refuses any main `enable` change (`wifi.go`).

Read-back: decoded `ssid`/`password` on both bands; other 3 keys unchanged. Every Wi-Fi device drops and must rejoin with the new credentials; the panel host must be on Ethernet (the panel shows a QR of the new credentials before sending). Restore: same shape with the snapshot `ssid`/`password` strings.

### 6. Main network Security (**shape upstream-verified (M5), values app-derived**)

Same 5-key host body as 5 with a new `encryption_mode` (PedroGrilo `securityParams`, `wifi.ts`): `wpa2` or `wpa2+wpa` (WPA/WPA2). `none` needs `password: ""` and is a bad idea for the main network; the panel should not offer it. No `enable_wpa3` on the M4 host, so no WPA3. Read-back: `encryption_mode` on both bands. All clients reconnect; some old clients may fail to rejoin after a mode change.

### 7. Hide Network (**app-derived**; Atlantis has the code path, unverified)

Same 5-key host body as 5 with `enable_hide_ssid` flipped (PedroGrilo `wifi.ts`; Atlantis `wifi.go` and `cmd/atlantis/wifiprobe.go`, not in `verifiedWrites`). msageha (fact): a same-value write of host `enable_hide_ssid` was accepted on BE85 (its README). App helper text: hidden means manual join and no WPS (`docs/app-ui-notes.md`). Read-back: `enable_hide_ssid` on both bands.

### 8. Band: 2.4 GHz / 5 GHz on/off (**app-derived**)

PedroGrilo: the 5-key host body only for the **toggled** band, with `enable` set (`wifi.ts`, `toggled` branch). Example, 2.4 GHz off:

```json
{"operation": "set",
 "params": {"band2_4": {"host": {"enable": false, "ssid": "<as read>", "password": "<as read>",
                                 "encryption_mode": "<as read>", "enable_hide_ssid": <as read>}}}}
```

The M4 shows this flag changing (see the read table). Refuse a body that leaves both bands off. No upstream ran it. There is **no Smart Connect key** on the M4 (no band-steering flag in the read); the app's Band setting is the per-band `enable`.

### 9. IoT network (separate from the first Wi-Fi screen)

**Superseded by "Additions 2026-12-22", section C.**

Atlantis verified IoT `enable`, `ssid`, `password` on the M5 (`testdata/m5/wifi_probe_iot_*.json`). PedroGrilo's app form differs (`wifi.ts`: per band `{enable, ssid, password, encryption_mode, enable_wpa3, need_set_vlan, vlan_id?}`, 5 GHz with its own enable). 

## Write body: `0x4209` FAST_ROAMING_SET (`TMP_APPV2_OP_11R_SET`)

```json
{"operation": "set", "params": {"enable": true}}
```

- pydeco: **capture-confirmed**, "capture: {\"enable\": true}" (`src/pydeco/opcodes.py`).
- PedroGrilo: `{enable}` (`api.ts`). deco-local: not implemented (read only, `docs/FEATURES.md`). msageha: luci write-back accepted on BE85 (a different transport; fact).
- Read-modify-write and partial are the same thing here (one key). Read-back: `enable`. Restore: the snapshot value.
- Caveat (general knowledge, not from a source): some older clients fail to associate with 802.11r on. Expect a radio re-apply.

## Write body: `0x421C` BEAMFORMING_SET

```json
{"operation": "set", "params": {"enable": false}}
```

- deco-local: `{enable}` via read-modify-write, **idempotent write-back accepted** on X60, **not flip-tested** "to avoid a radio bounce" (`WRITES.md`, `deco_api.py`).
- PedroGrilo: `{enable}`; "turning beamforming off also turns OFDMA/MU-MIMO off on the firmwares that have it" (`api.ts`). The M4 has no OFDMA read (`0x43B5` absent).
- Read-back: `enable`. Radio re-apply, brief blip.

## Write body: `0x43C3` WIFI_SCHEDULE_SETTINGS_SET

Recommended (deco-local read-modify-write, the verified form):

```json
{"operation": "set",
 "params": {"has_set_wifi_schedule": true, "enable": true,
            "time_begin": 0, "time_end": 420, "enable_band2_4": false}}
```

- deco-local: merges changes into the full 5-key GET and writes it back; idempotent write-back accepted on X60 (`WRITES.md`, `deco_api.py`). Times are minutes after midnight (`WRITES.md`).
- PedroGrilo (app form, `wifi.ts`): on → `{enable: true, enable_band2_4, has_set_wifi_schedule: true, time_begin, time_end}`; off → `{enable: false, has_set_wifi_schedule: true}` (the router keeps the last window). Both send `has_set_wifi_schedule: true`.
- Times are **ints** (the M4 GET already returns ints; LED/firmware-window GETs returning strings is a different trap, `WRITES.md`).
- Use the full 5 keys, `has_set_wifi_schedule: true` when the user saves (the app sets it). Note the `has_set_wifi_schedule` flag is then left `true` after a restore of the other keys; restoring `false` has not been tried by anyone. A first test should therefore be the idempotent write-back of the snapshot (`has_set_wifi_schedule: false`), as deco-local did.
- Read-back: all 5 keys. Side effect when on: **every Deco's Wi-Fi goes off between the times** (except 2.4 GHz with `enable_band2_4`), including the phone running the panel. Also snapshot `0x43C0` (eco mode has `wifi_schedule_duration`).

## Other Wi-Fi-screen settings

| Setting | Opcode | Body source | Status |
|---|---|---|---|
| 160 MHz ("bandwidth enhance") | `0x4252` | app 3.10.795: `{enable_ht160: bool}` (Additions, section E) | not offered on the M4, read-only |
| Channel width / channel | `0x42F1` | PedroGrilo v1 `{bandwidth: <width>}` (`wifi.ts`, app-derived) | **does not fit**: the M4 read lacks `support_bandwidth`, so no offered widths. Park |
| WPS push button | `0x4216` | pydeco outer key capture-confirmed (`opcodes.py`); item keys from the app (Additions, section D) | **guarded** |
| Device Isolation (global) | `0x4303` | deco-local `{enable}` idempotent write-back (`WRITES.md`) | not a Wi-Fi screen; tracked in `docs/parity.md` |
| Network Optimization (channel scan) | — | none | not researched here |

## Differences between sources and models

1. **Envelope:** `{operation, params}` (deco-local, accepted on our M4) vs `{config_version, params}` (Atlantis, pydeco, PedroGrilo = the app). Use ours.
2. **Granularity inside a network:** deco-local and the app's toggle send only the changed key; Atlantis sends the whole network object as read. Both are verified for guest `enable`. For guest name/password/security only Atlantis's whole-object form is verified (M5). The delta is recommended because it never sends `access_duration`, `bandwidth_limit` or `remain_time` back (the source of the type trap), and partial-inside-a-network is proven by the `enable` delta.
3. **Main network:** Atlantis (verified) and the app form (PedroGrilo) agree on the full 5-key host object. Use it for every host change; no delta for host.
4. **`access_duration` type:** int (app, deco-local, PedroGrilo) vs string (msageha BE85, Atlantis M5 echo). Use int.
5. **The X60 trap's cause:** deco-local blames string `access_duration`; Atlantis sent string `access_duration` with guest on and passed on M5. The trap may come from another part of the full object (`radio.channel` is also a string, `"0"`). Whatever the cause, never send the full object.
6. **M4 vs M5 guest object:** the M4 adds `need_set_vlan` and `vlan_id` and reads `access_duration` `"-1"` (always) instead of `"14400"`. The app's fresh guest object carries `vlan_id` (PedroGrilo `wifi.ts`), so keep it if the fallback form is ever used.
7. **App behaviour not checked at first:** in the text above, an "app-derived" item is PedroGrilo's reading of app 3.10.795.

## Caveats

- **Radio restart.** Any `WIRELESS_SET` restarts the radios: every Wi-Fi device drops for 10-30 s (deco-local README, `deco_disruptive_test.py`; X60 full write-back, `WRITES.md`). A guest toggle counted as two restarts for on+off (`deco_disruptive_test.py`), so **main-network clients may drop during a guest change too**. Atlantis: "disconnects the devices on that network" (its README). Treat every `WIRELESS_SET` as disruptive for the gate (registry already has `disruptive: true`): panel host on Ethernet.
- **Guarded opcode, body-level policy.** `0x4008` is guarded as one opcode. The design makes guest partials normal writes and main-network bodies guarded. That needs an `ENABLED_GUARDED` amendment for `0x4008` plus a builder that classifies a body as "main" whenever it contains a `host` key (confirmation word, Ethernet, QR first) and refuses `radio`, `backhaul`, `iot` and mixed-network bodies.
- **Read-back types drift.** After a guest write the M5 turned `bandwidth_limit` numbers into strings and added `remain_time`. Verify only the sent keys, with type-tolerant comparison (`Number()` for numbers, base64-decoded text for `ssid`/`password`).
- **Read-back timing.** Atlantis reads back immediately after the ACK and it matched (`wifi.go`). The M4's rename read-back took 5-7 s (`docs/capabilities.md`); allow for a slower settle after a radio restart. Post-write port lockout after a radio restart is unmeasured on the M4.
- **Passwords.** The GET returns the Wi-Fi passwords (base64). They must stay out of logs, fixtures, audit rows and snapshots in clear (the secrets rule); the gate's SQLite snapshot of `WIRELESS_GET` holds them, so redact or encrypt per `docs/safety.md`.
- **Single-band guest/host edits** are refused by Atlantis as unverified (`wifi.go`). Always write both bands for names, passwords and security.
- **Known error text:** `attempt to compare string with number` (full object with guest on, X60). `{"error_code":1,"msg":"invalid args"}` without the envelope. No other Wi-Fi error codes are documented upstream.
- **WPS** is unavailable while the main network is hidden (app helper text).

## Additions 2026-12-22: guest access, guest limit, IoT, WPS, Bandwidth Enhancement

Source: behaviour of the Deco app 3.10.795 (facts only) checked against our fixtures. Nothing sent. Where this section differs from the text above, this one is right.

| Setting | Keys in the M4's own read? | Shown in the M4's app? | Recommended |
|---|---|---|---|
| Allow Local Access | yes, `guest.host_isolation` | Guest Network yes; this row not confirmed | build |
| Guests see each other | **no** `client_isolation` | not confirmed | not on M4 |
| Guest bandwidth limit | yes, `guest.bandwidth_limit` | not confirmed (component `wireless_guest_network_limit`) | build |
| IoT Network | yes, `iot` | yes | build |
| WPS | yes, `0x4215` | yes | build last (guarded) |
| Bandwidth Enhancement | yes, `0x4251` | **no row** | read-only |

All five are local TMP calls with no evidence of cloud contact. The gate (`gate/wirelessBody.ts`) grades A, B and C as their own shapes; none is verified on the M4 yet.

### A. Guest: Allow Local Access (`guest.host_isolation`, app-derived)

**Meaning: guests are kept away from the home network.** It is not "isolate guests from each other". App row "Allow Local Access": "When enabled, your guests can access your local network devices." The switch is the **inverse** of `host_isolation` (PedroGrilo agrees, `wifi.ts`). A different key, `client_isolation` ("Allow guests to see each other"), does the other job, and the M4 does not return it.

```json
{"operation": "set", "params": {
  "band2_4": {"guest": {"host_isolation": true}},
  "band5_1": {"guest": {"host_isolation": true}}}}
```

- Bool, both bands, partial. The app's one-tap setter sends `host_isolation` **and** `client_isolation` with the same value. Leave `client_isolation` out on the M4: the read lacks it. So this exact one-key body is a reduction of the app's shape. The full-save form also sends `host_isolation` without the other key when that is unset.
- On our M4 it has run only with the Guest Network off (jobs 99-101, `true` -> `false` -> `true`), so the gate refuses it while either band has `guest.enable` true.
- Current M4 value: `true` (guests isolated). **`false` lets every guest reach the LAN, including the Deco and the panel host.** Warn before that direction.
- Undo: the snapshot value. Expect a radio re-apply of 10 to 30 s (as for other guest writes). `snapshotReads`: `0x4009`. Risk: reversible, security-relevant.

### B. Guest bandwidth limit (`guest.bandwidth_limit`, app-derived)

M4 read: `{"enable": false, "downstream_bandwidth": 102400, "upstream_bandwidth": 102400}`, all ints.

The app re-sends the guest basics with the limit, per band:

```json
{"operation": "set", "params": {"band2_4": {"guest": {
  "ssid": "<b64 as read>", "password": "<b64 as read>", "enable": false,
  "encryption_mode": "<as read>", "vlan_id": 591,
  "bandwidth_limit": {"enable": true, "downstream_bandwidth": 20000, "upstream_bandwidth": 5000}}},
 "band5_1": {"guest": {"...": "same, with that band's enable"}}}}
```

- **Units: Kbps with 1 Mbps = 1000**, range 1000 to 1000000. This differs from QoS, which uses 1024. The M4's default 102400 therefore shows as 102 in the app; `-1` means unset.
- Always send all three limit keys, as ints. msageha saw numbers as strings on a BE85 (different transport); don't copy that.
- `enable_wpa3` is in the app's form but not in the M4's guest read, so leave it out. The limit is probably shared by all guests (inferred).
- Whether a smaller partial with only `bandwidth_limit` works is untested. Use the app's form.
- On our M4 it has only run with the Guest Network off (jobs 87-89), so the gate refuses it while either band has `guest.enable` true.
- Undo: the snapshot's guest keys. `snapshotReads`: `0x4009`. Risk: reversible, radio re-apply. Slows guests only.

### C. IoT Network (`iot`; m4-verified, see the limits below)

M4 read, per band: `{"enable": false, "ssid": "<b64>", "password": "<b64>", "encryption_mode": "wpa2", "enable_wpa3": false, "need_set_vlan": false}`.

Turning it on, app form:

```json
{"operation": "set", "params": {"band2_4": {"iot": {
  "enable": true, "ssid": "<b64>", "password": "<b64>",
  "encryption_mode": "wpa2", "enable_wpa3": false, "need_set_vlan": false}}}}
```

- **The app's quick switch turns on 2.4 GHz only.** Turning it off sends `enable: false` for every band. The full settings screen sends both bands, each with its own `enable`.
- Always the whole `iot` object per band, never `{"enable": ...}` alone: that is what the app and Atlantis (M5) both do. `vlan_id` is added only when the read has one; ours does not.
- Name and password are base64; `encryption_mode` as read. The app has a "No Password" option; keep a password in the panel.
- App text: with both bands on, 2.4 GHz-only devices "might be unable to connect". While ECO Mode is active the app locks these settings.
- Undo: the snapshot's `iot` objects. `snapshotReads`: `0x4009`. Risk: disruptive for a moment: the radio re-applies, so main Wi-Fi may blip. No evidence that it touches the main network's settings.
- On our M4 (jobs 95-98) both bands with `enable: false` (also with a new name and password) and `band2_4` alone with `enable: true` ran, all WPA2 with `enable_wpa3` and `need_set_vlan` false. The gate refuses everything else: `enable: true` on 5 GHz, a name or password change while on, WPA3, a VLAN or another security, bands whose name or password differ, and `band2_4` on while 5 GHz is on. Local access is also refused when the two bands' `host_isolation` differ.
- The M4 returned an SSID already; check that it isn't the main network's name before turning it on.
- Source: Atlantis `testdata/m5/wifi_probe_iot_{enable,ssid,password}.json` (all "pass"); app behaviour.

### D. WPS: `0x4216` (guarded; outer key capture-confirmed, item keys app-derived)

```json
{"operation": "set", "params": {"wps_list": [{
  "device_id": "<node id>", "wps_state": "scanning", "remaing_time": 120,
  "client_accessed": false, "last_error_code": 0}]}}
```

- One item, for the chosen Deco. Take `client_accessed` and `last_error_code` from the read. `remaing_time` (the Deco's spelling) is an int, set to `scanning_time` from `0x4215`, 120 here. **Stop** is the same item with `"wps_state": "idle"`; the app sends 120 there too.
- Don't send a top-level `enable`: that is the newer WPS switch and the M4's read has none.
- The app allows one Deco at a time and polls `0x4215` every 5 s until `idle`. Then `client_accessed: true` means a device joined; otherwise see `last_error_code`.
- **Security:** for up to 2 minutes, anyone in range who presses WPS can join the main network. A joined device keeps access until the Wi-Fi password changes. Stopping closes the window but **does not undo a join**.
- Not available when the network name is hidden; the app also special-cases WPA3-only.
- The TMP control port may close 5 to 14 s after a write, so polling and Stop may be unreachable during the window. Rely on the Deco's own timeout.
- `snapshotReads`: `0x4215`, `0x4012` (to spot the new device). Verify: state is `scanning`, or already `idle` with a join. Cuts nothing.
- Source: app behaviour; pydeco `opcodes.py`.

### E. Bandwidth Enhancement: `0x4252` (app-derived; not offered on the M4)

App body: `{"enable_ht160": <bool>}`. The M4's read returns the **string** `"1"`, so even the type is unsure. The app hides the row on the M4. Its text describes moving "from band 4 to band 3", which "may cause some devices to disconnect". On our M4 the backhaul is in band 4 at 80 MHz although the flag reads `"1"`, so the flag seems to do nothing here. Show it read-only or not at all. Don't write it.

### Test order

1. B with the limit off and guest off: same values written back. 2. B on, then restore. 3. A only if local access is wanted. 4. C on 2.4 GHz with a test name and strong password, then off. 5. D last, someone beside the Deco: start, then stop. Every step restores the `0x4009` snapshot.

## Safe test plan (one go-ahead per new shape, panel host on Ethernet, Deco app on a phone as fallback)

Preconditions: Deco app closed for the run, one login per run, snapshot `WIRELESS_GET` (+ `CLIENT_LIST_GET` to count guest clients, `interface: "guest"`) before each write, `allowUnverified` only in `scripts/live/`.

0. **Read-only:** `WIRELESS_GET`; check the shape matches this document (keys, types, guest off, no guest clients).
1. **Guest on → off** (while guest is off and unused, this is the throwaway): send §1 `enable: true`, read back both bands, then `enable: false`, read back. Expect two radio restarts. Restore: §1 with `false`, or the app's Guest Network switch.
2. **Guest SSID while guest is off:** §2 delta with a test name, read back, then the snapshot `ssid` string, read back.
3. **Guest security while off:** `{encryption_mode: "wpa2", password: b64(test)}`, read back, then `{encryption_mode: "none", password: ""}`, read back; confirm the read equals the snapshot (`password: ""`).
4. **Guest duration while off:** `access_duration: 3600` (int), read back `"3600"`, restore `-1`.
5. **Fast roaming** on → off; **beamforming** write-back of the current value first, then off → on; **Wi-Fi schedule** idempotent write-back of the snapshot (5 keys, `has_set_wifi_schedule` as read). A real schedule change only with someone present, with a window that does not cover the test time.
6. **Main network** (only on request, every time a go-ahead, Ethernet, QR shown first): Hide Network on → off, then name/password change and restore. Band toggles last.
7. Confirm each end state in the Deco app, record evidence in `docs/capabilities.md`, promote grades.

## Read-back verify keys (per write)

| Write | Compare | Partial vs read-modify-write |
|---|---|---|
| Guest on/off | `band2_4.guest.enable`, `band5_1.guest.enable` | partial (delta) |
| Guest name / password / security | `guest.ssid` (decoded), `guest.password` (decoded), `guest.encryption_mode`, both bands | partial (delta); fallback app form |
| Guest duration | `Number(guest.access_duration)`, both bands | partial (delta) |
| Main name / password / security / hide | the 5 `host` keys, both bands | RMW of the `host` object only, per band |
| Band on/off | `bandX.host.enable` for the toggled band; the other band's `host.enable` unchanged | RMW of that band's `host` object |
| Fast roaming | `enable` | one key (partial = full) |
| Beamforming | `enable` | one key |
| Wi-Fi schedule | `enable`, `time_begin`, `time_end`, `enable_band2_4`, `has_set_wifi_schedule` | RMW of the 5-key object |

Snapshot reads (`snapshotReads`): `WIRELESS_SET` → `WIRELESS_GET`, `CLIENT_LIST_GET`. `0x4209` → `FAST_ROAMING_GET`. `0x421C` → `BEAMFORMING_GET`. `0x43C3` → `WIFI_SCHEDULE_SETTINGS_GET`, `ECO_MODE_SETTINGS_GET`, `WIRELESS_GET`.

## Sources

Upstream commits (shallow clones in `research/upstream/`, git-ignored):

- averagenative/deco-local (MIT) `90e153a23889f7ae746d3365f1d98e4342523fb2`, X60 fw 1.7.1. `docs/WRITES.md` (envelope, schedule, isolation, beamforming, set_wireless disruptive, full write-back, guest delta, trap, units); `deco_api.py` (`_update`, schedule, beamforming, `write_wireless`, `set_wireless`, `access_duration` int); `deco_features.py` (`wifi`, `set_wifi_network`); `deco_disruptive_test.py`; `docs/FEATURES.md`; `README.md`.
- t0mer/Atlantis (Apache-2.0) `470b0165113a17c93abaa04d29f8815143609728`, M5 fw 1.9.1. `internal/deco/tmpclient/wifi.go` (verified writes, encryption list, read, patch one network, send, read back, undo, `applyPatch`, confirm, validation); `testdata/m5/wireless_get.json`, `wifi_probe_guest_enable.json`, `wifi_probe_guest_ssid.json`, `wifi_probe_guest_encryption.json`, `wifi_probe_iot_*.json`; `internal/deco/tmp/session.go` (envelope); `cmd/atlantis/wifiprobe.go`; `README.md`.
- mthsg/pydeco-tmp (MIT) `1e187b68befbc0dfc8f30b19fa5e229cc91388f9`. `src/pydeco/opcodes.py` (reads, guest set capture-confirmed with params per band, WPS, 11R_SET capture `{"enable": true}`); `src/pydeco/transport.py` (envelope); `CHANGELOG.md`.
- PedroGrilo/tplink-deco-dashboard (MIT) `fe36e2b693e08f6f9579f122cda127725a6ab555`, built from app 3.10.795, not run on hardware. `server/deco/wifi.ts`; `server/deco/api.ts`; `server/deco/tmp.ts`; `shared/wifi.ts`.
- ukbodypilot/deco-local (MIT) `81692b56e90a1be9f8b79084c5aed739f60d7fd2`. `deco_local/tmp.py`: guest and 11R sets "upstream-confirmed, not re-tested here" (echo of pydeco).
- msageha/tplink-deco-be85-api (**GPL-3.0, facts only**, nothing copied) `b07a588c7d492874236fa598ff4c0afd7a57cb1c`, BE85 fw 1.2.4. `src/deco/catalog.py` (route names); `README.md` (guest enable delta verified; same-value writes accepted; luci guest write → HTTP 500); `src/deco/tmp.py` (writes TMP string numbers back as strings).
- Project: fixtures `0x4009`, `0x4208`, `0x421b`, `0x43c2`, `0x4251`, `0x42f0`, `0x4215`, `0x43c0`, `0x4012` in `src/server/deco/fixtures/`; `docs/capabilities.md`; `src/server/deco/denylist.ts` (GUARDED, ENABLED_GUARDED); `src/server/deco/registry.ts`; `docs/app-ui-notes.md`; `docs/parity.md`.

## Confidence

| Write | Grade | Why |
|---|---|---|
| `0x4008` guest `enable` delta | **upstream-verified** (X60; BE85 per msageha; M5 with whole guest object) | three models, the app's own toggle shape |
| `0x4008` guest `ssid` / `password` / `encryption_mode` (`none`↔`wpa2`) | **upstream-verified** (M5, whole guest object); delta form **inferred** from the verified enable delta | first M4 send settles the delta |
| `0x4008` guest `access_duration` (int) | **app-derived** | type contradicted by msageha (string) |
| `0x4008` guest local access / bandwidth limit | **m4-verified**, Guest Network off only | jobs 87-89 and 99-101; Additions, sections A and B |
| `0x4008` main `ssid` / `password` (5-key host per band) | **upstream-verified** (M5) + app-derived (same form) | same 5 keys on the M4 |
| `0x4008` main `encryption_mode` | shape upstream-verified (M5), values **app-derived** | |
| `0x4008` `enable_hide_ssid` | **app-derived** | Atlantis code path unverified; BE85 same-value write accepted |
| `0x4008` Band (per-band `host.enable`) | **app-derived** | no upstream ran it |
| `0x4209` fast roaming `{enable}` | **capture-confirmed** (pydeco) | PedroGrilo agrees |
| `0x421C` beamforming `{enable}` | **upstream-verified** (X60 write-back only) | not flip-tested anywhere |
| `0x43C3` Wi-Fi schedule (5 keys) | **upstream-verified** (X60 write-back only) | app form (PedroGrilo) agrees on keys |
| `0x4252` | **app-derived** | not offered on the M4 (Additions, section E) |
| `0x42F1` | does not fit M4 | park |
| `0x4216` WPS | outer key **capture-confirmed** (pydeco), item keys **app-derived**; **guarded** | Additions, section D |
| `0x4008` IoT | **m4-verified**, WPA2, 5 GHz never on | jobs 95-98; Additions, section C |
| the others above on the M4 | see `docs/capabilities.md` (`0x4008` row) | |
