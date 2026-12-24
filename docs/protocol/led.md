# LED and night mode (AUTO_LED_GET / AUTO_LED_SET)

The canary write. Scope: Deco M4R v2, firmware `1.8.2 Build 20251027 Rel. 36869`.
Research date: 2026-12-08. No router or cloud was contacted for this document. Sources are upstream code
read at the commits listed under **Sources**. The app was **not** checked.

## Opcodes

| Hex | Name (`src/server/deco/opcodes.json`) | Kind | TMP route | Denylist / guarded | Grade on the test M4 |
|---|---|---|---|---|---|
| `0x401A` (16410) | `TMP_APPV2_OP_AUTO_LED_GET` | read | `device/led/read` (capabilities sweep) | neither | `m4-read` |
| `0x401B` (16411) | `TMP_APPV2_OP_AUTO_LED_SET` | write | (not recorded) | neither: not in `denylist.ts`, not in the guarded list in `docs/safety.md` | `m4-verified` (LED canary, 2026-12-08; see `docs/capabilities.md`). Upstream: X60, X55 |

Related but out of scope: `0x42F7` `DEVICE_LED_CATEGORY_GET` is absent (status 12) on the test M4, and `ECO_MODE_SETTINGS_GET` `0x43C0` has an `led_control_duration` field. Neither is touched here.

## Read shape on the test M4

`src/server/deco/fixtures/0x401a_AUTO_LED_GET.json` (the `result` of `0x401A`, empty read body):

```json
{"enable": true, "enable_night_mode": false, "time_end": 420, "time_begin": 1320}
```

| Field | Type on M4 | Meaning |
|---|---|---|
| `enable` | boolean | LEDs on (`true`) or off (`false`) on every Deco |
| `enable_night_mode` | boolean | LEDs off during the night window |
| `time_begin` | **int** | night window start, minutes after midnight in router time (1320 = 22:00) |
| `time_end` | **int** | night window end (420 = 07:00) |

**Missing on the M4 compared with newer firmware:** `led_individual_control` (boolean) and `schedule` (array). The X60 reports both (deco-local `docs/FEATURES.md:191`, demo data `deco_demo.py:91-92`), and pydeco-tmp lists them for its capture (`opcodes.py:49-50`). PedroGrilo calls the shape with those keys "led v4" (per-Deco control) and the shape without them the older, network-wide switch (`server/deco/wifi.ts:68-69`). **The test M4 is the older shape.**

## Write body

### Envelope

The transport sends the body object as given (`src/server/deco/transport.ts:344-346`). Upstreams use two envelopes, and both have been accepted live:

| Source | Model | Wire body | Evidence |
|---|---|---|---|
| averagenative/deco-local | X60 fw 1.7.1 | `{"params": {...}, "operation": "set"}` (no `config_version`) | `deco_api.py:362-371` builds it, `:297-311` sends it unchanged; `docs/WRITES.md:5-17`: a bare params object gives `{"error_code":1,"msg":"invalid args"}`, and `{"params":{...}}` alone also works |
| ukbodypilot/deco-local | X55 fw 1.11.1 | `{"config_version": <ms>, "params": {...}}` (no `operation`) | `deco_local/tmp.py:323-330`, `led_set` verified at `:117` |
| mthsg/pydeco-tmp (app capture) | not stated | `{"config_version": <ms>, "params": {...}}` | `src/pydeco/transport.py:168-183` |
| t0mer/Atlantis | M5 fw 1.9.1 | `{"config_version": <ms>, "params": {...}}` | `internal/deco/tmp/session.go:197-203` (Atlantis has no LED code) |
| PedroGrilo | X55 fw 1.7.5 | `{"config_version": <ms>, "params": {...}}` | `server/deco/tmp.ts:330-334` |

**For the M4:** use the deco-local envelope `{"operation": "set", "params": {...}}`, without `config_version`. This is the body from deco-local `set_auto_led`. The operation string is **`"set"`** (`deco_api.py:713`). deco-local reports that the opcode alone selects the action, so the string is not what decides success. If the M4 rejects this envelope, the `config_version` form is the documented alternative. It is a different body shape and needs its own test.

