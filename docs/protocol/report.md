# Monthly Report

Scope: Deco M4R v2, firmware `1.8.2 Build 20251027 Rel. 36869`. Researched 2026-12-22, nothing sent.

Protocol facts below come from app behaviour (observed in the app 3.10.795), unless another source is named. Bodies use the envelope our M4 accepts, `{"operation":"set","params":{...}}`. The app itself sends `{config_version, params}` with no `operation`, so for the opcodes below the `operation` value is our convention unless an upstream is named.

| Hex | Name | Kind | Denylist / guarded | Confidence |
|---|---|---|---|---|
| `0x40E0` | MONTHLY_REPORT_GET | read | neither | m4-read (on demand) |
| `0x4222` | MONTHLY_REPORT_MGR_GET | read | neither | m4-read, `{"enable": true}` |
| `0x4223` | MONTHLY_REPORT_MGR_SET | write | neither | upstream-verified (X60, write-back only) |
| `0x4221` | MONTHLY_REPORT_REMOVE | write | neither | app-derived, **irreversible** |

## Read

An array, one entry per month:

```json
[{"year": 2026, "month": 12,
  "calculate_daily_flow": {"flow_count_list": [0], "total_flow": 0,
                           "client_flow_list": [{"mac": "…", "name": "<base64>", "flow": 0}]},
  "calculat_daily_clients": {"client_count_list": [0],
                             "new_client_list": [{"date": "…", "name": "<base64>", "mac": "…"}]},
  "network_optimization": {"scan_count": 0, "optimize_count": 0},
  "parental_control": {"has_app_filter": false, "owners": []},
  "security": {"security_issue_list": []}}]
```

The key `calculat_daily_clients` is misspelt by the Deco. Keep it.

- **Flow unit: KB, 1024-based.** `flow`, `total_flow` and each `flow_count_list` item are 64-bit ints. The app passes them unconverted to a formatter that prints values below 1000 as "KB", then divides by 1024 for MB, 1048576 for GB and so on. This is the app's reading, not yet checked against a known download on our M4. Our fixture's numbers are redacted samples, so they prove nothing about scale.
- `flow_count_list` and `client_count_list` have one value per day. That index 0 is day 1 of the month is inferred.
- **Retention: unknown.** Our M4 returned two months. No source states a limit. Don't promise "two months" in the UI; show what comes back.
- Holds client names and MACs: read on demand, never log, never keep in fixtures unredacted.
- Despite the route name `cloud/message/report`, the app reads it over local TMP. No evidence of cloud contact by this read. Whether the Deco also uploads the report is unknown.

## Writes

**On/off `0x4223`** (upstream-verified on X60)

```json
{"operation": "set", "params": {"enable": false}}
```

- `enable` is a bool. App text: "When enabled, network activity will be recorded and presented in a report each month."
- Undo: the snapshot value. Traffic while it is off is not recorded. **Whether turning it off also deletes past months is unknown**, so warn before sending.
- Risk: reversible; cuts nothing. `snapshotReads`: `0x4222`, `0x40E0`. M4 fit: good.

**Clear `0x4221`** (app-derived)

- No body in the app; it asks "Clear all monthly report data?" first. Irreversible on the Deco. A `0x40E0` snapshot keeps a copy, but cannot be written back.
- Verify: `0x40E0` returns an empty array or zeroed months (which one is unknown). Cuts nothing.
- Whether the M4 accepts an empty body is unverified.

## Safe test plan

1. Save `0x40E0`. Write back `enable: true`, read back.
2. Only if possible loss of history is acceptable: off, read `0x40E0` again, then on.
3. Clear only when the data is meant to be gone. To check the unit, download a file of known size on one client and compare its `flow` before and after.

## Sources

- averagenative/deco-local (MIT) `docs/WRITES.md`, `deco_api.py`.
- Fixture `0x4222_*`; `docs/capabilities.md`.
