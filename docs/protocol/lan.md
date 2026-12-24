# Network and LAN: Port Forwarding, UPnP, SIP ALG, DDNS, Static Routing, DHCP Server, Smart DHCP, Client Lease, LAN IP

Scope: Deco M4R v2 (US), firmware `1.8.2 Build 20251027 Rel. 36869`, Router mode.
Research date: 2026-12-21. No router or cloud was contacted for the research. The sources are:
- upstream code and docs, read at the commits listed under **Sources**;
- the M4 fixtures in `src/server/deco/fixtures/`;
- behaviour observed in the Deco app 3.10.795 (keys, types, values, conditions).

msageha/tplink-deco-be85-api is GPL and was read only for facts (opcode → TMP route names).

Headlines:
- **Port forwarding, UPnP, SIP ALG and static routes are upstream-verified** on an X60 (deco-local), and the app agrees, except for two
  points. Enum wire strings are **lowercase** (`"tcp"`, `"custom"`). PedroGrilo's uppercase `"TCP"`/`"CUSTOM"` is not what the app sends.
  The app sends static-route `name` as **plain text**, not base64 as deco-local does.
- **Adding a port forward to a chosen client also writes an address reservation** first (`IP_RESERVATION_LIST_ADD` or `_MODIFY`). That is a
  second opcode, so a panel port forward that copies the app is one gate job that touches two lists.
- **DHCP_SET and LAN_IP_SET are app-derived only.** Both upstreams shipped them untested. The app sends **no DHCP_SET after a LAN IP change**;
  it only re-reads. Whether the M4 moves the pool and the reservations itself is unknown.
- **DDNS "TP-Link" mode makes the router talk to TP-Link's cloud** (binds a `*.tplinkdns.com` name). The panel must never send it.
  No-IP/DynDNS make the router contact those providers. `DDNS_GET` can return the provider password (base64): treat it as a secret.
- **Smart DHCP is AP-mode DHCP** (route `dhcp/dhcp_ap`). The M4 app shows no Smart DHCP row in Router mode. Keep it read-only.

## Opcodes

| Hex | Name (`src/server/deco/opcodes.json`) | Kind | TMP route (msageha catalog, fact) | Denylist / guarded | Grade |
|---|---|---|---|---|---|
| `0x40B0` | `PORT_FORWARDING_LIST_GET` | read | `nat/vs/getlist` | neither | `m4-read` |
| `0x40B1` | `PORT_FORWARDING_ADD` | write | `nat/vs/add` | neither | `upstream-verified` (X60 deco-local; X55 PedroGrilo) + app |
| `0x40B2` | `PORT_FORWARDING_MODIFY` | write | `nat/vs/modify` | neither | `upstream-verified` (X60) + app |
| `0x40B3` | `PORT_FORWARDING_DELETE` | write | `nat/vs/remove` | neither | `upstream-verified` (X60; X55) + app |
| `0x424A` | `UPNP_GET` | read | `network/upnp/read` | neither | `m4-read` |
| `0x424B` | `UPNP_SET` | write | `network/upnp/write` | neither | `upstream-verified` (X60 write-back) + `capture-confirmed` (pydeco) + app |
| `0x421D` | `SIP_ALG_GET` | read | `nat/sip_alg/read` | neither | `m4-read` |
| `0x421E` | `SIP_ALG_SET` | write | `nat/sip_alg/write` | neither | `upstream-verified` (X60 flip + restore) + app |
| `0x40D0` | `DDNS_GET` | read | `ddns/ddns/get` | neither | `m4-read` |
| `0x40D1` | `DDNS_SET` | write | `ddns/ddns/set` | neither (**should be blocked for `mode:"tp_link"`**, see Caveats) | `capture-confirmed` (pydeco, TP-Link shape) + `app-derived` (No-IP/DynDNS) |
| `0x4294` | `ROUTE_STATIC_LIST_GET` | read | `network/routes_static/getlist` | neither | `m4-read` |
| `0x4298` | `ROUTE_SYSTEM_LIST_GET` | read | `network/routes_system/getlist` | neither | `m4-read` |
| `0x4299` | `ROUTE_STATIC_ADD` | write | `network/routes_static/add` | neither | `upstream-verified` (X60, base64 name) + app (plain name) |
| `0x4297` | `ROUTE_STATIC_MODIFY` | write | `network/routes_static/modify` | neither | `upstream-verified` (X60) + app |
| `0x4296` | `ROUTE_STATIC_REMOVE` | write | `network/routes_static/remove` | neither | `upstream-verified` (X60) + app |
| `0x4213` | `DHCP_GET` | read | `dhcp/dhcp_info/read` | neither | `m4-read` |
| `0x4214` | `DHCP_SET` | write | `dhcp/dhcp_info/write` | **guarded** (`denylist.ts:94-96`) | `app-derived (3.10.795)` |
| `0x4092` | `SMART_DHCP_GET` | read | `dhcp/dhcp_ap/read` | neither | `m4-read` |
| `0x4093` | `SMART_DHCP_SET` | write | `dhcp/dhcp_ap/write` | **guarded** | `upstream-verified` (X60 write-back only, not flipped) + app |
| `0x423D` | `CLIENT_LEASE_GET` | read | `client/lease/get` | neither | `m4-read` |
| `0x4211` | `LAN_IP_GET` | read | `network/lan_ip/read` | neither | `m4-read` |
| `0x4212` | `LAN_IP_SET` | write | `network/lan_ip/write` (msageha marks it destructive) | **guarded** | `app-derived (3.10.795)` |