### Params: full read-modify-write (deco-local, upstream-verified)

`set_auto_led` (`deco_api.py:705-713`, MIT) reads `AUTO_LED_GET`, merges the change into the **whole** object, converts `time_begin` and `time_end` to `int` (the X60 GET returns them as strings), and sends the result. On the test M4 the GET already returns ints, so the conversion changes nothing. Keep it anyway as a guard: send ints, never strings.

Skeleton for the M4:

```json
{
  "operation": "set",
  "params": {
    "enable": <bool>,
    "enable_night_mode": <bool>,
    "time_begin": <int 0..1439>,
    "time_end": <int 0..1439>
  }
}
```

Echo every key exactly as read (passthrough). Do not add `led_individual_control` or `schedule`. The M4 never reported them, and sending a key the handler doesn't know is an untested shape.

### Canary: "set opposite of `enable`" (the M4 fixture values)

Read first and build the body from that read, not from the fixture. With the fixture values:

```json
{"operation": "set", "params": {"enable": false, "enable_night_mode": false, "time_begin": 1320, "time_end": 420}}
```

Expected read-back: `{"enable": false, "enable_night_mode": false, "time_begin": 1320, "time_end": 420}`. Visible effect: the LEDs go dark on both units.

### Restore

The same shape, with the snapshot values exactly as read before the write:

```json
{"operation": "set", "params": {"enable": true, "enable_night_mode": false, "time_begin": 1320, "time_end": 420}}
```

Expected read-back: identical to the pre-write snapshot (deep-equal on all four keys).

### Alternative canary (closest to upstream evidence)

Both live verifications flipped **`enable_night_mode`**, not `enable`: deco-local "night mode flipped and restored" (`docs/WRITES.md:107`), ukbodypilot "toggled enable_night_mode true/false, read-back confirmed" (`tmp.py:117`, README `:118-122`). The same full-echo body, flipping that field instead:

```json
{"operation": "set", "params": {"enable": true, "enable_night_mode": true, "time_begin": 1320, "time_end": 420}}
```

Restore with the `enable_night_mode: false` body above. The effect is visible only between 22:00 and 07:00 router time. Otherwise only the read-back shows it.

Which to choose: both are cosmetic and reversible. The `enable_night_mode` flip repeats the exact mutation upstream round-tripped, twice. The `enable` flip is easier to check by eye, and the app sends this field (pydeco capture; PedroGrilo). Either one is the same body shape, so one test covers the shape.

## Differences between sources and models

1. **GET field set.** X60 (and the pydeco capture) have `led_individual_control` and `schedule`; the M4 does not. deco-local's full echo therefore sent those keys on the X60. On the M4 the full echo has only four keys. No upstream has round-tripped this four-key shape. That is the main gap between `upstream-verified` and `m4-verified`.
2. **Time types.** X60 GET: strings, SET needs ints (`WRITES.md:107`). M4 GET: already ints. Send ints.
3. **Full vs partial.** deco-local (X60) and ukbodypilot (X55) send the full merged object, live-verified. The app sends partials:
   - pydeco's capture shows `led_set` params `{enable: bool, led_individual_control: bool}` (`opcodes.py:203-205`, "CONFIRMED from capture"), a led v4 device.
   - PedroGrilo's `ledParams` (`server/deco/wifi.ts:369-398`, MIT) says that on older (non-v4) firmware the app "never mixes `enable` with the night-mode fields in one request". It sends `{enable}` alone first, then `{enable_night_mode, time_begin, time_end}` as a second request. Off is `[{enable: false}]`. Switching night mode off sends the window back as read. PedroGrilo doesn't cite a capture or test for this. Treat it as **inferred** (probably from the app).
   - Applies to the M4: the full echo, because that is the live-verified upstream shape. **Trap to watch:** if PedroGrilo is right that the older handler expects `enable` and the night fields in separate requests, a mixed body could be refused or could apply only part of it. The read-back check catches that. The fallback is the app's partial `{"operation":"set","params":{"enable":false}}`, which is a new shape and needs its own test.
