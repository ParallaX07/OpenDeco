# Opcodes that answer `error_code 1`

Scope: Deco M4R v2, firmware `1.8.2 Build 20251027 Rel. 36869`. Researched 2026-12-22, nothing sent.

Which reads the app (3.10.795) sends with a body, and which it sends empty. If the app itself sends **no** body, then a missing body is not why the M4 refuses. The likely reason is a missing module (inferred: `error_code 1` with the module's handler absent or failing).

"None" = the app sends null params. Bodies are as observed in the app 3.10.795.

| Hex | Name | App's body | On our M4 |
|---|---|---|---|
| `0x402D` | OWNER_GET | `{owner_id}` | parental controls, later work |
| `0x402F` | PARENT_CTRL_INSIGHTS_GET | `{owner_id}` | same |
| `0x4031` | PARENT_CTRL_HISTORY_GET | `{owner_id}` | same |
| `0x403A` | DEFAULT_WEBSITE_APP_GET | `{start_index, version, version_list}` | static parental list, by name only |
| `0x4040` | IOT_CLIENT_LIST_GET | none | no smart-home hub |
| `0x4049` | IOT_CLIENT_GET | `{iot_client_list: [...]}` | same |
| `0x404B` | IOT_CLIENT_LIST_GET_BY_MODULE | unknown (opcode unused in the app) | same |
| `0x40A3` | OFFLINE_DETECTION_INFO_GET | none | refused as the app sends it |
| `0x40F0` | not in the app's table (`patrol_owner_avatar/get`, probe name) | unknown | parental avatar, by name |
| `0x4201` | SECURITY_CATEGORY_LIST_GET | `{version: int}` | **explained**: answers |
| `0x4202` | SECURITY_RULE_LIST_GET | `{version: int}` | **explained**: answers |
| `0x423A` | SECURITY_WHITELIST_GET | none | needs security v3: not on M4 |
| `0x423E` | HYBRID_MESH_COMPONENT_GET | none | no cellular gateway |
| `0x4261` | AVIRA_ANTIVIRUS_GET | none | no Avira module (Trend Micro instead) |
| `0x4265` | AVIRA_SCAN_INFO_GET | `{scan_type}` | rejected with the app's body too |
| `0x4267` | AVIRA_ANTIVIRUS_SETTINGS_GET | none | no Avira module |
| `0x4270` | not in our table (`tmp_avira/getOwnerInList`) | none | no Avira module |
| `0x4276` | AVIRA_FAMILY_CARE_OWNER_TODAY_YESTERDAY_INSIGHT_GET | `{date, owner_id, service_state}` | same |
| `0x4278` | AVIRA_FAMILY_CARE_FAMILY_TIME_GET | none | same |
| `0x42B9` | USB_DEVICE_LIST_GET | none | no USB port |
| `0x42BB` | USB_SERVER_INFO_GET | none | no USB port |
| `0x42EC` | HYBRID_MESH_INFO_GET | none | no cellular gateway |
| `0x42EE` | HY_OFFLINE_DETECTION_INFO_GET | none | same |
| `0x4330` | AVIRA_FEATURE_LIMIT_GET | none | no Avira module |
| `0x4340` | HY_CPE_INTERNET_INFO_GET | none | no cellular gateway |
| `0x4342` | HY_ISP_PROFILE_LIST_GET | none | same |
| `0x4348` | HY_BAND_SEARCH_GET | none | same |
| `0x434B` | HY_NETWORK_SEARCH_GET | none | same |
| `0x434D` | HY_CPE_INTERNET_BRIEF_INFO_GET | none | same |
| `0x4350` | HY_CELLULAR_DATA_SETTINGS_GET | none | same |
| `0x4352` | HY_PIN_SETTINGS_GET | none | same |
| `0x4357` | HY_RADIO_FREQUENCY_INFO_GET | none | same |
| `0x4358` | HY_SMS_OVERVIEW_INFO_GET | none | same |
| `0x4359` | HY_SMS_GET | `{amount: int, box, from_id, start_id}` | same |
| `0x435D` | HY_SMS_SEND_RESULT_GET | `{id: int}` | same |
| `0x4361` | VPN_SERVER_GET | `{type}` | **explained**: `openvpn` answers |
| `0x43AB` | MATTER_IOT_STATE_CHECK | `{matter_iot_node_id, replace_iot_protocol: bool}` | no Matter hub |

**Result:** 37 rows. Three are explained and answer. None of the rest exposes a setting worth adding for this M4. The parental reads need an owner ID and belong with parental controls. Nothing here needs another live try.