`0x4295` is `NETWORK_OPTIMIZATION_INFO_GET`, not a route opcode. Registry rows exist for the reads only (`src/server/deco/registry.ts:118-144`).
No LAN write is registered yet.

**Component versions.** The app gates each screen on the COMP_NEGOTIATE component list. Versions it knows: `port_forwarding` 2/3/4, `upnp` 1, `sip_alg` 1/2, `ddns` 2/3, `route_static` 1, `dhcp` 1, `smart_dhcp` 1,
`lan_ip` 1, `client_lease` 1. A component with `lockFlag` 1 makes the page read-only. The test M4 component fixture is incomplete (see `wan.md`),
so the M4's versions are **unknown**. The read shapes below point to PF v2, SIP v1, DDNS v2 or v3. Live 2026-12-21: the M4 stores a port-forward item as exactly `{internal_ip, internal_port, protocol, service_type, service_name (b64), external_port, port_forwarding_id}`, with no `external_ip` and no v3 keys (job 69).

**Late apply (answered 2026-12-21):** NAT writes (UPnP job 63) can apply after the reply: not at ~6 s, done by <3 min. The gate re-reads before it calls them not applied. **Static routes:** the Deco mirrors each static route into the system route list (`0x4298`), so a guard must not count that mirror as a conflict.

## Envelope and `operation` strings

Send `{"operation": "<op>", "params": {...}}` without `config_version`, as for the writes the test M4 already accepted (`docs/capabilities.md:21-28`).
The app has no `operation` key. It sends the object as `params` (see `wan.md` "Envelope"). **Null fields are left out, and plain
`boolean` / `int` fields are always sent**, including ones the app marks as not to be serialized.

| Opcode | `operation` | Source of the string |
|---|---|---|
| `0x40B1` / `0x4299` | `"add"` | deco-local, sent live (`deco_api.py:520, 719`) |
| `0x40B2` / `0x4297` | `"edit"` | deco-local, sent live (`deco_api.py:677, 724`) |
| `0x40B3` | `"delete"` | deco-local, sent live (`deco_api.py:525`) |
| `0x4296` | `"remove"` | deco-local, sent live (`deco_api.py:729`) |
| `0x424B`, `0x421E`, `0x4093` | `"set"` | deco-local, sent live (`deco_api.py:533-540, 582-584, 702-703`) |
| `0x40D1`, `0x4212`, `0x4214` | `"set"` | deco-local's convention (`deco_api.py:747-756`, untested); never sent by an upstream with this envelope |

The opcode selects the handler, not the string (`docs/protocol/clients.md` "Envelope"; deco-local `docs/WRITES.md:15-16`).

## Read shapes on the test M4 (fixtures, 2026-12-08)

| Opcode | Shape (values redacted) | Notes |
|---|---|---|
| `0x40B0` | `{"port_forwarding_list_max_count":64,"port_forwarding_list":[]}` | Empty list, so the **M4 item shape is unseen**. App default max is 16 when the key is missing. |
| `0x424A` | `{"enable":true}` | |
| `0x421D` | `{"enable":true}` | Only `enable`, so **SIP ALG v1** (no `sip_alg_enable`/passthrough keys). |
| `0x40D0` | `{"ddns_enable":false,"ddns_info":{"connection_status":"success"},"ap_changed":false}` | With DDNS on, `ddns_info` carries the keys in section 4, password included. |
| `0x4294` | `{"route_static_list":[],"max_count":32,"interface":["lan"]}` | `interface` is the list the app offers for new routes; on the M4 only `"lan"`. |
| `0x4298` | `{"route_system_list":[{"gateway","mask","interface":"internet"\|"lan","ip"} ×3]}` | Read-only system routes. |
| `0x4213` | `{"ip_amount_in_use":5,"end_ip":"192.168.68.250","dns2":"","dns1":"","start_ip":"192.168.68.100","gateway":"192.168.68.1"}` | **No `lease_time`**. `ip_amount_in_use` is an int, all else strings; empty DNS = automatic. |
| `0x4092` | `{"enable":true}` | |
| `0x423D` | `{"client_lease":[{"mac","ip"} ×5]}` | **No expiry or remaining time**: the app reads `{ip, mac}` only. |
| `0x4211` | `{"lan_ip":{"mask":"255.255.255.0","ip":"192.168.68.1"},"dns_server_ip":[2 IPs],"wan_ip":[1 IP]}` | No `ipv6_lan_ip` (the app allows `ipv6_lan_ip{ip,prefix}`). |