4. **`enable: true` alone leaves the stored night mode unchanged** (PedroGrilo `wifi.ts:374-375`). It doesn't matter for the full echo, but it matters if partials are ever used.

## Caveats

- **Night-mode times.** With `enable_night_mode: true`, always send both `time_begin` and `time_end` as ints. PedroGrilo only omits them when the value read is not a number (`wifi.ts:393-394`). The full echo always includes them. Don't send `time_begin == time_end`. No source tests it.
- **Side effects:** none upstream reported beyond the LEDs. No radio restart, no client disconnects.
- **Post-write lockout (X55, ukbodypilot, measured with `led_set`):** the write ACKs and reads back fine within about 3 s on the **same session**. Then TCP 20001 refuses connections from about 5-14 s to about 64-95 s after the write. Probing every 0.5 s kept it shut longer, so probe every 5 s at most. Constants: probe 5 s, expected 90 s, "never closed" cutoff 25 s, hard cap 150 s (`deco_local/busy.py:1-6, 27-30`; README `:158-164`). After a node reboot the port was once down for 45+ min. The M4's values are not measured yet (`docs/capabilities.md`, "Post-write lockout"). The canary measures them.
- **Consequence for the restore:** do the read-back on the **same session** right after the ACK, and send the restore in that session too, before the port closes. Otherwise the restore has to wait out the full lockout (about 90 s) before a new login. If the session drops, wait for the port to reopen, probing every 5 s or slower, then log in **once**. Never retry a failed login.
- **Error codes:** `error_code 1` "invalid args" means the envelope is missing (`WRITES.md:14`). No LED-specific error codes are documented upstream. Treat any non-zero `error_code` as a failed write, read back, and stop.
- **Account role:** `docs/capabilities.md` notes the app once showed "manager account" on QoS. A permission-style error on this write points there first.
- **Ordering:** none for a single request. If partials are ever used, send `enable` first, then the night-mode fields (PedroGrilo).

## Safe test plan (canary, `scripts/live/canary-led.ts`)

Throwaway target: the LED state itself (cosmetic). Preconditions: the Deco app is closed, this body shape has been approved, and writes go through the write gate with `allowUnverified: true` (live scripts only).

1. TDP, one login, ALLOC, firmware check.
2. `0x401A` read → snapshot to SQLite. Abort unless the result has exactly the four keys with types bool/bool/int/int. If `led_individual_control` or `schedule` appear, stop: the shape differs from this doc.
3. Build the body: the snapshot with one field flipped (`enable`, or `enable_night_mode` for the alternative), times as ints, `operation: "set"`.
4. Send `0x401B`. Record the time of the ACK. Expect `error_code 0`.
5. Read `0x401A` again on the same session at once. Verify it deep-equals the sent params.
6. Send the restore body (snapshot values) on the same session, then read back again and check it deep-equals the snapshot. If the session already closed, go to step 7 first.
7. Release the session. Probe TCP 20001 every 5 s or slower (TCP connect only, no login) and record when it closes and reopens. Stop at a 150 s hard cap.
8. Once it reopens: one login, read `0x401A`, confirm it equals the snapshot. Check that the Deco app still shows the LED setting as before.
9. Record the timings and results in `docs/capabilities.md`, set the M4 lockout values in `limits.ts`, and promote `AUTO_LED_SET` to `m4-verified`.

If the restore fails or the read-back differs: the gate restores the snapshot (LED is non-disruptive). If the port stays shut past the hard cap, use the Deco app (More → LED) to set the original values by hand.

## Sources

Upstream commits (shallow clones in `research/upstream/`, git-ignored):

