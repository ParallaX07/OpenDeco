# VPN server and VPN client

Scope: Deco M4R v2, firmware `1.8.2 Build 20251027 Rel. 36869`. Researched 2026-12-22, nothing sent. No upstream has sent a VPN write, so every body here is **app-derived**.

Protocol facts below come from app behaviour (observed in the app 3.10.795), unless another source is named. Bodies use the envelope our M4 accepts, `{"operation":"set","params":{...}}`. The app itself sends `{config_version, params}` with no `operation`, so for the opcodes below the `operation` value is our convention unless an upstream is named.

## Opcodes

| Hex | Name | Kind | Params |
|---|---|---|---|
| `0x4360` | VPN_SERVER_INFO_GET | read (m4-read) | none |
| `0x4361` | VPN_SERVER_GET | read (m4-read) | `{type: "openvpn"}` → null here |
| `0x4362` | VPN_SERVER_ADD | write | server object |
| `0x4363` | VPN_SERVER_REMOVE | write | `{type}` |
| `0x4364` | VPN_SERVER_MODIFY | write | server object |
| `0x4365` | VPN_SERVER_CLIENT_DISCONNECT_SET | write | `{type, conn_id}` |
| `0x4366` / `0x4367` / `0x4368` | VPN_SERVER_ACCOUNT_ADD / REMOVE / MODIFY | write | `{type, account_list}` |
| `0x4369` | OPENVPN_CERT_EXPORT_GET | **action**: starts generating the client file | none |
| `0x436A` | OPENVPN_CERT_GET | read of a **secret** | none |
| `0x436B`-`0x436E` | WIREGUARDVPN_* | not on M4 | |
| `0x4370` | VPN_CLIENT_INFO_GET | read (m4-read) | none |
| `0x4371` | VPN_CLIENT_INFO_SET | write | partial, see below |
| `0x4372` | VPN_CLIENT_SERVER_LIST_GET | read (m4-read) | none |
| `0x4373` / `0x4375` | VPN_CLIENT_SERVER_ADD / MODIFY | write | server settings |
| `0x4374` | VPN_CLIENT_SERVER_REMOVE | write | `{vpn_server_list: ["<id>"]}` |

None is denylisted or guarded today. **They should be guarded before anything is built.**

## VPN server (OpenVPN)

M4 read: `{vpn_server: "<WAN IP>", server_config: {openvpn: {client_max_count: 10}}, server_list: []}`. Only the `openvpn` type exists; every other type is rejected.

### Add `0x4362`, modify `0x4364`

```json
{"operation": "set", "params": {
  "name": "<base64>", "type": "openvpn", "enable": true,
  "protocol": "udp", "port": 1194,
  "subnet": "10.8.0.0", "mask": "255.255.255.0",
  "client_access_type": "home",
  "client_list": [], "account_list": []}}
```

| Key | Type | Values |
|---|---|---|
| `name` | base64 string | the app falls back to "OpenVPN" |
| `protocol` | string | `udp` or `tcp` |
| `port` | int | 1024-65535, default 1194 |
| `subnet`, `mask` | string | must not overlap the LAN |
| `client_access_type` | string | `home` (home network only) or `internet` (internet and home network) |
| `client_list`, `account_list` | arrays | the app sends them **empty**, not missing |

- Reply: `{private_key, public_key, account_list}`. Redact it.
- On/off uses `0x4364` with the whole object and only `enable` changed. Remove is `0x4363` `{"type": "openvpn"}`.
- The `operation` value is unknown. `"add"`, `"edit"` and `"remove"` follow deco-local's convention for list opcodes; none has been tried here.
- Accounts (`0x4366`-`0x4368`) carry `username` and `password` in base64. The OpenVPN form has no account fields, so OpenVPN on the M4 appears to use the certificate file alone (inferred). Skip them.
- The app maps error codes in the range `-5401` to `-5418` to VPN messages. Their meanings were not traced.