## 1. Port Forwarding (`0x40B1` add, `0x40B2` modify, `0x40B3` delete)

**App calls**: ADD 16561 replies with the new id; MODIFY 16562 takes the whole item; DELETE 16563 takes `{port_forwarding_id}`; GET is
16560. The app blocks adding when the list is at `port_forwarding_list_max_count`.

**Item keys**:

| Key | Type | Wire values | Sent on |
|---|---|---|---|
| `port_forwarding_id` | String | id from the list / ADD reply | modify, delete |
| `service_name` | String, **base64** | ≤ 32 characters typed | add, modify |
| `service_type` | enum, default `CUSTOM` | `"custom"`, `"dns"`, `"ftp"`, `"gopher"`, `"http"`, `"nntp"`, `"pop3"`, `"pptp"`, `"smtp"`, `"sock"`, `"telnet"` | add, modify |
| `protocol` | enum, default `ALL` | `"all"`, `"tcp"`, `"udp"` | add, modify |
| `external_port` | String | `"N"` or `"A-B"` | add, modify |
| `internal_ip` | String | dotted IPv4 | add, modify |
| `internal_port` | String | `"N"` or `"A-B"`, empty = same as external | add, modify |
| `external_ip` | String | only when PF component ≥ v3 | add, modify |
| `external_subnet` | String | only when PF component ≥ v4 | add, modify |

**There is no `enable` key**: a rule cannot be paused, only deleted. The list read returns the same keys (deco-local `deco_demo.py:68-73`:
id, name, protocol, ports, internal IP, all strings; `deco_api.py:428-435` decodes `service_name` from base64).

**Bodies** (M4 read shows no v3/v4 evidence, so leave `external_ip`/`external_subnet` out unless a list item shows them):

```json
// 0x40B1 add, operation "add"
{"service_type":"custom","service_name":"<b64>","external_port":"8080","internal_ip":"192.168.68.120","internal_port":"80","protocol":"tcp"}
// reply: {"port_forwarding_id":"<id>"}

// 0x40B2 modify, operation "edit": full item, read item + changed fields
{"port_forwarding_id":"<id>","service_type":"custom","service_name":"<b64>","external_port":"8080","internal_ip":"192.168.68.120","internal_port":"80","protocol":"tcp"}

// 0x40B3 delete, operation "delete": one id per request
{"port_forwarding_id":"<id>"}
```

The app's modify sends the fields plus the id, or mutates the item as read (so unknown keys survive). This matches deco-local exactly (`deco_api.py:512-526, 669-677`).