- averagenative/deco-local (MIT) `90e153a23889f7ae746d3365f1d98e4342523fb2`. https://github.com/averagenative/deco-local
  - `deco_api.py:705-713` `set_auto_led`: read-merge, int times, operation `"set"`. **Body source.**
  - `deco_api.py:362-371` `write()` envelope; `:297-311` body sent as-is (no `config_version`).
  - `docs/WRITES.md:5-17` envelope rule and `invalid args`; `:107` LED row ("night mode flipped and restored").
  - `docs/FEATURES.md:191` X60 GET keys; `deco_demo.py:91-92` sample values (1320/420, `led_individual_control`, `schedule`).
  - `deco-opcodes.json:27-28` opcode numbers.
- ukbodypilot/deco-local (MIT) `81692b56e90a1be9f8b79084c5aed739f60d7fd2`. https://github.com/ukbodypilot/deco-local
  - `deco_local/tmp.py:117` `led_set` verified (X55 fw 1.11.1); `:323-330` envelope.
  - `deco_local/busy.py:1-6, 27-30` lockout measured with `led_set`; `README.md:118-122, 150, 158-164`.
- mthsg/pydeco-tmp (MIT) `1e187b68befbc0dfc8f30b19fa5e229cc91388f9`. https://github.com/mthsg/pydeco-tmp
  - `src/pydeco/opcodes.py:49-50` GET keys; `:203-205` `led_set` capture-confirmed params `{enable, led_individual_control}`; `src/pydeco/transport.py:168-183` envelope.
- PedroGrilo/tplink-deco-dashboard (MIT) `fe36e2b693e08f6f9579f122cda127725a6ab555`. https://github.com/PedroGrilo/tplink-deco-dashboard
  - `server/deco/wifi.ts:68-78` v4 detection and mapping; `:369-398` `ledParams` (app's partial order, inferred); `server/deco/api.ts:873-877` read then send; `server/deco/tmp.ts:330-334` envelope.
- t0mer/Atlantis (Apache-2.0) `470b0165113a17c93abaa04d29f8815143609728`. https://github.com/t0mer/Atlantis
  - No LED support and no LED data in `internal/deco/tmpclient/testdata/m5`. Envelope only: `internal/deco/tmp/session.go:197-203`.
- Project: `src/server/deco/fixtures/0x401a_AUTO_LED_GET.json`, `docs/capabilities.md:20, 45, 70`, `src/server/deco/registry.ts:78, 137`, `src/server/deco/transport.ts:344-346`.
- Not consulted: the Deco app, msageha/tplink-deco-be85-api (GPL, not needed for this feature).

Per field:

| Field | Source |
|---|---|
| `operation: "set"` | deco-local `deco_api.py:713` |
| envelope `{operation, params}` | deco-local `deco_api.py:362-371`, `WRITES.md:5-17` |
| full echo of GET | deco-local `deco_api.py:708-709`; ukbodypilot README `:121` (`dict(led, ...)`) |
| `time_begin`/`time_end` as int | deco-local `deco_api.py:710-712`, `WRITES.md:107`; M4 fixture |
| `enable` (bool) | M4 fixture; pydeco capture `opcodes.py:204`; PedroGrilo `wifi.ts:384, 386` |
| `enable_night_mode` (bool) | M4 fixture; deco-local and ukbodypilot live flips |
| omit `led_individual_control`/`schedule` | absent from M4 GET; PedroGrilo `wifi.ts:69` (older firmware) |

## Confidence

| Write | Grade | Why |
|---|---|---|
| `0x401B` full echo, flip `enable_night_mode`, `{operation:"set"}` | **upstream-verified** | live round-trip on X60 (deco-local) and X55 (ukbodypilot, `config_version` envelope). On the M4 the echo has 4 keys, not the X60's 6 |
| `0x401B` full echo, flip `enable` | **upstream-verified** (shape), field `capture-confirmed` | same body shape as above; `enable` is in the app capture (pydeco) but no upstream flipped it in a live round-trip |
| `0x401B` partial `{enable}` (app-style, older firmware) | **inferred** | PedroGrilo `ledParams`, no cited capture; fallback only |
| any of the above on the M4 | `m4-verified` for the `enable_night_mode` flip (LED canary, 2026-12-08, `docs/capabilities.md`); other fields not yet | |
