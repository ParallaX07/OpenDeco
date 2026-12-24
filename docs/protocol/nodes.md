# Nodes: Location (nickname), Reboot, Reboot Schedule

Scope: Deco M4R v2, firmware `1.8.2 Build 20251027 Rel. 36869`, two nodes.
Research date: 2026-12-22. No router or cloud was contacted for the research. Sources are the fixtures, upstream code at the commits under **Sources**, and behaviour observed in the Deco app 3.10.795. Nothing here had been sent to the test M4 when researched.

**Corrections to earlier notes**

1. The reboot body key is **`device_list: [{device_id}]`**, not `device_id_list: [...]`.
2. `custom_nickname` is **base64**, and is **left out** for a preset. deco-local's helper sends it raw and always: do not port it as is.
3. **Every master reboot, scheduled ones included, is expected to change the SSH host key**, so the panel stays locked out after it until the user accepts the new key. A Reboot Schedule makes that a recurring event.

## Opcodes

| Hex | Name (`src/server/deco/opcodes.json`) | Kind | Route (msageha, fact) | Denylist / guarded | Risk tier | Confidence |
|---|---|---|---|---|---|---|
| `0x400F` | `DEVICE_LIST_GET` | read | `device/device_list` | neither | none | `m4-read` |
| `0x4003` | `NICKNAME_SET` | write | `cloud/nickname/write` | neither | cosmetic | preset: `app-derived`; custom: `app-derived`. X60 accepted a write-back of the keys |
| `0x4016` | `DEVICE_LIST_REBOOT` | write | `device/system/reboot` | **guarded** (`denylist.ts:88`) | disruptive | one satellite: `m4-verified` (job 111, 2026-12-22); master / all nodes: `app-derived` |
| `0x42E0` | `REBOOT_SCHEDULE_GET` | read | `device/reboot/read` | neither | none | `m4-read` |
| `0x42E1` | `REBOOT_SCHEDULE_SET` | write | `device/reboot/write` | **guarded** (`denylist.ts:102`) | disruptive once enabled; harmless as a disabled write-back | write-back: `upstream-verified` (X60); real change: `app-derived` |

The route group for `0x4003` is named `cloud`. No source shows whether the Deco also copies the nickname to TP-Link's cloud. The app's own call is the local opcode.

## Envelope

Use `{"operation": "<op>", "params": {...}}`, the form the test M4 already accepts. The app itself sends `{"config_version": <ms>, "params": {...}}` with **no** `operation`, so no operation string comes from the app. The strings below are deco-local's, sent live on the X60: `"set"` for `0x4003` and `0x42E1`, `"reboot"` for `0x4016`.

---

## 1. Location: `0x4003` NICKNAME_SET

### Read back: `0x400F`

On the test M4 each `device_list` entry has `nickname` (a preset such as `"bedroom"`) and **no `custom_nickname` key**. When a custom name is set, other models report `nickname: "custom"` plus `custom_nickname` in base64 (Atlantis, M5). Atlantis also handles firmware that puts base64 text in `nickname` itself.

### Write body

One node per request. Partial: only these keys.

Preset:

```json
{"operation": "set", "params": {"device_id": "<as read from 0x400F>", "nickname": "<preset>"}}
```

Custom:

```json
{"operation": "set", "params": {"device_id": "<as read>", "nickname": "custom", "custom_nickname": "<base64 of the UTF-8 text>"}}
```

| Key | Type | Notes |
|---|---|---|
| `device_id` | string | echo from `0x400F` |
| `nickname` | string enum | below |
| `custom_nickname` | string, base64 | custom only; the app omits it for presets. The app accepts 1-64 **characters** (not bytes) |

Presets: `bedroom`, `hallway`, `kitchen`, `living_room`, `master_bedroom`, `office`, `study`, `garden`, `garage`, `front_door`, `back_yard`, `basement`, `family_room`, `study_room`; plus `custom`.

The panel sends presets only: the gate and the API refuse the custom shape, and a node that already has a custom name is not changed, because the undo could not be sent. The custom shape above is kept for reference.

