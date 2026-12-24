# Clients, blocking and address reservation

Rename, device type, priority, isolation, Specified Connection, Mesh Technology, block/unblock, removal of offline clients, DHCP address reservation, and a note on the Network Optimization scan. Scope: Deco M4R v2, firmware `1.8.2 Build 20251027 Rel. 36869`.
Research dates: 2026-12-09 (upstreams), 2026-12-22 (app 3.10.795: sections 2, 3 and 9-14). No router or cloud was contacted for the research. Sources are upstream code read at the commits listed under **Sources**, and behaviour observed in the app.

**Corrections from the 2026-12-22 pass**

1. **`0x4090` is a remove, not a read.** There is no `0x4090` list read. Never send it in a sweep. The list comes from `0x4012`.
2. **`0x424F` starts a channel scan.** The app calls it as a GET, but it is not a passive read (section 14).
3. **Device type on the M4 is the rename shape with a new `client_type`.** The app never sends `client_type` together with `custom_client_type` + `has_set_client_type: true`: it is one form or the other.
4. **"All via `0x4013`, full client entry" is only true for Specified Connection** and one of three isolation paths. Type, Mesh Technology and the isolation list send partial entries.

## Opcodes

| Hex | Name (`src/server/deco/opcodes.json`) | Kind | TMP route (msageha catalog, fact) | Denylist / guarded | Grade on the test M4 |
|---|---|---|---|---|---|
| `0x4012` | `CLIENT_LIST_GET` | read | `client/client_list/read` | neither | `m4-read` |
| `0x4013` | `CLIENT_LIST_SET` | write | `client/client_list/write` | neither | `upstream-verified` (rename: M5 Atlantis; X60 deco-local) |
| `0x4017` | `CLIENT_LIST_BLOCK` | write | `client/black_list/block` | neither | `upstream-verified` (X60) |
| `0x4018` | `BLOCKED_LIST_GET` | read | `client/black_list/list` | neither | `m4-read` |
| `0x4019` | `BLOCKED_LIST_UNBLOCK` | write | `client/black_list/unblock` | neither | `upstream-verified` (X60) |
| `0x4302` | `CLIENT_ISOLATION_GET` | read | `client/client_isolation/read` | neither | `m4-read` |
| `0x4303` | `CLIENT_ISOLATION_SET` | write | `client/client_isolation/write` | neither | `m4-verified` (jobs 116/119) |
| `0x4090` | `CLIENT_LIST_REMOVE` | **write** | `client/client_list/remove` | neither | `app-derived` (the same body works on a BE65 over the web route) |
| `0x424F` | `NETWORK_OPTIMIZATION_SCAN` | **action** (called as a GET) | `network_optimize/acs_optimize/read` | neither | `app-derived` |
| `0x40C0` | `IP_RESERVATION_LIST_GET` | read | `client/addr_reservation/getlist` | neither | `m4-read` |
| `0x40C1` | `IP_RESERVATION_LIST_ADD` | write | `client/addr_reservation/add` | neither | `upstream-verified` (X60) + `capture-confirmed` (pydeco) |
| `0x40C2` | `IP_RESERVATION_MODIFY` | write | `client/addr_reservation/modify` | neither | `upstream-verified` (X60) + `capture-confirmed` (pydeco) |
| `0x40C3` | `IP_RESERVATION_LIST_REMOVE` | write | `client/addr_reservation/remove` | neither | `upstream-verified` (X60) |

Related reads used for checks: `0x423D` `CLIENT_LEASE_GET`, `0x4213` `DHCP_GET`, `0x4211` `LAN_IP_GET`, `0x4219` `BANDWIDTH_GET` (all `m4-read`).
Out of scope: the access-control white/apply lists `0x4401-0x4407` (absent on the M4, status 12) and `0x421A` `BANDWIDTH_SET` (QoS).
Registry rows exist for the 2026-12-09 opcodes, `0x4302`, `0x4303` and `0x4090` (both held at `inferred`, the panel refuses them), not for `0x424F`.

## Envelope and `operation` strings

Send `{"operation": "<op>", "params": {...}}` without `config_version`, as for the LED and IPv6 writes the M4 already accepted (`docs/capabilities.md:21-23`). Use deco-local's strings, the ones its live tests sent:

| Opcode | `operation` (deco-local, sent live) | Route op (msageha) | Atlantis / pydeco |
|---|---|---|---|
| `0x4013` | `"set"` | `write` | none (`config_version` envelope) |
| `0x4017` | `"block"` | `block` | none |
| `0x4019` | `"unblock"` | `unblock` | none |
| `0x40C1` | `"add"` | `add` | none |
| `0x40C2` | `"edit"` | `modify` | none |
| `0x40C3` | `"remove"` | `remove` | none |

The opcode selects the handler. The `operation` string does not. Evidence: the test M4 accepted `"set"` on `0x401B` and `0x4007`, whose route op is `write` (msageha `catalog.py:322, 483`). deco-local's `"edit"` on `0x40B2` (route op `modify`) also verified on the X60 (`WRITES.md:103`). deco-local states this rule at `WRITES.md:15-16`. A body with no envelope answers `{"error_code":1,"msg":"invalid args"}` (`WRITES.md:14`).

## Read shapes on the test M4

### `0x4012` CLIENT_LIST_GET (`src/server/deco/fixtures/0x4012_CLIENT_LIST_GET.json`)

Top level: `{"priority_count_max": 16, "client_list": [...]}`. Per entry:

| Field | Type on M4 | Notes |
|---|---|---|
| `mac` | string | uppercase with dashes on the M4 (see **MAC format**) |
| `name` | string, base64 | UTF-8 name |
| `client_type` | string | seen on M4: `phone`, `pc`, `iot_device`, `entertainment`. Elsewhere: `tablet` (M5), `tv` (Atlantis tests) |
| `enable_priority` | bool | all `false` on M4 |
| `remain_time` | int | all `0` |
| `owner_id` | string | `""` (no parental profiles, `0x4029` empty) |
| `space_id` | string | `"1"` |
| `interface` | string | `"main"` (also `guest`/`iot` on other networks) |
| `enable_isolation` | bool | per-client isolation |
| `access_host` | string | `"1"` |
| `online` | bool | |
| `ip` | string | `""` when offline |
| `wire_type` | string | `wireless` / `unknown` (offline) |
| `history_wire_type` | string | some entries only |
| `link_priority` | `{band_auto: bool, device_auto: bool}` | some entries only ("Specified Connection") |
| `client_mesh` | bool | online entries only ("Mesh Technology") |
| `linked_device_info` | object | online entries only (node, band, signal) |

**Missing on the M4 compared with other models:** `time_period` and `has_set_client_type` (both on M5 fw 1.9.1, Atlantis `testdata/m5/client_list_get.json`, `client_rename_probe.json`), `custom_client_type`/`has_set_client_type` (X60: deco-local displays them, `deco_desktop/screens/clients.py:21`, `web/index.html:683`), and the top-level `speed_limit_count_max` (X60, `docs/FEATURES.md:31`).

There is **no "blocked" flag** in the client list. Blocked clients stay in it as offline entries: both fixture blocked MACs (`MAC-00000010`, `MAC-00000030`) also appear in `0x4012`. Blocked state comes from `0x4018` only.

`priority_count_max` (16 on M4, 128 on M5) is the cap on clients with `enable_priority: true` at once. That meaning is inferred from the name. No source documents it. The UI should refuse to enable a 17th.

### `0x4018` BLOCKED_LIST_GET (`fixtures/0x4018_BLOCKED_LIST_GET.json`)

```json
{"client_list": [{"mac": "MAC-…", "name": "<b64>", "client_type": "phone"}], "max_count": 128}
```

The empty list is `{"client_list": [], "max_count": 128}` on M5 TMP (Atlantis `testdata/m5/blocked_list_get.json`). PedroGrilo reports `{}` instead of `[]` for an empty list through the X55 **web** API (`server/deco/api.ts:521-522`). Parse both.

### `0x40C0` IP_RESERVATION_LIST_GET (`fixtures/0x40c0_IP_RESERVATION_LIST_GET.json`)

```json
{"reservation_list_max_count": 64, "reservation_list": [{"mac": "MAC-…", "ip": "192.168.68.111"}, {"mac": "MAC-…", "ip": "192.168.68.101"}]}
```

Entries are only `{mac, ip}`. **There is no name.** The app's name comes from joining on the client list. Reservations for offline clients with IPs **inside** the DHCP pool (`0x4213`: `start_ip 192.168.68.100`, `end_ip 192.168.68.250`) were seen, so in-pool reservations work on the M4.

### MAC format

**Measured on the test M4 (2026-12-09):** all `mac` values in live reads of `0x4012`, `0x4018` and `0x40C0` are uppercase hex with dashes (`XX-XX-XX-XX-XX-XX`), checked by pattern only, no value printed. This settles rule 3 below; the paragraph that follows is the pre-check reasoning.

The fixtures and the raw probe output (`tools/probe/probe-out/*/tmp`) are already redacted to `MAC-xxxxxxxx`. `scripts/fixtures/redact.ts:18, 36-38` accepts any separator and drops the original form, so **the M4's wire MAC format is unknown from our data.** Upstreams all report uppercase with dashes on TMP:
- X60: `AA-BB-CC-DD-EE-FF` (deco-local `WRITES.md:26`, `deco_api.py:495`, `deco_rest.py:203`, demo data `deco_demo.py:42`).
- M5: Atlantis `decode.go:46, 69-70` ("the device's AA-BB-CC-DD-EE-FF"). Its sanitizer keeps the separator and case (`fixture/sanitize.go:256-275`), and the M5 testdata shows `02-00-00-00-00-01`.
- X55: PedroGrilo `normMac` uppercases and swaps `:` for `-` (`api.ts:76`).

