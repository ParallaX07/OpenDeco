# Security: Antivirus toggles and history

Scope: Deco M4R v2, firmware `1.8.2 Build 20251027 Rel. 36869`. Researched 2026-12-22, nothing sent.

Protocol facts below come from app behaviour (observed in the app 3.10.795), unless another source is named. Bodies use the envelope our M4 accepts, `{"operation":"set","params":{...}}`. The app itself sends `{config_version, params}` with no `operation`, so for the opcodes below the `operation` value is our convention unless an upstream is named.

## Opcodes

| Hex | Name | Kind | Denylist / guarded | Confidence |
|---|---|---|---|---|
| `0x403B` | SECURITY_INFO_GET | read | neither | m4-read |
| `0x403C` | SECURITY_INFO_SET | write | neither | app-derived |
| `0x403D` | SECURITY_HISTORY_GET | read | neither | m4-read (empty list) |
| `0x403E` | SECURITY_HISTORY_CLEAR | write | neither | app-derived |
| `0x403F` | SECURITY_HISTORY_REMOVE | write | neither | app-derived |
| `0x4201` / `0x4202` | SECURITY_CATEGORY_LIST_GET / RULE_LIST_GET | read | neither | m4-read with `{version:0}` |
| `0x423A` / `0x423B` / `0x423C` | SECURITY_WHITELIST_GET / ADD / REMOVE | read / write / write | neither | read rejected on our M4 (error_code 1) with the app's own empty body |
| `0x4237` | SECURITY_DATABASE_UPDATE | write | **denied** | never send |

No upstream has sent any of these writes. deco-local only lists them (`docs/FEATURES.md:121-128`). Its verified antivirus write is `0x4268`, the Avira module. That is a different feature, and its read `0x4267` is rejected here.

## Read shape (M4)

```json
{"db_update": {"checked_time": 1591155099, "is_updating": false},
 "modules_status": {"malicious_sites_blocking": "disable", "infected_device_prevention_blocking": "disable",
                    "intrusion_prevention_system": "disable"},
 "protected_days": 0}
```

- `checked_time`: epoch **seconds**. The app shows it as "Security database is up-to-date as of <date>". Ours is 3 June 2020, while the firmware was built in October 2025. So no database check has been recorded since long before this firmware. Whether 2020 is a factory default or a real check is unknown.
- `is_updating`: the app shows "Security database updating…" and polls while it is true.
- `protected_days`: days with at least one module on.

## Writes

### Modules: `0x403C` (app-derived)

```json
{"operation": "set", "params": {"modules_status": {
  "malicious_sites_blocking": "enable",
  "intrusion_prevention_system": "disable",
  "infected_device_prevention_blocking": "disable"}}}
```

- Values are the lowercase **strings** `"enable"` and `"disable"`. They match our GET.
- The app always sends **all three** keys, even for one toggle. Read-modify-write that object only; do not send `db_update` or `protected_days`.
- Reply: boolean. Read back: the three strings. Undo: the snapshot's three strings.
- Risk: reversible settings, but it changes traffic inspection for the whole network. It can block sites or devices (false positives), and may cost throughput (inferred). It does not cut the WAN by design.
- `snapshotReads`: `0x403B`.
- M4 fit: the key set and values match, and the M4's app shows Antivirus. **Whether the engine still works is unknown.** The app carries a "HomeCare service has been discontinued" message, and a separate M4R feature text that lists Parental Controls and QoS but not Antivirus. No caller was found for that text.

### History: `0x403E` clear all, `0x403F` delete one (app-derived)

`0x403E` has no body in the app. For `0x403F`:

```json
{"operation": "set", "params": {"history_list": [123]}}
```

- `history_list` is a list of **ints** (`event_id` from `0x403D`), not objects.
- Irreversible, history only. `snapshotReads`: `0x403D`. There is no undo opcode.
- Our history is empty, so neither can be verified until a module has logged something.
- For `0x403E`, whether the M4 wants `{"operation":...}` with empty params or a truly empty body is unknown.

### History names, Trusted websites

- The panel has no security screen, so 0x4201/0x4202 are not in the registry; 0x403B/0x403D stay as `live:snapshot` reads.
- `0x4201`/`0x4202` take `{version: int}` and answer `{need_up_to_date, version, category_list | rule_list: [{id, name}]}`. The M4 answered `{need_up_to_date: false}` to version 0, with no list. The names come from tables bundled in the app. Those are TP-Link assets, so **do not copy them**; show the ID if a name is needed.
- `0x423B`/`0x423C` take `{whitelist: [{website}]}`, app cap 64, only for security module v3 and up. The M4 rejects the read: **not on M4**.

## Does switching a module on contact TP-Link or Trend Micro?

**Unknown for our M4, with real signs that it would.** No source shows the Deco's traffic either way.

| Evidence | Points to |
|---|---|
| The app labels the engine "Supported by Trend Micro" | third-party engine |
| Trend Micro's help page for its home-network modules says the Web Reputation Service collects IP address, URL, file name and file path. It does not name TP-Link | URL lookups leaving the router |
| TP-Link's Deco privacy policy: with Real-Time Protection on, "We will record and analyze a device's attempted URL connections". It does not say where, or name the M4 | URL handling when on |
| `db_update` and the explicit `0x4237` update command | a database fetched from somewhere |
| `checked_time` stuck in 2020 with all modules off | no checks while off |
| The app text says sites are blocked when "listed in the database" | possibly local matching |

The app's own write is a local TMP call, so the **panel** would contact nobody. The **Deco** might, because of the panel's write, and our no-cloud rule covers that. The code cannot settle it. Only DNS or packet monitoring on the WAN side during a user-approved test could, and that test would itself be the contact.

**Recommendation:** ship a read-only card (module status, protected days, database date, history). Don't build the toggles unless the user accepts possible third-party contact in writing. `0x4237` stays denied. Clear and delete are pointless while history is empty.

## Safe test plan (only with that approval)

1. Write back the current all-`disable` state and read back.
2. Turn on `intrusion_prevention_system` alone, read back, and watch the ISP-side DNS or traffic if possible. Check `checked_time` and `is_updating`.
3. Restore the snapshot. Note that `checked_time` cannot be restored.

## Sources

- Reads: `src/server/deco/fixtures/0x403b_SECURITY_INFO_GET.json`; `docs/capabilities.md`.
- Behaviour only: https://helpcenter.trendlife.com/en-us/article/TMKA-20275/ , https://privacy.tp-link.com/app/Deco/privacy (read 2026-12-22).