**Avoid these four on the M4 until tested: `garden`, `garage`, `front_door`, `back_yard`.** The app sends them as plain presets only when the Deco has the `location_custom` or `different_nickname` component. Otherwise it sends `nickname: "custom"` with a marked `custom_nickname` (two spaces and two form feeds before the preset key), presumably because older firmware rejects the value. We do not know whether the M4 has either component: the `0x4001` fixture was captured with an empty body and lists only three components. A plain custom text such as "Garage" avoids the question.

### Verify, undo, side effects

- **Snapshot and verify:** `0x400F`. Match by `device_id`: `nickname` equals the sent value, and for a custom name `custom_nickname` equals the sent base64. For a preset, do **not** require `custom_nickname` to be absent: whether an old one lingers is unknown. If the M4 echoes raw text instead of base64, stop and record it.
- **Undo:** send the snapshot's `nickname` as a preset (if it is one the app sends plainly).
- **Side effects:** none documented. The app shows no warning, does not drop the connection and only updates its cache.
- deco-local re-sent the current name on the X60 ("Idempotent-verified"). No upstream changed a name and read it back.

---

## 2. Reboot: `0x4016` DEVICE_LIST_REBOOT

### Write body

One Deco:

```json
{"operation": "reboot", "params": {"device_list": [{"device_id": "<as read from 0x400F>"}]}}
```

Reboot Network: **one request** listing every node.

```json
{"operation": "reboot", "params": {"device_list": [{"device_id": "<id 1>"}, {"device_id": "<id 2>"}]}}
```

- **Which nodes:** the app includes the master, and every other node that is online and is not an EasyMesh agent.
- **Order:** Reboot Network keeps the order of the app's own device list. The multi-select screen (System → Reboot Deco) sorts the ids as strings. The two disagree, so the app does not rely on order. There is **no evidence that satellites must come first**. Using the `0x400F` order is fine.
- Do not split "all" into one request per node. The app doesn't, and once the master goes down the rest can't be sent.
- **Reply:** `{"reboot_time": <int seconds>}`, the Deco's own estimate. No source records a real value.

Wrong shapes for this opcode: `{device_id_list: [...]}` and `{mac_list: [{mac}]}` (the **web** route `admin/device?form=system` used by PedroGrilo and roquerodrigo).

### How the app waits

It **does not poll** on the reboot screen. It runs a progress bar for `reboot_time` seconds (minus 5 when over 5), then refreshes. When the target includes the Deco it is connected to, it also marks the connection as expected to drop. The confirmation says internet is lost temporarily.

### Downtime seen by others

| Source | What happened |
|---|---|
| deco-local, X60, **satellite**, over TMP | still up for about 45 s after the ACK, then offline; briefly back at about 2 min, down again, stable after about 4.5 min |
| deco-local README | 3-5 min; rebooting the main Deco takes the whole network down |
| ukbodypilot, X55 | after a reboot from the app, the control port stayed closed for 45+ min while the web UI worked |
| the test M4 (reboot from the app, 2026-12-19) | new SSH host key (`docs/capabilities.md:21`); duration not recorded |

**No upstream has rebooted a master, or all nodes, over TMP.**

### Requirements for the gate