Rules: (1) for an existing client, blocked entry or reservation, **echo `mac` exactly as read** (Atlantis `client_name.go:74`; PedroGrilo modify/remove use the reservation's own `cur.mac`, `api.ts:556-569`). (2) For a new MAC (a custom reservation), send **uppercase with dashes**. (3) The first live step should log only the *shape* of one `0x4012` MAC (separator and case, no value) to confirm it.

## Write bodies

### 1. Rename: `0x4013` CLIENT_LIST_SET

Atlantis shape, verified on M5 with a changed name read back (ASCII and Hebrew) and restored (`client_name.go:71-84, 94-121`; record `testdata/m5/client_rename_probe.json` `"result":"pass"`). Atlantis says this is the sparse entry the app's rename screen sends (`client_name.go:19-22`):

```json
{
  "operation": "set",
  "params": {
    "client_list": [{
      "mac": "<as read>",
      "name": "<base64 of UTF-8 new name>",
      "user_set_name_type": true,
      "client_type": "<as read>",
      "enable_priority": <bool as read>,
      "remain_time": <int as read>,
      "space_id": "<as read>"
    }]
  }
}
```

- The body is **partial**: one entry, those keys only, each copied from the current entry only if the read has it. Do not send the whole client object (no `online`, `linked_device_info` and so on). No source sends that.
- **`user_set_name_type: true` is required in practice.** PedroGrilo (X55, web API): "Without user_set_name_type the firmware acknowledges the write but keeps the old name" (`api.ts:511`). It is **write-only**: the GET never reports it (Atlantis `client_name.go:91-93`). So a restore cannot reset the old value and sends `true`.
- deco-local's `set_client` sends only `{mac, name}` (`deco_api.py:640-647`), and `WRITES.md:82` calls it "**Idempotent-verified**": it re-sent the current name, so it could not have caught a silently ignored rename. This is weaker evidence than Atlantis's. Use the Atlantis shape. It is still `0x4013` with a base64 name, with three echoed keys and the flag added.
- `owner_id` is **not** sent by any upstream rename. Leave it out.
- Name limits: Atlantis checks 1-64 bytes of valid UTF-8 with no control characters (`client_name.go:58-69`). That is its own check, not a device-proven limit.
- Online or offline: no source says. Atlantis refuses when the client isn't listed (`client_name.go:42-56`). PedroGrilo requires online (`api.ts:509`) because its web-API read lists online clients only.

Verification read: `0x4012`, the entry with the same `mac` has `name` equal to the sent base64. Grade: **upstream-verified (M5)**.

### 2. Device type: `0x4013` CLIENT_LIST_SET (cosmetic)

**The key set is identical to the m4-verified rename shape.** Only `client_type` differs:

```json
{"operation": "set", "params": {"client_list": [{"mac": "<as read>", "name": "<b64 as read>", "user_set_name_type": true, "client_type": "<new>", "enable_priority": <as read>, "remain_time": <as read>, "space_id": "<as read>"}]}}
```

- **Which form the app uses** depends on the `client_fing` component. Without it: the body above. With it: `custom_client_type: "<Fing name>"` and `has_set_client_type: true`, `user_set_name_type: false`, and no `client_type`. The M4's `0x4012` has neither Fing key and its Client Identification opcode (`0x4385`) is absent, so the first form applies.
- **Allowed values** (the app's own picker without Fing): `phone`, `pc`, `laptop`, `tablet`, `entertainment`, `printer`, `iot_device`, `other`. Do not offer `tv`: it appears only in Atlantis tests.
- **`name` and `user_set_name_type: true` are both needed.** On a BE65 (web route, fw 1.3.3), roquerodrigo changed a type with `{mac, name, user_set_name_type: true, client_type}`. An entry with only `mac` + `client_type` was acknowledged and **silently ignored**.
- **Side effect:** the flag marks the name as set by the user, so changing the type of a client that was never renamed probably pins its current name. The flag can't be read. No disconnect is expected, and the app shows no warning.
- **Snapshot and verify:** `0x4012`: `client_type` equals the sent value and `name` is unchanged. **Undo:** the same shape with the old `client_type` (the flag stays set).

Grade: **app-derived**, plus a real change on a BE65 through the web route. Not yet sent to the M4 with a new type.

### 3. Client priority: `0x4013` CLIENT_LIST_SET

deco-local `set_client_priority` (`deco_api.py:679-687`), "mirrors the app's client entry":

```json
{"operation": "set", "params": {"client_list": [{
  "mac": "<as read>", "name": "<b64>", "client_type": "<as read>", "space_id": "<as read>",
  "enable_priority": <bool>, "time_period": <int minutes, -1 = always>, "remain_time": <same int>
}]}}
```

When disabling, both times are `-1`. Result on X60: "**shape accepted; the device answers `-3501 bandwidth unset` until QoS bandwidth is set**" (`WRITES.md:111`). No upstream has seen it succeed.
- **M4 prerequisite met:** `0x4219` read `has_set_bandwidth: true, enable: true` from 2026-12-08 (the fixture is an earlier read, unset). On a Deco where it is unset, every priority write returns `-3501`. Setting bandwidth is `BANDWIDTH_SET 0x421A` with the GET merged and `bandwidth_mode: "custom"` added (`WRITES.md:112`). It sets `has_set_bandwidth: true` permanently (`WRITES.md:122`) and throttles the line to the entered speeds (deco-local README `:201`). That belongs to the QoS feature, not here.
- **`time_period` is absent from the M4 GET** (present on M5). Sending it is an untested key on this firmware.
- Recommendation: show `enable_priority`/`remain_time` read-only and explains the QoS prerequisite. Settable only after QoS bandwidth is set. Grade: **inferred** (app shape, never accepted by an upstream).

**App 3.10.795 (2026-12-22):** the High Priority switch sends `{mac, client_type, space_id, enable_priority, remain_time, user_set_name_type: false}`, plus `time_period` only for the newer QoS and `first_connected` when present, and no `name`. The M4 read has no `time_period`, so leaving it out is the likelier M4 shape. Still untested because of `-3501`. (2026-12-23: accepted on the test M4 for 1 hour and off, `remain_time` in seconds; see `qos.md` and `capabilities.md`.)

The other per-client fields (`enable_isolation`, `link_priority`, `client_mesh`) are in sections 9-11.

### 4. Block: `0x4017` CLIENT_LIST_BLOCK

deco-local `block_clients` (`deco_api.py:689-694`), live on X60: "blocked an offline client, then unblocked it" (`WRITES.md:104`). PedroGrilo sends the same params over the X55 web API (`api.ts:529-535`).

```json
{"operation": "block", "params": {"client_list": [{"mac": "<as read>", "name": "<b64>", "client_type": "<as read>"}]}}
```

- `name` and `client_type` come from the client's `0x4012` entry (`deco_features.py:77-80`). Echo the base64 `name` string as read rather than decoding and re-encoding it. For a MAC not in the list, deco-local falls back to `name: ""` (base64 of empty) and `client_type: "other"`. PedroGrilo uses the MAC as the name. Neither fallback has been tested.
- The list form allows several clients per request. Send one at a time (one target per gate job).
- Verification read: `0x4018` contains the `mac` with the sent `name`/`client_type`. `0x4012` keeps the client (offline). Grade: **upstream-verified (X60)**.

### 5. Unblock: `0x4019` BLOCKED_LIST_UNBLOCK

```json
{"operation": "unblock", "params": {"client_list": ["<mac as read from 0x4018>"]}}
```

A list of **bare MAC strings**, not objects (deco-local `deco_api.py:696-700`, `WRITES.md:105`; PedroGrilo `api.ts:537-539`). Verification: the MAC is gone from `0x4018`. Grade: **upstream-verified (X60)**.

### 6. Reservation add: `0x40C1` IP_RESERVATION_LIST_ADD

```json
{"operation": "add", "params": {"reservation_list": [{"mac": "AA-BB-CC-DD-EE-FF", "ip": "192.168.68.x"}]}}
```

Sources: deco-local `deco_api.py:494-497`, `WRITES.md:26` (live X60, "ip within the DHCP pool; mac `AA-BB-CC-DD-EE-FF`"), `PROTOCOL.md:64`. pydeco `opcodes.py:187-189` marks `{reservation_list: [{ip, mac}]}` "CONFIRMED from capture". PedroGrilo `api.ts:551-553` sends the same over the X55 web API. Key order doesn't matter. Verification: `0x40C0` contains `{mac, ip}`. Grade: **upstream-verified + capture-confirmed**.

### 7. Reservation modify: `0x40C2` IP_RESERVATION_MODIFY

```json
{"operation": "edit", "params": {"original_mac": "<as read>", "original_ip": "<as read>", "mac": "<new or same>", "ip": "<new>"}}
```

**Flat params, no list.** deco-local `deco_api.py:506-510`, `WRITES.md:27` (live X60). pydeco `opcodes.py:184-186` has the same four keys, capture-confirmed. PedroGrilo `api.ts:555-564` sends `mac = original_mac = cur.mac` to change only the IP. Verification: `0x40C0` has the new pair and no longer the old one. Grade: **upstream-verified + capture-confirmed**.

### 8. Reservation remove: `0x40C3` IP_RESERVATION_LIST_REMOVE

```json
{"operation": "remove", "params": {"reservation_list": ["<mac as read>"]}}
```

A list of bare MAC strings that "matches on MAC" (deco-local `deco_api.py:499-504`, `WRITES.md:28`, live X60; PedroGrilo `api.ts:566-570`). **Contradiction:** pydeco lists `{mac: str}` as **inferred, not confirmed** (`opcodes.py:247-249`). Use the verified list form. Verification: the MAC is gone from `0x40C0`. Grade: **upstream-verified (X60)**.

### Shared rules for sections 9-11 (`0x4013` in the app)

- The body is always `{"client_list": [<one entry>]}`. Unset keys are left out, **except four that the app always sends**: `enable_priority` (bool), `remain_time` (int), `user_set_name_type` (bool) and `space_id` (string). Always echo the current values: leaving them at the defaults (`false`, `0`, `""`) could clear a priority or the space.
- **Every write except rename and device type sends `user_set_name_type: false`.** Whether that un-sticks a custom name on the M4 is unknown. **Check that `name` is unchanged in every read-back**, and run the first test on a client whose name doesn't matter.
- **Silent ignores are possible** (section 2), so an ACK proves nothing. Only the read-back counts.
- `wire_type`, `history_wire_type` and `access_host` are in the M4 read but not in the app's model, so the app never sends them. This differs from the usual "unknown keys survive" rule: drop these three.
- Verification read: `0x4012`. Snapshot: `0x4012`, plus the reads named in each section.
- **Panel guard for all three:** refuse the panel host, the requesting device and Deco nodes.
- The gate for each row is a component that we can't read from our `0x4001` fixture (captured with an empty body). All three rows show in the app on the test M4, and the keys are in our `0x4012`.

### 9. Device Isolation per client: `0x4013` (reversible)

The app has three paths with three bodies:

| Path | Body of the entry |
|---|---|
| More → Device Isolation, add/remove from the list | `{mac, enable_isolation, enable_priority, remain_time, space_id, user_set_name_type: false}`, echoing current values |
| Client detail, global isolation **on** | the whole entry the app holds, with `enable_isolation` changed |
| Client detail, global isolation **off** | first `0x4303 {enable: true}`, then `{mac, enable_isolation: true}` with the four always-sent keys at their **defaults** |

**Use the first.** The third resets priority and `space_id`.

```json
{"operation": "set", "params": {"client_list": [{"mac": "<as read>", "enable_isolation": true, "enable_priority": <as read>, "remain_time": <as read>, "space_id": "<as read>", "user_set_name_type": false}]}}
```

- **The flag alone does nothing visible while `0x4302` reads `enable: false`** (as on the test M4): it is list membership, and the global switch applies it. This comes from the app's flow and text, not from a measurement.
- **Effect when active** (app text): the device keeps internet and can talk to other isolated devices, but can't exchange data with the rest of the home network. No source says it is kicked off Wi-Fi.
- **An isolated panel host or phone may lose the panel.** An isolated server, NAS, printer or TV becomes unreachable from phones.
- The app disables the row for an **offline** client. Whether the Deco accepts one is unknown.
- **Snapshot:** `0x4012`, `0x4302`. **Undo:** the same shape with the old boolean.
- If the M4 ignores this partial, the app's own alternative is the whole-entry form (the section 10 body). It is a different shape and needs its own approval.

Grade: **app-derived**. deco-local lists `enable_isolation` for `set_client`, but only a write-back of a client entry was run.

**On the test M4 (2026-12-22, global switch off):** job 103 sent this partial with the value as read (`false`), done. Job 104 sent it with `enable_isolation: true`: ACKed but not applied (`false` after 6.7 s and in a separate read about 4 min later). Likely reason, not proven: the flag is ignored while the global switch is off. That contradicts the "list membership" reading above, and the flag-first order of section 12.

### 10. Specified Connection: `0x4013` `link_priority` (disruptive for that client)

The app sends the **whole entry it holds**, with `link_priority` replaced. For a client in our `0x4012` that means:

```json
{"operation": "set", "params": {"client_list": [{
  "mac": "<as read>", "name": "<b64 as read>", "client_type": "<as read>", "ip": "<as read>", "online": <as read>,
  "interface": "<as read>", "owner_id": "<as read>", "space_id": "<as read>",
  "enable_priority": <as read>, "remain_time": <as read>, "enable_isolation": <as read>,
  "client_mesh": <as read, only if present>, "linked_device_info": <as read, only if present>,
  "user_set_name_type": false,
  "link_priority": {"band_auto": false, "band": ["band5"], "device_auto": false, "device_id": "<node id>"}
}]}}
```

| `link_priority` key | Type | Values |
|---|---|---|
| `band_auto` | bool | `true` = Auto |
| `band` | list of strings | left out when auto; else one item: `["band2_4"]` or `["band5"]` (`["band6"]` needs a 6 GHz Deco, not the M4) |
| `device_auto` | bool | `true` = Auto |
| `device_id` | string | left out when auto; else a `device_id` from `0x400F` |

Back to automatic: `"link_priority": {"band_auto": true, "device_auto": true}`, which is what the M4 reads by default.

- **Shown when** the entry has `link_priority` (all online clients and only some offline ones in the fixture) and the `client_link` / `client_device` components allow it. The Preferred Deco list needs more than one Deco.
- **The pin is hard, not a preference.** App text: the client "will ONLY connect to" that Deco. If that node is off, or the client lacks that band, **the client can't join Wi-Fi at all**. For a phone, that includes the phone running the panel.
- **Expect a disconnect:** a client on the other node or band has to move. No source measured it, and the app gives no warning beyond the text above.
- App note: all preferences are reset when the Deco network changes.
- **Snapshot:** `0x4012`, `0x400F`. Refuse a node that isn't `connected`, and a band switched off in `0x4009`.
- **Undo:** the same shape with the snapshot's `link_priority`. It works while the client is off Wi-Fi, because it goes to the Deco.
- A partial `{mac, link_priority, ...}` is **not** an app shape. Do not substitute it.

Grade: **app-derived**. No upstream has sent it.

### 11. Mesh Technology: `0x4013` `client_mesh` (reversible)

```json
{"operation": "set", "params": {"client_list": [{"mac": "<as read>", "name": "<b64 as read>", "client_type": "<as read>", "owner_id": "<as read>", "space_id": "<as read>", "enable_priority": <as read>, "remain_time": <as read>, "client_mesh": false, "user_set_name_type": false}]}}
```

- Partial: these nine keys. It is the only one of these writes that adds `owner_id` (`""` on the test M4).
- Shown when the entry has a `client_mesh` value. On the test M4 only **online** clients have it, so the read-back needs the client to stay online. If it goes offline, report "couldn't verify", not failure.
- **Effect** (app text): off stops seamless roaming between Decos for that device. A short reconnect is possible, but no source says so.
- **Snapshot:** `0x4012`. **Undo:** the same shape with the old boolean.

Grade: **app-derived**.

### 12. Global isolation: `0x4302` / `0x4303` (reversible)

**On the test M4 (2026-12-22, jobs 116-119):** `{enable:true}` with an empty list changed nothing for anyone; then the section 9 partial with `true` cut one phone off the LAN (internet stayed) in about 7 s, `false` gave it back, and `{enable:false}` turned the switch off. **What the panel sends:** the switch on only when every `0x4012` entry reads `enable_isolation: false` (on with a filled list was never tried); off always; a device's flag only while `0x4302` reads on (job 104: ignored while off). The gate checks both from its own fresh read. Switch-off and flag removal have no automatic undo. The panel has no switch-off-then-flag path, so it never turns the switch on by itself from a client page.

Read on the test M4: `{"enable": false}`. Write:

```json
{"operation": "set", "params": {"enable": true}}
```

- One key, bool both ways. deco-local wrote the current value back on the X60. No upstream changed it.
- **Relation to section 9:** `0x4303` is the master switch, and the per-client flags are the list. The app says that turning it on isolates **every device previously added to the list**. So before enabling, read `0x4012` and show which clients have `enable_isolation: true` (none in the fixture). If the panel host is one, refuse.
- To isolate the first client, write the client flag first and the switch second. That is safer than the app's order (switch first): the affected list is known before anything takes effect. A panel feature that does both is one gate job with one undo.
- Turning it off leaves the per-client flags in place, as the app's text implies.
- No source says Wi-Fi restarts. The app shows no such warning and re-reads `0x4012` afterwards.
- **Snapshot:** `0x4302`, `0x4012`. **Undo:** write the old boolean.
- It is not the guest network's isolation (`0x4008` `guest.host_isolation`).
- **App order (3.10.795):** More -> Device Isolation shows the device list only while the switch is on, so the switch goes first, then each device as the partial of section 9. Client detail with the switch off does the same: `0x4303 {enable: true}`, then the flag.
- **On the test M4:** job 102 wrote `{enable: false}` back (done). Turning it on has never been sent. The flag-first advice above did not work: see section 9 (job 104).

Grade: **upstream-verified (X60)** for the shape, write-back only.

### 13. Remove offline clients: `0x4090` CLIENT_LIST_REMOVE (not undoable)

```json
{"operation": "remove", "params": {"client_list": [{"mac": "<as read from 0x4012>"}]}}
```

- **It is a write.** The app has one sender, a set call that takes a list of clients. An empty body has never been tried, and nothing says it is safe: it must never be probed as a read.
- Objects with `mac` only, unlike unblock (`0x4019`), which takes bare strings.
- **Clear All** is the same opcode with **every offline MAC in one request**. There is no "all" flag and no per-client loop. The app builds the list from offline clients only and skips any that came online. Build it from a **fresh** `0x4012` read, never from the browser's list.
- **Online clients:** the app never sends one. What the Deco does with one is **unknown**. Refuse on the server.
- **What is lost:** app text says deleting "will not affect your network settings"; roquerodrigo (BE65) says a client that reconnects is listed again. Beyond that:

| Data | Where it lives | After a remove |
|---|---|---|
| Custom name, type, isolation, priority, Specified Connection | the `0x4012` entry | presumably lost (inferred); after a reconnect the client gets defaults |
| Address reservation | `0x40C0` | separate table, probably kept. **Unverified** |
| Block entry | `0x4018` | separate table, probably kept. **Unverified** |
| Family Member link | `0x4029` | unknown (no profiles on the test M4) |

- **Blocked clients also sit in `0x4012` as offline.** Leave blocked and reserved clients out of Clear All until a live test shows those tables survive. This is stricter than the app.
- **Snapshot:** `0x4012`, `0x4018`, `0x40C0`, `0x4029`. **Verify:** the MACs are gone from `0x4012` and the other three reads are unchanged.
- **Undo: none.** Nothing can re-add an entry. After the client reconnects, its name and type can be written again from the snapshot. The UI must say so, and the gate must not promise a restore.

Grade: **app-derived**. The same body and operation work on a BE65 through the web route.

### 14. Network Optimization scan: `0x424F`

- The app sends it with **no body** (a GET call) when the user taps **Scan**. The reply is `{need_optimize: bool, optimize_item: {channel: bool}, scan_time: int, optimize_time: int}`, times in seconds.
- **It starts work on the Deco.** With version 2 of the component, the app waits `scan_time` seconds and then reads `0x4295` until `status` is `idle`. msageha's catalogue also notes that this route's `read` can start processing.
- **Does it disturb Wi-Fi?** No source measured it. The app warns "The network may be unstable during optimization" for the **Optimize** step (`0x4250`), and gives **no warning for the scan**. A channel scan usually takes radios off-channel briefly, so short latency spikes are plausible (inferred). It does not change the channel; `0x4250` does.
- **In the read-only sweep: leave `0x424F` out.** It is an action, and no outage is expected, but it doesn't fit a sweep of passive reads. Send **`0x4295` `NETWORK_OPTIMIZATION_INFO_GET`** (no body) instead: it returns the last result (`need_optimize`, `optimize_item {channel, topology}`, `scan_time`, `optimize_time`, `status`). If it answers `12`, the M4 may still have version 1, which has `0x424F` only.
- Run `0x424F` later as its own live step, announced first, never on a timer or on page load.
- Risk tier: probably harmless, unproven. No undo needed. Snapshot `0x4009` before and after to show that channels didn't move.
- **`0x4250` is disruptive** and also takes no body: an empty "read" of it would change the channels. Never probe it.

Grade: **app-derived**.

## Differences between sources and models

1. **Envelope.** deco-local uses `{operation, params}`. Atlantis, pydeco, PedroGrilo-TMP and ukbodypilot use `{config_version, params}`. PedroGrilo's client/reservation edits use the web luci API (`admin/client?form=...`, `api.ts:504-570`), not TMP, so its `operation` strings (`write`, `modify`) are luci ones. The M4 has accepted the deco-local envelope. Use it.
2. **Rename body.** M5 (Atlantis): `user_set_name_type` plus echoed fields, verified with a real change. X60 (deco-local): `{mac, name}`, write-back only. X55 web: `user_set_name_type` is needed, otherwise the write is silently ignored. Use the M5 shape on the M4. The M4 entry has all four echoed keys (`client_type`, `enable_priority`, `remain_time`, `space_id`).
3. **Client-entry fields.** The M4 lacks `time_period` and `has_set_client_type` (M5) and the custom-type fields (X60). That makes the M4 an older client handler. Device-type and priority bodies built from newer models are the main untested gaps.
   *Settled 2026-12-22 for the type:* the app uses the plain `client_type` form on Decos without Fing (section 2).
4. **Reservation remove.** List of MACs (deco-local, PedroGrilo) vs `{mac}` (pydeco, inferred). The list form applies.
5. **Throwaway reservation MAC:** on the wire, use `02-00-00-00-00-01` (uppercase with dashes), the format every upstream sends. The UI can accept colons and convert them.

## Caveats

- **Blocking an online client disconnects it** and keeps it off. That is the purpose, but no source measured it. Refuse the panel host, the requesting device and the Deco nodes' own MACs.
- **Blocking a MAC that isn't a client** (for example `02-00-00-00-00-01`): **unknown**. No source tried it, and the app only blocks from its client list. Not the first throwaway.
- **Rename is sticky:** after a rename `user_set_name_type` is true and can't be read or reset, so the Deco presumably stops auto-naming that client from its hostname even after a "restore". This is inferred from the flag's name.
- **Reservations apply on lease renewal.** The client keeps its current IP until it renews or reconnects (deco-local README `:200`).
- **Reservation IP constraints:** same subnet as `LAN_IP_GET` (`192.168.68.0/24`). deco-local says "within the DHCP pool". Outside the pool: **unknown**. The UI should require the pool range (`DHCP_GET`) and reject the LAN IP, used reserved IPs and the network/broadcast addresses.
- **Reservation error codes (PedroGrilo `api.ts:79-94`):** X55 answers a duplicate IP with `-2401`. Other models name `IP_CONFLICT`, `IP_CONFLICT_WITH_LAN_IP`, `IP_CONFLICT_WITH_RSVR_IP`. Duplicate MAC on add: unknown. `reservation_list_max_count` is 64 and the blocked list's `max_count` is 128. Check both before sending.
- **Custom MAC reservations** are an app feature ("Custom": type MAC and IP, TP-Link FAQ 1795), so a MAC that isn't a client should be accepted. Not yet confirmed on any model by a local tool.
- **Priority:** `-3501 bandwidth unset` until QoS bandwidth is set (see 3).
- **Lockout:** none measured on the M4 so far (port never closed after LED/IPv6 writes, `docs/capabilities.md:21-23`). Keep the gate's standard probe rules.
- **Unsolicited `0x4015`** client pushes follow these changes. Match replies by opcode and txid.

## Safe test plan (throwaway targets first, one approval per new shape)

Preconditions: Deco app closed, the gate snapshots each write's `snapshotReads`, `allowUnverified` only in `scripts/live/`, one login per run.

0. **Read-only shape check:** one login, read `0x4012`, `0x4018`, `0x40C0`, `0x423D`, `0x4213`, `0x4211`. Log only the MAC *shape* (separator, case). Pick a free in-pool IP, not leased and not reserved (for example `192.168.68.240`, if free).
1. **Reservation round trip on a fake MAC (lowest risk, no real device affected):** add `{"mac":"02-00-00-00-00-01","ip":"<free>"}` → read `0x40C0` → modify `ip` to another free address → read → remove `["02-00-00-00-00-01"]` → read, list equals the snapshot. Restore: the remove *is* the restore. If an add succeeds but the remove fails, delete it in the app (Advanced → Address Reservation).
2. **Rename an offline client** (chosen by hand, long offline): rename to a test name → read → rename back to the snapshot name → read. Restore: the same shape with the old name.
3. **Block an offline client** (chosen by hand, not the phone or the panel host): block → read `0x4018` → unblock `[mac]` → read, equals the snapshot. Restore: unblock, or the app's Block List.
4. Only then, each attended: rename/reservation on a real online client, block an online client (expect a disconnect), and optionally a device-type change (inferred, separate approval). Priority waits for QoS.
   **Steps 1-3 are done** (`docs/capabilities.md`). For sections 2 and 9-14, in order of risk, one approval per new shape:
   a. **Device type** on an offline test client: change → read → restore.
   b. **Global isolation write-back** `{enable: false}`.
   c. **Device Isolation, in the app's order**, on an unimportant online client, one approval per step, each its own job (`live:clients-verify`): `global-on` (refused unless no client is flagged) → `isolation --target <i>` (switch on; then read flag, `name`, priority and check the device still has internet) → `isolation-restore` (switch on) → `global-off` (refused while a client is flagged; `--leave-flagged` turns the switch off anyway, which isolates nobody). Worst outcome: the listed device can't reach other devices until the switch or its flag is off again. If the flag does not apply, writes stop with the switch still on: turn it off in the Deco app, or clear the stop and run `global-off`.
   d. **Mesh Technology** on an online, unimportant client: off → read → on.
   e. (merged into c.)
   f. **Specified Connection** on an online, unimportant client, attended: pin it to the node and band it **already uses** → read → back to auto. Worst outcome: that client can't join Wi-Fi until the pin is removed.
   g. **Remove one offline client** that is no longer needed, with no reservation or block entry. Not reversible. Clear All only after that, with its own approval.
   h. **`0x424F` scan**, announced first, `0x4009` compared before and after.
   **Block on an online phone** (for the attended first run of scheduled block/unblock): `block --target <i>` takes an online client only if it is a phone; it loses Wi-Fi until `unblock`, which works however the client then reads.
   The flag was not applied while the switch was off on the test M4 (job 104), hence the order in c. The switch and the list are two settings with separate rows in the app, and nobody is isolated between the steps. The panel keeps refusing both until they are verified.
5. Confirm each end state in the Deco app, record the evidence in `docs/capabilities.md` and promote the grades.

## Sources

Upstream commits (shallow clones in `research/upstream/`, git-ignored):

- averagenative/deco-local (MIT) `90e153a23889f7ae746d3365f1d98e4342523fb2`, X60 fw 1.7.1. `docs/WRITES.md:5-19` (envelope), `:23-31` (reservations), `:82` (set_client), `:103-105` (block/unblock, `edit`), `:111-112, 122` (priority, bandwidth); `deco_api.py:362-371` (write), `:494-510` (reservations), `:640-647` (set_client), `:679-700` (priority, block, unblock); `deco_features.py:70-80`; `docs/PROTOCOL.md:64, 79, 83-86`; `docs/FEATURES.md:31, 93, 195`; `README.md:200-201`; `deco_rest.py:201-209`; `deco_desktop/screens/clients.py:21`.
- t0mer/Atlantis (Apache-2.0) `470b0165113a17c93abaa04d29f8815143609728`, M5 fw 1.9.1. `internal/deco/tmpclient/client_name.go:15-22, 42-84, 91-121`; `testdata/m5/client_rename_probe.json`, `client_list_get.json`, `blocked_list_get.json`; `internal/deco/decode.go:46-70`; `internal/deco/fixture/sanitize.go:256-275`; `internal/deco/tmp/session.go:195-203`; `cmd/atlantis/clientprobe.go:22-132`.
- mthsg/pydeco-tmp (MIT) `1e187b68befbc0dfc8f30b19fa5e229cc91388f9`. `src/pydeco/opcodes.py:44-48, 58, 184-189` (capture-confirmed reservation add/modify), `:247-249` (remove inferred).
- PedroGrilo/tplink-deco-dashboard (MIT) `fe36e2b693e08f6f9579f122cda127725a6ab555`, X55 (web luci API for these forms). `server/deco/api.ts:76` (normMac), `:79-94` (reservation errors), `:504-570`.
- ukbodypilot/deco-local (MIT) `81692b56e90a1be9f8b79084c5aed739f60d7fd2`. `deco_local/tmp.py:123-125`: reservations "upstream-confirmed, not re-tested".
- msageha/tplink-deco-be85-api (**GPL-3.0, facts only**, nothing copied) `b07a588c7d492874236fa598ff4c0afd7a57cb1c`. `src/deco/catalog.py:252-267, 322, 483`: route names and ops per opcode.
- TP-Link FAQ 1795 (custom MAC reservations in the app): https://www.tp-link.com/support/faq/1795/
- Project: fixtures `0x4012`, `0x4018`, `0x40c0`, `0x423d`, `0x4213`, `0x4211`, `0x4219`, `0x4029` in `src/server/deco/fixtures/`; `docs/capabilities.md:21-23, 39-48`; `src/server/deco/registry.ts:185-203`; `scripts/fixtures/redact.ts:18, 36-38`.
- roquerodrigo/tplink-deco-api (MIT) `6f6f3565596101a3651a2769e42d0a392aca1601`, BE65 fw 1.3.3, **web route**. `docs/endpoints/clients.md:73-89` (type change, silent ignore), `:91-99` (remove); `docs/endpoints/wireless.md:168-182` (acs_optimize).
- Added 2026-12-22 from the upstreams above: deco-local `docs/WRITES.md:54`, `deco_api.py:546-548` (global isolation), `docs/FEATURES.md:32` (`0x4090` marked as a write); pydeco `opcodes.py:111` (`0x4302` read); msageha `src/deco/catalog.py:34, 263-266, 506-507` (facts only).
- Behaviour observed in the Deco app 3.10.795.

## Confidence

| Write | Grade | Why |
|---|---|---|
| `0x4013` rename (Atlantis shape + `user_set_name_type`) | **upstream-verified** (M5) | real change read back and restored on M5; the M4 entry has the same echo keys |
| `0x4013` device type (rename shape, new `client_type`) | **app-derived** | the app's form without Fing; a real change on a BE65 via the web route; same keys as the m4-verified rename |
| `0x4013` isolation (partial list form) | **m4-verified** | jobs 117-118, switch on; ignored while the switch is off (job 104) |
| `0x4013` Specified Connection (full app entry) | **m4-verified** for Auto/Auto and a pin of both the current Deco and band (jobs 108-110); other pins **app-derived** | the panel refuses the others |
| `0x4013` Mesh Technology (nine keys) | **m4-verified** (jobs 105-107) | on and off, read back |
| `0x4303` `{enable}` | **upstream-verified** (X60) | write-back only |
| `0x4090` `{client_list:[{mac}]}` | **app-derived** | same body works on a BE65 via the web route |
| `0x424F` (no body) | **app-derived** | an action, not a passive read |
| `0x4013` priority (client entry with `time_period`) | **inferred** | accepted shape on X60 but always `-3501`; `time_period` absent on M4; QoS prerequisite unmet |
| `0x4017` block `{client_list:[{mac,name,client_type}]}` | **upstream-verified** (X60, offline client) | |
| `0x4019` unblock `{client_list:[mac]}` | **upstream-verified** (X60) | |
| `0x40C1` add `{reservation_list:[{mac,ip}]}` | **upstream-verified** + **capture-confirmed** | X60 live; pydeco capture |
| `0x40C2` modify `{original_mac,original_ip,mac,ip}` | **upstream-verified** + **capture-confirmed** | X60 live; pydeco capture |
| `0x40C3` remove `{reservation_list:[mac]}` | **upstream-verified** (X60) | pydeco's `{mac}` is inferred and contradicted |
| on the M4 | rename, block, unblock and reservation add/modify/remove are `m4-verified`; see `docs/capabilities.md` | nothing in sections 2 or 9-14 has been sent |