**App validation before sending**:
- Service name, internal IP and external port are required. Name ≤ 32 characters.
- Port: `"N"` or `"A-B"` with A < B, 1-65535, no leading zero.
- An internal range needs an external range of the same size ("The total number of the internal ports should be the same as the
  external ports").
- Internal IP must be a usable host in the LAN subnet from `LAN_IP_GET`: (ip & mask)+1 to broadcast-1.
- Preset services fill default ports (DNS 53, FTP 21, GOPHER 70, HTTP 80, NNTP 119, POP3 110, PPTP 1723, SMTP 25, SOCK 1080, TELNET 23)
  and protocol (`"all"` for DNS/PPTP/SOCK, `"tcp"` for the rest).

**App sequence: the reservation side effect**. When the user picks a client (by MAC) instead of typing an IP:
- Add: first `IP_RESERVATION_LIST_ADD 0x40C1` with `{"reservation_list":[{"ip","mac"}]}`, unless the reservation list is
  full; a `-2402` from it is swallowed; then `PORT_FORWARDING_ADD`.
- Reservation conflict: `IP_RESERVATION_MODIFY 0x40C2` with **`{ip, mac}` only** (no `original_ip`/`original_mac`), then ADD. Used after the
  `-2405` conflict dialog.
- Modify uses the same pair.
Typing an IP sends PF only. The panel should either send PF only (simplest) or do both as **one** gate job with one snapshot of `0x40B0` and
`0x40C0`. The `{ip,mac}` modify differs from the `original_*` shape verified on the test M4 (`docs/protocol/clients.md`); do not use it.

**Error codes**:
| Code | App message |
|---|---|
| `-2301`, `-2309` | external port already used |
| `-2302` | maximum number of rules |
| `-2303` | "Invalid Service Type" (PedroGrilo `api.ts:589-608`; roquerodrigo `nat-port-forwarding.md`) |
| `-2310` | port conflicts with the VPN server port |
| `-2401` | IP already taken (reservation step) |
| `-2402`, `-2403`, `-2404`, `-2406` | "Please reserve a fixed IP address for this device." |
| `-2405` | reservation conflict dialog → `IP_RESERVATION_MODIFY` then add |

**After**: the app re-reads `0x40B0`. No wait, no reboot. deco-local saw no side effect on the X60 (`WRITES.md:33-41, 103`).

## 2. UPnP (`0x424B`)

The app sends `{"enable": bool}` and reads 16970. Body, operation `"set"`:
`{"enable": true|false}`. Same in deco-local (`deco_api.py:702-703`, idempotent write-back, `WRITES.md:106`) and pydeco
(`opcodes.py:180-181`, confirmed from a capture). Effect: the router stops or starts answering UPnP IGD; existing UPnP mappings are dropped
when turned off (router behaviour, not tested). No disconnect.

## 3. SIP ALG (`0x421E`)

The app reads 16925 and writes 16926. Keys: `enable`, `sip_alg_enable`, `pptp_passthrough_enable`,
`l2tp_passthrough_enable`, `ipsec_passthrough_enable` (all bool, nulls omitted).
- **v1** (the test M4: the read is `{enable}`): the app sends `{"enable": bool}`.
- v2 (`sip_alg` component version 2): the screen sends one key per switch, e.g. `{"sip_alg_enable": bool}` or `{"pptp_passthrough_enable": bool}`. Not for the M4.

M4 body, operation `"set"`: `{"enable": true|false}`. deco-local flipped and restored it on the X60 by read-modify-write (`deco_api.py:533-540`,
`WRITES.md:52`); on the M4 the read-modify-write body is the same `{enable}`. Effect: SIP traffic is no longer rewritten; VoIP phones behind NAT may
need to re-register. Page is read-only if the component is locked.

## 4. DDNS (`0x40D1`)

**App calls**: reads 16592, writes 16593. It uses the V3 screen when the `ddns` component is version 3, else V2.

**Keys**:

| Key | Type | Notes |
|---|---|---|
| `ddns_status` | bool (always sent) | on/off |
| `mode` | String | `"tp_link"`, `"no_ip"`, `"dynamic"` (DynDNS) |
| `connection_status` | String | app sends `"connecting"` when enabling |
| `domain_name` | String | lowercased |
| `username` | String, **base64** | No-IP/DynDNS only |
| `password` | String, **base64** | No-IP/DynDNS only |
| `update_interval` | Integer (hours) | `-1` = Never, `72`, `48`, `24`, `12`, `6`, `1` |
| `wan_binding` | Boolean | No-IP only |

**Turning DDNS off while in TP-Link mode** may make the Deco itself contact TP-Link to unbind the `*.tplinkdns.com` name. That is the router's own behaviour, the same as the app's off switch; the panel sends only the off body and makes no cloud call of its own.

**Bodies**, operation `"set"`:

```json
// disable (any mode)
{"ddns_status":false}

// No-IP (V3)
{"ddns_status":true,"mode":"no_ip","connection_status":"connecting","domain_name":"<host>","username":"<b64>","password":"<b64>","update_interval":24,"wan_binding":false}

// DynDNS (V3)
{"ddns_status":true,"mode":"dynamic","connection_status":"connecting","domain_name":"<host>","username":"<b64>","password":"<b64>","update_interval":24}

// TP-Link (V3; V2 sends only ddns_status + domain_name) -- NEVER SEND, router contacts TP-Link cloud
{"ddns_status":true,"mode":"tp_link","connection_status":"connecting","domain_name":"<name>.tplinkdns.com"}
```

pydeco captured the TP-Link shape `{ddns_status, mode, domain_name, connection_status}` (`opcodes.py:190-193`), which matches the app.
PedroGrilo builds the same keys (`network.ts:277-288`, disable `{ddns_status:false}`, password reused from the read when unchanged).

**App behaviour**:
- Required fields are checked; domain labels must match `^[0-9a-zA-Z][0-9a-zA-Z-]*$`.
- The password field is prefilled from the read, so **`DDNS_GET` returns the stored provider password
  (base64)**. The panel must redact it from logs, fixtures and API responses.
- After enabling, the app polls `DDNS_GET` every 3 s until `connection_status != "connecting"`.
- Errors: `-2202` domain already taken (also seen on an X55, PedroGrilo `api.ts:798-809`), `-2207`
  sensitive words, `-2201`/`-2203..-2206`/`-2208..-2211` "Unable to register", other = failed.

**Who the router contacts**: TP-Link mode registers and binds `*.tplinkdns.com` through TP-Link's cloud, and its `get` fetches the bound
domain list from the cloud (roquerodrigo `docs/endpoints/ddns.md`). That breaks the "no TP-Link cloud" rule even though the panel only talks to
the Deco. No-IP and DynDNS make the router call those providers with the account credentials. deco-local left DDNS read-only ("needs a TP-Link
DDNS account", `deco_desktop/screens/settings.py:135`).

## 5. Static Routing (`0x4299` add, `0x4297` modify, `0x4296` remove)

**App calls**: ADD 17049 replies `{"id": "<id>"}`; MODIFY 17047; REMOVE 17046 with `{"route_static_id_list":["<id>"]}`, reply
`{"route_static_list":[{"id","error_code"}]}`; the list reads are 17044 and 17048.

**Item keys**: `id` string, `name` string (**not base64**), `ip` string (destination network), `mask` string, `gateway` string, `interface`
string, `enable` bool (always sent). Interface values: `internet`, `lan`, `wan`, `vpn_client`, `pptpvpn_server`, `l2tpvpn_server`,
`openvpn_server`, `wireguardvpn_server`; the app offers only what the read's `interface` list holds (`["lan"]` on the M4).

**Bodies**:

```json
// 0x4299 add, operation "add"
{"enable":true,"name":"Static Route 1","ip":"203.0.113.0","mask":"255.255.255.0","gateway":"192.168.68.2","interface":"lan"}
// reply: {"id":"<id>"}

// 0x4297 modify, operation "edit": the read item with changed fields (id and enable kept)
{"id":"<id>","enable":true,"name":"Static Route 1","ip":"203.0.113.0","mask":"255.255.255.0","gateway":"192.168.68.2","interface":"lan"}

// 0x4296 remove, operation "remove"
{"route_static_id_list":["<id>"]}
```

On add the app sends: `enable` true; `name` typed or the first free `"Static Route %d"`;
`gateway` typed or `"0.0.0.0"`; `interface` the selection, default the first entry of the read list. It sets
`ip = ip & mask` before sending. Modify mutates the item as read. Delete asks "Delete this routing entry?".

**Validation**: destination valid IPv4, not 0.x/127.x/multicast; mask starts with 255 and is contiguous;
gateway empty, `"0.0.0.0"` or a valid unicast address; duplicate name refused (app-side code 22 "Static route name already exists");
duplicate network + mask → `-5302`. `-5301` = maximum exceeded ("Up to %d rules"). Server-side the luci API also refuses a target that conflicts
with the WAN/LAN subnet (roquerodrigo `docs/endpoints/routing.md`).

**Name encoding conflict**: deco-local sends `name` base64 and decodes it on read (`deco_api.py:715-729`, `deco_features.py:83-87`), verified
on the X60 (`WRITES.md:108-110`). The app sends and displays it raw. Both were accepted somewhere; the router stores the string as given.
**Settled on the M4 (2026-12-21, jobs 72-76): the name is stored and read back as plain text**; follow the app, not deco-local. Use a TEST-NET-3 destination (`203.0.113.0/24`) as
deco-local did, so a wrong route breaks nothing.

## 6. DHCP Server (`0x4214`) and Client Lease (`0x423D`)

**App calls**: writes 16916, reads 16915. On success it updates its cache for start, end, dns1 and dns2 only.

**Keys**: `start_ip`, `end_ip`, `dns1`, `dns2` string; `lease_time` int; `gateway` string and `ip_amount_in_use` int (marked not to be
serialized in the app, but **they are sent**).

**Body**: the app mutates the four editable fields of the object as read and sends the
whole object. On the M4 (no `lease_time` in the read) that is, operation `"set"`:

```json
{"start_ip":"192.168.68.100","end_ip":"192.168.68.250","dns1":"","dns2":"","gateway":"192.168.68.1","ip_amount_in_use":5}
```

`gateway` and `ip_amount_in_use` are echoed from the read; the screen shows the gateway read-only and has no lease field
(`docs/app-ui-notes.md:77-81`). Read-modify-write with `.passthrough()` gives exactly this. deco-local sends the same minus `ip_amount_in_use`
(`deco_api.py:751-756`); PedroGrilo sends `ip_amount_in_use:0` (`network.ts:258-265`). Both are untested on hardware.

**Validation**:
- each IP is IPv4, not 0.x/127.x/multicast, host part not network or broadcast, not the LAN IP;
- DNS optional, but valid when set;
- start ≤ end ("The Start IP cannot be greater than the End IP"), end − start ≥ 20 ("should not be less than 20"; luci says "IP pool size
  should be larger than 20", roquerodrigo `dhcp.md`), both inside the LAN subnet ("IP address must be in the range %1-%2").
- If the pool is smaller than `ip_amount_in_use`, a dialog warns "too small. Some clients will be offline. Continue anyway?".

**After**: on success the app re-reads `LAN_IP_GET` (when the `lan_ip` component is present). No wait screen.

**Lease time**: not settable on the M4 (no key in the read, no app field). Its unit is unknown; PedroGrilo maps a `lease_time` read but never
saw one on the M4. Do not add the key.

**Client Lease**: read-only, `{client_lease:[{ip, mac}]}`, used by the reservation screen to list
current DHCP clients. No expiry.

## 7. Smart DHCP (`0x4093`)

The app sends `{"enable": bool}` and reads 16530.
Screen title "Smart DHCP", text "Dynamically assign IP addresses to devices connected to the Deco." The menu row shows only when the
`smart_dhcp` component is present. The route is `dhcp/dhcp_ap` (msageha), and
the luci docs describe it as AP-mode DHCP (roquerodrigo `dhcp.md`). **The M4 app shows no such row in Router mode** (`docs/app-ui-notes.md:77-81`).

deco-local's write-back `{enable}` was accepted on the X60 but never flipped ("re-applies DHCP", `deco_api.py:582-584`, `WRITES.md:67-69`).
Recommendation: keep it read-only. Turning it off on a Router-mode M4 has an unknown effect on DHCP.

## 8. LAN IP (`0x4212`)

**App calls**: writes 16914, reads 16913. While the address changes it ignores auto-connect.

**Body**, operation `"set"`:

```json
{"lan_ip":{"ip":"192.168.68.1","mask":"255.255.255.0"}}
```

Same in deco-local (`deco_api.py:747-749`, untested) and PedroGrilo (`network.ts:255`, untested).

**Validation**:
- mask one of 255.255.255.0, 255.255.252.0, 255.255.0.0, 255.0.0.0, or custom: starts with `255.`, contiguous, at least 20 hosts
  ("The number of IP addresses to be assigned should not be less than 20");
- IP is IPv4, in a private range (10/8, 172.16/12, 192.168/16) and the whole subnet private, not network/broadcast;
- not in the same subnet as the WAN IP (from the IPv4 read `ip_info`, or `ip_info2` for PPTP/L2TP, else `LAN_IP_GET.wan_ip`);
- not in the same subnet as any `dns_server_ip` other than the LAN IP;
- if any reservation would fall outside the new subnet, a dialog warns "Changing the subnet mask... will disconnect the clients whose
  reserved addresses are not in the new subnet range. Change now?".
PedroGrilo's `lanProblem` (`shared/network.ts:74-115`) checks the same: mask bits 8-27, private range, WAN and DNS outside the subnet.

**Errors**: `-4201` the change conflicts with Address Reservation (reserved IPs outside the new network), `-4202` VPN subnet conflict,
other non-zero = save failed (PedroGrilo `api.ts:755-771` maps the same two).

**After**:
1. The app sends LAN_IP_SET, then re-reads `LAN_IP_GET`, `DHCP_GET` (if the `dhcp` component exists), the IPv4 WAN read
   and the device list.
2. In local mode (not cloud-managed) it waits up to 30 s (1 s steps) for the phone's Wi-Fi to drop, then up to ~15 s (500 ms steps) for it
   to come back.
3. The success screen says to "disconnect from the current Wi-Fi and reconnect", and returning does a full re-discovery.
4. **The app sends no DHCP_SET.** Whether the M4 moves the DHCP pool and the reservations into the new subnet itself is unknown
   (deco-local `WRITES.md:129-142` raises the same question).

## Differences between sources and models

| Point | App 3.10.795 | deco-local (X60, live) | PedroGrilo (X55) | pydeco | Applies to M4 |
|---|---|---|---|---|---|
| PF `protocol` / `service_type` case | lowercase | lowercase, verified | uppercase `"TCP"`, tries `"CUSTOM"`, `"custom"`, none on `-2303` | n/a | **lowercase** (app + live verified) |
| PF `service_name` | base64 | base64, verified | base64 | n/a | base64 |
| PF `external_ip` / `external_subnet` | v3 / v4 only | not sent | not sent | listed (unconfirmed) | leave out (M4 version unknown) |
| PF modify | full item + id | full item + id, `"edit"` | read item spread + fields | n/a | full read item + changes |
| PF add to a client | reservation first | PF only | PF only | n/a | PF only, or one job for both |
| Route `name` | plain text | base64, verified | n/a | n/a | plain (app); confirm on first add |
| SIP body | v1 `{enable}`, v2 per-key | read-modify-write `{enable}` | n/a | n/a | `{enable}` (M4 read is v1) |
| DHCP_SET extra keys | `gateway` + `ip_amount_in_use` (read values) | `gateway`, no `ip_amount_in_use` | `ip_amount_in_use:0` | n/a | app's: read-modify-write |
| DDNS TP-Link | supported | not written | supported | captured | **never** (cloud) |
| Envelope | object as params, no operation | `{operation, params}` | `{config_version, params}` | none | `{operation, params}` (M4-accepted) |

## Caveats

- **Disruptive vs not.**
  - Not disruptive: PF add/modify/delete, UPnP, SIP ALG, static route add/modify/remove on a test network. The control port never closed after
    the reservation writes on the test M4 (`docs/capabilities.md:28`); expect the same here, but measure it.
  - DHCP_SET: the DHCP server re-applies. Existing leases outside a narrowed pool are lost at renewal; a pool smaller than `ip_amount_in_use`
    leaves clients offline. It is guarded and needs approval every time plus rollback.
  - LAN_IP_SET: **the most dangerous write here.** The panel's own path to the router changes, every client must renew, the app expects
    the phone's Wi-Fi to drop, reservations outside the new subnet are cut, and the panel host must re-discover the Deco at the new address.
    A rollback must run from the new address (or by re-discovery via TDP), so the "watch" step needs the panel to follow the address change.
    Guarded; Ethernet; approval every time; rollback mandatory.
  - Smart DHCP: unknown in Router mode; keep read-only.
  - DDNS: the router contacts an outside service. TP-Link mode = TP-Link cloud: **refuse in the feature schema** (allow only `no_ip`/`dynamic`
    or disable). Consider denylisting `DDNS_SET` bodies with `mode:"tp_link"` in the feature, since the opcode itself is also used to disable.
- **Secrets**: `DDNS_GET` `ddns_info.password` / `username` (base64) must go through `redact()` and never reach fixtures or API responses
  except a reveal-style endpoint.
- **Side effect**: the app's port forward to a chosen client writes an address reservation. If the panel copies that, both lists go in one
  snapshot, and the undo removes both.
- **Ordering**: LAN IP before DHCP. The app re-reads DHCP after a LAN change but does not write it; a DHCP_SET against the old subnet after a
  LAN change would fail the subnet check. Change DHCP only when the LAN IP is final.
- **Port forwards and reservations reference LAN IPs**: a LAN IP change can leave port forwards pointing outside the subnet. Unknown whether
  the Deco rewrites them.
- **One delete per request**: PF delete takes one `port_forwarding_id`; route remove takes a list but the app sends one id.
- **Error -2303** on PF means the `service_type` was not accepted (PedroGrilo's fallback). With `"custom"` deco-local saw none.

## Live findings, DHCP Server and LAN IP (M4 fw 1.8.2, 2026-12-21, jobs 77-81)

- DHCP_SET write-back (job 77) and a Primary DNS change to 8.8.8.8 with `ip_amount_in_use` 6 (job 79) were accepted with the six-key body; the pool and Secondary DNS stayed as read. Both read back equal immediately and again 180 s after the send, and the Deco app showed the same settings. Restores (jobs 78, 80) wrote the snapshot values back and read back equal.
- Only the DNS servers were changed live. A pool change (Start IP, End IP, gateway) is the separate shape `dhcp-pool`, graded `inferred` in `gate/lanBody.ts`; the panel refuses it (the gate re-checks against the fresh DHCP_GET) until one is tested.
- LAN_IP_SET with the current address and mask (job 81) read back equal at 180 s; the DHCP pool, DNS, reservations, forwards and routes did not move. Only the write-back was run, so LAN_IP_SET stays `inferred` and the panel refuses a real change: nothing is known about a real change (question 4 above stays open).
- Like the NAT writes, the M4 applies DHCP and LAN IP late, so the gate waits out the late-apply window and re-reads before it offers Keep.

## Safe test plan (each new body approved the first time; LAN/DHCP every time)

1. **UPnP write-back**: read `0x424A`, send the same `{enable}`, read back. Then flip and restore after approval (UPnP mappings may drop).
2. **SIP ALG**: flip `{enable}` and restore; read back each time. Check first whether any VoIP device is in use.
3. **Port forward**: add a throwaway rule `service_type:"custom"`, name "panel-test", `external_port:"40999"`, `internal_port:"40999"`,
   `protocol:"tcp"`, `internal_ip` = an unused host in the LAN subnet that is **not** reserved (PF only, no reservation step). Read `0x40B0`,
   note the id and the M4 item shape (does it carry `external_ip`, `enable`?). Modify the protocol to `"udp"`, read back. Delete by id,
   read back the empty list. Expose no service: pick an IP with no device.
4. **Static route**: add `203.0.113.0/255.255.255.0` via a LAN gateway that is not the Deco, `interface:"lan"`, plain name "panel test";
   read back and check how `name` comes back (plain vs base64). Modify the gateway, read back. Remove by id, read back the empty list.
5. **DHCP_SET write-back** (approval, Ethernet, rollback armed): send the read values unchanged, read back, confirm nothing moved. Only then,
   with a new approval, change **Primary DNS** to a public resolver (`live:dhcp --step dhcp-dns`; refused unless the Deco still holds the DNS
   recorded in `docs/capabilities.md`), check one reconnected device got it, then put it back (`dhcp-dns-restore`). Worst outcome: devices that
   reconnect meanwhile have no name resolution until the lease renews. The pool (`end_ip`) is not changed in the live run.
6. **LAN_IP_SET**: do not test without a written plan of its own (rollback from the new address, re-discovery, reservation impact). A write-back of
   the current values is the only conceivable first step and still needs approval.
7. **DDNS, Smart DHCP**: no live test planned. DDNS needs a No-IP/DynDNS account and an explicit choice to use it.

Restore for every step: the gate snapshot of the listed reads; for adds, delete the created id; for settings, write back the snapshot value.

## Sources

**Deco app 3.10.795**: behaviour observed in the app.

**Upstream commits** (clones in `research/upstream/`, git-ignored):
- averagenative/deco-local (MIT, (c) 2026 Dan Michael) `90e153a23889f7ae746d3365f1d98e4342523fb2`:
  `docs/WRITES.md:5-19, 33-41, 52, 67-69, 103, 106, 108-110, 129-142`; `deco_api.py:362-370, 428-435, 512-540, 582-584, 669-677, 702-703, 715-729, 747-756`;
  `deco_features.py:83-87, 249-284`; `deco_demo.py:68-73`; `deco_desktop/screens/settings.py:135`.
- PedroGrilo/tplink-deco-dashboard (MIT, (c) 2026 Pedro Grilo) `fe36e2b693e08f6f9579f122cda127725a6ab555`:
  `server/deco/api.ts:96-106, 589-648, 755-809`; `server/deco/network.ts:61, 118-146, 255-288`; `server/deco/tmp.ts:331-333`;
  `shared/network.ts:74-115`; `shared/portforward.ts:8-40`; `README.md:170-171, 221, 228`.
- mthsg/pydeco-tmp (MIT) `1e187b68befbc0dfc8f30b19fa5e229cc91388f9`: `src/pydeco/opcodes.py:158-166, 179-181, 190-193, 306-320`.
- roquerodrigo/tplink-deco-api (MIT) `6f6f3565596101a3651a2769e42d0a392aca1601`: `docs/endpoints/nat-port-forwarding.md`, `ddns.md`,
  `dhcp.md`, `routing.md`, `network.md:98-113` (luci web API, behaviour and messages only).
- msageha/tplink-deco-be85-api (**GPL-3.0, facts only**) `b07a588c7d492874236fa598ff4c0afd7a57cb1c`: `src/deco/catalog.py:268, 302-303,
  340-343, 474-479, 484-485, 490-496` (route names).
- t0mer/Atlantis, ukbodypilot/deco-local: nothing for these features.

**Project:**
- Fixtures: `0x40b0`, `0x40d0`, `0x4092`, `0x4211`, `0x4213`, `0x421d`, `0x423d`, `0x424a`, `0x4294`, `0x4298` in `src/server/deco/fixtures/`.
- `src/server/deco/opcodes.json`, `src/server/deco/registry.ts:118-144`, `src/server/deco/denylist.ts:94-96`,
  `docs/capabilities.md:21-28, 69-159`, `docs/app-ui-notes.md:77-81`, `docs/parity.md:105-128`, `docs/app-features.md:166-187`.

## Confidence (per write and shape)

| Setting | Opcode | Body template (`params`) | Source | Confidence |
|---|---|---|---|---|
| Port forward add | `0x40B1` `"add"` | `{service_type:"custom", service_name:b64, external_port:str, internal_ip, internal_port:str, protocol:"tcp"\|"udp"\|"all"}` → `{port_forwarding_id}` | app; deco-local `deco_api.py:512-521` | **m4-verified (job 69)** |
| Port forward modify | `0x40B2` `"edit"` | read item + changes, incl. `port_forwarding_id` | app; deco-local `:669-677` | **m4-verified (job 70)** |
| Port forward delete | `0x40B3` `"delete"` | `{port_forwarding_id:str}` | app; deco-local `:523-526` | **m4-verified (job 71)** |
| UPnP | `0x424B` `"set"` | `{enable:bool}` | app; pydeco capture; deco-local | **m4-verified (jobs 62-65)** |
| SIP ALG | `0x421E` `"set"` | `{enable:bool}` (v1) | app; deco-local flip | **m4-verified (jobs 66-68)** |
| DDNS disable | `0x40D1` `"set"` | `{ddns_status:false}` | app; PedroGrilo | app-derived (3.10.795) |
| DDNS No-IP / DynDNS | `0x40D1` `"set"` | `{ddns_status:true, mode, connection_status:"connecting", domain_name, username:b64, password:b64, update_interval:int, wan_binding?}` | app | app-derived (3.10.795) |
| DDNS TP-Link | `0x40D1` | `{ddns_status:true, mode:"tp_link", connection_status:"connecting", domain_name}` | app; pydeco capture | capture-confirmed; **panel never sends** |
| Static route add | `0x4299` `"add"` | `{enable:true, name:plain, ip:network, mask, gateway, interface:"lan"}` → `{id}` | app; deco-local (b64 name) | **m4-verified** (jobs 72, 74; name plain) |
| Static route modify | `0x4297` `"edit"` | read item + changes, incl. `id` | app; deco-local | **m4-verified** (job 75) |
| Static route remove | `0x4296` `"remove"` | `{route_static_id_list:[id]}` | app; deco-local | **m4-verified** (jobs 73, 76) |
| DHCP server | `0x4214` `"set"` | `{start_ip, end_ip, dns1, dns2, gateway, ip_amount_in_use}` (read-modify-write; no `lease_time` on M4) | app | **m4-verified for DNS-only changes and write-backs** (jobs 77-80, 2026-12-21: write-back, then Primary DNS 8.8.8.8 and back); a pool change is `inferred` and refused; guarded |
| Smart DHCP | `0x4093` `"set"` | `{enable:bool}` | app; deco-local write-back | upstream-verified (write-back only) + app; keep read-only |
| LAN IP | `0x4212` `"set"` | `{lan_ip:{ip, mask}}` | app; both upstreams untested | `inferred`: job 81 (2026-12-21) was a same-value write-back only; the panel refuses a real change until a live LAN IP change is tested; guarded |