- **An ACK is not proof.** Verify with `0x400F`: the satellite must be seen away (missing, or `group_status` not `connected`), then `connected` again, and stay so over several polls. deco-local starts polling at 45 s, polls every 15 s for up to 420 s, and counts a node that was never seen down as back only after 150 s. Our floor is the 30 s loop in `limits.ts`.
- **The list can miss the reboot.** The test M4, 22 Dec 2026 (job 90, satellite): the host's pings to the satellite failed from 26 s after the ACK for about 2 min, came back, failed once more for 3 s, then held, while `0x400F`, read every 30 s, said `connected` throughout. So the panel host also pings the satellite (address from the pre-write `0x400F`, private IPv4 only, one packet every `watchPingGapMs`). `rebootPingMisses` misses in a row after at least one reply count as away too, and a satellite that had replied must be replying again before the job ends `done`; if it never does, the job fails and stops writes at `rebootWatchMaxMs`. A host that gets no reply at all (no ICMP right, no address) goes by the list alone, so a reboot the list misses ends `done` with the unproven note. A panel restart during the watch fails the job and stops writes, as before. A return that only the list saw (the satellite does not answer a ping at the end) is also "unproven", and the audit row names what saw the outage (ping or node list).
- **Proven on the test M4** (job 111, 22 Dec 2026, one satellite): seen away by ping from 18:30:42Z and back by 18:35:42Z (independent 1 s ping: a 114 s gap, then a 9 s gap, steady from 18:33:17Z). The panel sends only a one-satellite list; the main Deco, several Decos and an empty list are refused.
- **Never auto-resend.** Because the node stays up for about 45 s, "still online" is not a failed send. A retry could cause a second reboot.
- **Master in the list:** the session, Wi-Fi, DHCP and internet all drop, and the panel cannot verify through TMP until the user accepts the new host key. End the job as "sent, waiting for the Deco", probe no faster than the existing rules, then ask for the key. Never auto-accept it.
- **Satellite only:** our SSH session ends at the master, so its key should not change (inferred). Clients on that satellite drop or roam.
- **Snapshot:** `0x400F`, plus `0x4012` (who was connected) and `0x4004` (internet state, for the check afterwards).
- **Undo:** none. A reboot cannot be recalled. Settings should survive, so there is nothing to restore; a mismatch afterwards is a finding to report, not a write to send.
- Refuse while another write job runs, and refuse if a target is not `connected`.

---

## 3. Reboot Schedule: `0x42E0` / `0x42E1`

### Read shape (the test M4, `fixtures/0x42e0`)

```json
{"enable": false, "setting": {"time": 180, "mode": "every_day"}}
```

### Write body

Full object, the app's shape:

```json
{"operation": "set", "params": {"enable": true, "setting": {"mode": "every_week", "day": 6, "time": 180}}}
```

| Key | Type | Values |
|---|---|---|
| `enable` | bool | |
| `setting.mode` | string | `every_day` or `every_week` |
| `setting.day` | int | **0 = Monday, 1 Tuesday, 2 Wednesday, 3 Thursday, 4 Friday, 5 Saturday, 6 = Sunday** |
| `setting.time` | int | minutes after midnight in the router's time zone (180 = 03:00), 0-1439 |

- **`day`:** the app always sends it, even for `every_day` (0 when the read had none). The test M4 omits it from the read in `every_day` mode, so verify `day` only when `mode` is `every_week`. The numbering is not JavaScript's `getDay()` (0 = Sunday): convert.
- **Int vs string:** `time` is an int in both directions on the M4. No source shows a string for this pair, but coerce to int as for LED.
- `every_month` exists only in a separate, unused data layer of the app. Do not offer it.
- **Applies to every Deco.** The body has no node selector.
- The app has a string saying the system time must be "Get from Internet", but it belongs to the other module; `SYSTEM_TIME_GET` `0x427C` is absent on the M4, so this can't be checked locally.

### Disabled write-back: yes

```json
{"operation": "set", "params": {"enable": false, "setting": {"time": 180, "mode": "every_day"}}}
```

This echoes the M4 read exactly, without `day`. deco-local did the same kind of merged write-back on the X60 and it was accepted. It proves the envelope and keys, **not** that `every_week`/`day` work or that a schedule runs.

### Verify, undo, side effects

- **Snapshot and verify:** `0x42E0` (`enable`, `mode`, `time`, and `day` when weekly).
- **Undo:** write the snapshot object back with `enable: false`. If `day` was changed while `mode` is `every_day`, the old value can't be read or restored; it has no effect.
- **No immediate disruption**, but an enabled schedule reboots the whole mesh unattended, with downtime as in section 2 and, very likely, a **new host key each time**. The enable dialog should say so, and polling should pause around the scheduled time.
- A router clock that is wrong would fire the schedule at the wrong time.