### Client file: `0x4369`, then poll `0x436A`

`0x436A` answers `{cert_status: "generating"|"success", cert: "<base64>", md5}`. `cert` is the .ovpn file: **anyone holding it can join the network**. Never log, cache or snapshot it. Serve it once, to a logged-in session. No opcode to revoke one client was found, and it is unknown whether removing and re-adding the server issues new keys.

### Exposure

- Turning it on opens a port on the WAN side to the whole internet: a new way into the home LAN that runs TP-Link's OpenVPN build. The version and cipher settings are unknown.
- `home` keeps VPN users off the internet path; `internet` also sends their traffic out through this line.
- It needs a **public** WAN address. The app shows "Your WAN IP address is a private IP, which means your VPN is only accessible within your local network" otherwise. If the ISP uses carrier NAT, the feature cannot work from outside.
- The app suggests TP-Link DDNS alongside. That is a cloud service: never link it from the panel.
- An active server can conflict with a port forward on the same port.
- Undo: remove the server (`0x4363`) or `enable: false`. It should not cut the WAN or LAN (inferred), but it may reload the firewall.
- `snapshotReads`: `0x4360`, `0x4361`, the port-forward list. Do not snapshot `0x436A`.
- Cloud: no evidence that the server itself contacts any.

## VPN client

M4 read: `{enable: false, kill_enable: false, client_access: {type: "list", client_list: []}, server_setting: {id: ""}}`, up to 6 servers.

### Settings `0x4371`: one partial per action

| Action | `params` |
|---|---|
| On / off | `{enable: bool}` |
| Kill Switch | `{kill_enable: bool}` |
| Connect to a server | `{enable: true, server_setting: {id: "<id>"}}` |
| Who uses it | `{client_access: {type: "all"}}` or `{type: "list"}` |
| Add / remove clients | `{client_access: {type: "list", add_client_list: ["<mac>"]}}` / `remove_client_list` |

### Servers `0x4373` add, `0x4375` modify

OpenVPN: `{type: "openvpn", name, username?, password?, cert, filename, md5}`, plus `id` when modifying. `name`, `username`, `password`, `cert` (the .ovpn text) and `filename` are base64. `md5` is the config file's hash as a plain string; the exact input to the hash was not traced. Other types the app knows are `pptpvpn`, `l2tpvpn` and `wireguardvpn`. **Which types the M4 accepts is unknown**: `0x4370` and `0x4372` do not say. Remove replies per item `{id, error_code}`.

### Exposure

- **Can cut the internet.** With `type: "all"`, all devices go through the tunnel, so a dead tunnel or bad config stops their traffic. With the **Kill Switch** on, the app says "your clients' internet is cut off" while the VPN is down.
- The VPN provider sees all that traffic, DNS and IPv6 may leak outside the tunnel (unknown here), and an M4 CPU will slow the line.
- Undo: `{enable: false}`, then `{kill_enable: false}`. Both work over the LAN.
- If ever built: one gate job, automatic rollback, `type: "list"` with one test device first, Kill Switch never on by default. `snapshotReads`: `0x4370`, `0x4372`, `0x4004`.
- The Deco contacts the provider the user entered, not TP-Link. NordVPN and Surfshark sign-in use cloud services: won't do.

## Recommendation

- **Server: read-only for now.** Build it only if remote access is wanted **and** the WAN address is public. A VPN on a home server is easier to patch and revoke.
- **Client: don't build.** No verified body, unknown types, internet-cutting.

## Safe test plan (server, only after a yes)

1. Check that the WAN IP is public. Add with `enable: false`, read `0x4360` back, remove. Nothing is exposed.
2. Then add enabled with `home`, export the file, connect from mobile data, disable, remove, and confirm `server_list` is `[]`.

## Sources

- Upstreams (reads only): averagenative/deco-local `docs/FEATURES.md`.
- Fixtures `0x4360_*`, `0x4361_*`, `0x4370_*`, `0x4372_*`.