---

## Differences between sources, and what applies to the M4

| Topic | Sources | M4 |
|---|---|---|
| Reboot key | app + deco-local: `device_list:[{device_id}]`; web route: `mac_list` | `device_list:[{device_id}]` (two independent sources) |
| Reboot operation string | deco-local `"reboot"`; app sends none | `"reboot"` |
| `custom_nickname` | app + Atlantis reads: base64; deco-local writer: raw | base64 |
| Preset with `custom_nickname` | app omits it; deco-local always sends it | omit |
| Outdoor presets | plain only with a component | unknown: don't offer |
| Schedule `day` | app always sends; deco-local echoes the read | send for weekly; echo the read for the write-back |

## Safe test plan

Each new shape needs approval. Deco app closed, one login per run, panel host on Ethernet. Compare with the last recorded state first and ask if it differs.

1. **Location (cosmetic):** on the satellite, write back the current preset → read `0x400F` → change to `office` → read → restore the old preset → read. The custom shape is not sent. Check the name in the Deco app.
2. **Reboot Schedule, disabled write-back** → read `0x42E0`, equal to the snapshot.
3. **Reboot Schedule, real change, still disabled:** `every_week` with a `day` and `time`, `enable: false` → read → restore. This tests `day` with no reboot risk. The M4 may drop settings while disabled; if so, stop and report.
4. **Reboot Schedule enabled:** only with its own approval, with the next run at least 12 h away → read → disable at once → read. **Worst outcome: if the disable fails, the whole network reboots at that time**, and it must be turned off in the app.
5. **Reboot one Deco: the satellite**, attended, app ready on a phone. Record the ACK, `reboot_time`, and when it goes and returns.
6. **Reboot Network / the master:** separate approval, last. Worst outcome: no internet or Wi-Fi for several minutes, the panel locked out until the new key is accepted, and possibly a control port that stays closed for much longer (45+ min on the X55).

Reboot and schedule are guarded and were enabled on 2026-12-22, with approval **every time** for a reboot; step 5 has run (job 111). No source lists error codes for these opcodes: anything but `0` stops the run.

## Unknown (no source)

- Whether the M4 has `location_custom` / `different_nickname`, and what it does with an outdoor preset.
- Whether `custom_nickname` disappears after going back to a preset.
- `reboot_time` on the M4, master downtime, and how long the control port stays closed.
- Whether the Deco acts on duplicate or unknown ids in `device_list`.

## Sources

Behaviour observed in the Deco app 3.10.795.

Upstreams (`research/upstream/`):

- averagenative/deco-local (MIT) `90e153a2`, X60: `deco_api.py:550-552` (schedule), `:649-653` (nickname, raw), `:758-764` (reboot); `docs/WRITES.md:55, 83, 113, 125`; `docs/PROTOCOL.md:69`; `deco_features.py:29-30`; `deco_disruptive_test.py:145-175`; `README.md:201`; `deco_desktop/screens/settings.py:242`.
- t0mer/Atlantis (Apache-2.0) `470b0165`, M5: `internal/deco/tmpclient/parse.go:25-33` (nickname read). It refuses `0x4016`.
- ukbodypilot/deco-local (MIT) `81692b56`, X55: `README.md:163`.
- mthsg/pydeco-tmp (MIT) `1e187b68`: `opcodes.py:105` (schedule read only).
- PedroGrilo (MIT) `fe36e2b6`: `server/deco/tmp.ts:33, 57` (nickname listed, untested); web reboot uses `mac_list`.
- roquerodrigo/tplink-deco-api (MIT) `6f6f3565`: `docs/endpoints/device.md:60, 154-156`.
- msageha (**GPL-3.0, facts only**) `b07a588c`: `src/deco/catalog.py:290, 323-324, 335`.
- Project: fixtures `0x400f`, `0x42e0`, `0x4001`; `docs/capabilities.md:21`; `src/server/deco/denylist.ts:88, 102`.
