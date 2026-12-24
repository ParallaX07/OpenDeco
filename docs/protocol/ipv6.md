# IPv6 settings and IPv6 firewall (IPV6_GET / IPV6_SET, IPV6_FIREWALL_*)

Scope: Deco M4R v2, firmware `1.8.2 Build 20251027 Rel. 36869`, WAN IPv4 = PPPoE.
Research date: 2026-12-08. No router or cloud was contacted for this document. Sources are upstream code
read at the commits listed under **Sources**. The app was not checked directly at first (the "Text fields" section was added later from app behaviour,
3.10.795). The other app-level source is PedroGrilo, which says its shapes follow the app 3.10.795.
msageha/tplink-deco-be85-api (GPL) was not consulted.

**Headline:** the only IPv6 write any upstream has sent live is `{"operation":"set","params":{"enable_ipv6":false}}` while IPv6 was already
off (deco-local, X60). That is exactly the body the test M4 would send for the idempotent write-back. Every "IPv6 on" body below is
**app-derived** (PedroGrilo, never run on hardware). No upstream has a recorded IPV6_GET result with IPv6 **on**.

## Opcodes

| Hex | Name (`src/server/deco/opcodes.json`) | Kind | TMP route | Denylist / guarded | Grade on the test M4 |
|---|---|---|---|---|---|
| `0x4006` (16390) | `TMP_APPV2_OP_IPV6_GET` | read | `network/ipv6/read` | neither | `m4-read` (only `enable_ipv6` while off) |
| `0x4007` (16391) | `TMP_APPV2_OP_IPV6_SET` | write | (not recorded) | **guarded** (`denylist.ts:84`, `docs/safety.md:55`); enabled for the IPv6 feature | **`m4-verified`** for the shapes in the Confidence table only (jobs 5-13, 2026-12-08, `docs/capabilities.md`); every other body is unverified and refused by the builders |
| `0x400C` (16396) | `TMP_APPV2_OP_INTERNET_GET` | read (status) | `network/internet/read` | neither | `m4-read` |
| `0x4230` (16944) | `TMP_APPV2_OP_IPV6_FIREWALL_LIST_GET` | read | `ipv6_firewall/firewall/read` | neither | `m4-read` |
| `0x4231` (16945) | `TMP_APPV2_OP_IPV6_FIREWALL_LIST_ADD` | write | (not recorded) | neither (not in `denylist.ts`, not guarded) | **`m4-verified`** 2026-12-24 (jobs 129-130, `docs/capabilities.md`) |
| `0x4232` (16946) | `TMP_APPV2_OP_IPV6_FIREWALL_LIST_REMOVE` | write | (not recorded) | neither | **`m4-verified`** 2026-12-24 (jobs 129-130, `docs/capabilities.md`), only while IPv6 is on |
| `0x4233` (16947) | `TMP_APPV2_OP_IPV6_FIREWALL_LIST_MODIFY` | write | (not recorded) | neither | **`m4-verified`** 2026-12-24 (jobs 135-137, `docs/capabilities.md`); no upstream sends it |
| `0x4234` (16948) | `TMP_APPV2_OP_IPV6_CLIENT_LIST_GET` | read | `ipv6_firewall/client/read` | neither | `m4-read` (empty list) |

Note the app table's order: **REMOVE is `0x4232` and MODIFY is `0x4233`** (`opcodes.json:176-177`), the reverse of the usual ADD/MODIFY/REMOVE pattern.
Not on the test M4: `WAN_ISP_GET 0x404E` (status 12, `docs/capabilities.md:85`). On the X60 it also carries an `ipv6` object (deco-local `docs/FEATURES.md:70`). Ignore it here.

## Read shapes on the test M4

### `0x4006` IPV6_GET, IPv6 off

`src/server/deco/fixtures/0x4006_IPV6_GET.json` (and the 2026-12-08 live snapshot, identical):

```json
{"enable_ipv6": false}
```

The X60 returns the same single key while off (deco-local `docs/FEATURES.md:64`, `deco_disruptive_test.py:18`), and pydeco's capture lists only `enable_ipv6` as the result key (`opcodes.py:38`). So "only the flag while off" is normal, not an M4 quirk.

### `0x4006` IPV6_GET, IPv6 on (expected, app-derived, **not seen on any device**)

No upstream recorded it. PedroGrilo's reader (`server/deco/network.ts:89-109`) and writer (`:224-253`) use these keys, which is the best available picture:

```jsonc
{
  "enable_ipv6": true,                    // bool
  "wan_version": 1,                       // int, optional; < 1 or missing = "older firmware" (network.ts:251)
  "wan": {
    "dial_type": "dynamic_ipv6",          // string enum, see table
    "get_addr_type": "auto",              // string enum (dynamic_ipv6 / pppoev6 only)
    "enable_prefix_delegation": true,     // bool (dynamic_ipv6 / pppoev6, "v2" firmware only)
    "enable_auto_dns": true,              // bool
    "enable_share_ipv4": true,            // bool (pppoev6 only): "Sync IPv4 Account"
    "user_info": {"username": "<b64?>", "password": "<b64?>"},   // pppoev6 with share off
    "ip_info": {"ip": "<v6>", "dns1": "<v6>", "dns2": "<v6>"}    // ip read-only; dns1/2 when DNS is manual
  },
  "lan": {                                // present only on "v2" firmware (network.ts:227)
    "assigned_type": "slaac",             // string enum, see table
    "ip": "<v6>",                         // read-only
    "prefix": "64"                        // read-only, string in PedroGrilo's demo (demo.ts:351)
  }
}
```

PedroGrilo reads only the keys it needs, so the real object may hold more (per-type fields such as 6to4 or 6rd tunnel settings, MTU). Parse with `.passthrough()`.

### Enum values and app labels

App labels from `docs/app-ui-notes.md:109-114, 130-131` (the test M4 sub-screens) and TP-Link FAQ 2642. Wire values from PedroGrilo `shared/types.ts:313-315`, labels from its `src/lib/locales/en.ts:581-593`.

| Field | Wire value | Deco app label | Confidence of the mapping |
|---|---|---|---|
| `wan.dial_type` | `dynamic_ipv6` | Dynamic IP (the default, and what the test M4's IPv6 tab shows) | app-derived (PedroGrilo) |
| | `pppoev6` | PPPoE | app-derived |
| | `6to4` | 6to4 Tunnel (needs a working IPv4 connection, FAQ 2642) | app-derived |
| | `bridge` | Bridge (the "pass-through" type: the Deco passes the upstream router's IPv6 through, FAQ 2642) | app-derived |
| | `6rd` | (only in a PedroGrilo comment and label, `types.ts:319`, `en.ts:585`; not offered in its form) | inferred; probably not on the M4 |
| | static | **no source has a static IPv6 type.** FAQ 2642 lists four types: Dynamic IP, PPPoE, 6to4 Tunnel, Bridge | unknown on the M4 |
| `wan.get_addr_type` ("Get IPv6 Address") | `auto` | Auto (ours) | app-derived, labels match one to one |
| | `stateful` | Stateful (DHCPv6) | app-derived |
| | `stateless` | Stateless (SLAAC) | app-derived |
| | `non_address` | Non-Address (prefix only) | app-derived |
| `wan.enable_prefix_delegation` | bool | Prefix Delegation toggle | app-derived |
| `wan.enable_auto_dns` (+ `ip_info.dns1/dns2`) | bool | DNS Address: Auto / manual | app-derived |
| `wan.enable_share_ipv4` | bool | Sync IPv4 Account toggle (PPPoE only) | app-derived |
| `wan.user_info.username/password` | string | Username / Password (when Sync IPv4 Account is off) | app-derived |
| `lan.assigned_type` ("Assigned Type") | `nd_proxy` | ND proxy | app-derived |
| | `slaac` | **SLAAC+Stateless DHCP** (ours) | **inferred**: four app labels against four wire values; PedroGrilo labels `slaac` just "SLAAC" (`en.ts:590`), and SLAAC+Stateless DHCP is the only label left once the other three pair up |
| | `dhcpv6` | DHCPv6 | app-derived |
| | `rdnss` | SLAAC+RDNSS | app-derived |

The test M4 shows all four Assigned Types (`app-ui-notes.md:114`; a TP-Link community post also lists the same four for an M4 V2). That points to the "v2" shape with a `lan` object, but only a read with IPv6 on can prove it.

### `0x400C` INTERNET_GET, `ipv6` object (status, not settings)

From `src/server/deco/fixtures/0x400c_INTERNET_GET.json`:

```json
"ipv6": {"connect_type": "unknown", "ip_info": {"ip": ""}, "auto_detect_type": "unknown",
         "error_code": 1, "inet_status": "offline", "dial_status": "unknown"}
```

Same fields as the `ipv4` sibling (`connect_type`, `dial_status`, `inet_status`, `error_code`, `auto_detect_type`, `ip_info`). With IPv6 on, expect `connect_type` to equal the `dial_type` family and `ip_info` to fill in. The values are not documented upstream. The IPv4 side reads `connect_type: "pppoe"`, `dial_status: "connected"`, `inet_status: "online"`. **Use `ipv4.dial_status` / `inet_status` and `ipv4.ip_info.ip` here to detect a PPPoE re-dial after an IPv6 write.**

### `0x4230` IPv6 firewall and `0x4234` IPv6 clients

The test M4: `{"firewall_list_limit": 32, "firewall_list": []}` and `{"client_list": []}` (recorded reads; the entries in the `0x4234` fixture are **synthetic**, for the fake Deco; same keys on the X60, deco-local `FEATURES.md:67, 221`). Entry shape, from the add body (deco-local `WRITES.md:84`, `deco_api.py:659-661`): `{id, ip, port:int, protocol, name:b64}`. `id` comes from the list read (inferred: the remove body references it). `0x4234` lists the LAN clients with IPv6 addresses, to pick as rule targets (the app's "Internal IP -> Select from Clients"). Entry shape, **app-derived**: `{client_list: [{name: base64, mac, ip, client_type}]}`. A populated list has only been seen in the Deco app on the M4, not yet through the panel (the recorded reads are empty), so the panel parses it leniently and never serves the MAC.

## Write body: `0x4007` IPV6_SET

### Envelope

Same as the LED canary, accepted on the test M4: `{"operation": "set", "params": {...}}`, no `config_version` (deco-local `deco_api.py:362-371`, `_update` at `:529-536`, `WRITES.md:5-17, 43-46`). PedroGrilo and pydeco use `{"config_version": <ms>, "params": {...}}` (PedroGrilo `server/deco/tmp.ts:330-334`). Only the deco-local form has carried an IPv6 write live, and only it has been accepted on the test M4 (LED).

### OFF, and the idempotent write-back while off: **upstream-verified (X60)**

```json
{"operation": "set", "params": {"enable_ipv6": false}}
```

- deco-local `set_ipv6` = read IPV6_GET, merge, write with `operation: "set"` (`deco_api.py:612-614`, `:529-536`). In the disruptive test the body is the GET result unchanged (`deco_disruptive_test.py:68`). The X60's IPv6 was off (`:18`, `:43`, `FEATURES.md:64`), so the wire body was exactly the one above. Result: "`ipv6` write-back: passed; unchanged" (`WRITES.md:115-121`, live 2026-10-24, X60 fw 1.7.1, wired host).
- PedroGrilo builds the same params to switch IPv6 off from any state: `if (!u.enable) return [{ enable_ipv6: false }]` (`network.ts:225`). So **turning off is a partial flag-only body** in the app's own shape (app-derived). Turning off from **on** with this partial has not been run anywhere.

So `{"enable_ipv6": false}` sent while off is a known-accepted shape on the X60, and the test M4 returns the same GET. This is the first IPv6 write to run (order: idempotent write-back first).

### ON: the app sends the whole config for the chosen type, not only the flag (**app-derived**)

PedroGrilo `ipv6Params` (`network.ts:224-253`, MIT) builds a **fresh object** with only the fields of the chosen type (like the IPv4 screen, `:176-180`). It does not echo the GET. pydeco's capture confirms the top-level keys `{enable_ipv6: bool, wan: dict, lan: dict}` (`opcodes.py:197-199`, "confirmed": True, the `lan` part carries `assigned_type`). No upstream ever sent `{"enable_ipv6": true}` alone, and nothing says the firmware fills in defaults. **Don't send the flag alone.**

Per type (`network.ts:228-249`):

| `dial_type` | `wan` keys sent | `lan` |
|---|---|---|
| `dynamic_ipv6` | `dial_type`, `enable_auto_dns`, `ip_info: {dns1, dns2}` only when DNS is manual, `get_addr_type`, `enable_prefix_delegation` (v2 only) | `{assigned_type}` (v2 only) |
| `pppoev6` | as `dynamic_ipv6`, plus `enable_share_ipv4`; with share **off**: `user_info: {username?, password?}` | `{assigned_type}` (v2 only) |
| `6to4` | `dial_type`, `enable_auto_dns`, `ip_info` if manual DNS (no `get_addr_type`, no prefix delegation) | `{assigned_type}` (v2 only) |
| `bridge` | `dial_type` only | none |

Skeleton for a common case on a PPPoE WAN (IPv6 type **PPPoE with Sync IPv4 Account on**, or Dynamic IP):

```json
{
  "operation": "set",
  "params": {
    "enable_ipv6": true,
    "wan": {
      "dial_type": "pppoev6",
      "enable_auto_dns": true,
      "get_addr_type": "auto",
      "enable_prefix_delegation": true,
      "enable_share_ipv4": true
    },
    "lan": {"assigned_type": "slaac"}
  }
}
```

For Dynamic IP, drop `enable_share_ipv4` and set `"dial_type": "dynamic_ipv6"`. Manual DNS: `"enable_auto_dns": false, "ip_info": {"dns1": "<v6>", "dns2": "<v6 or empty>"}`.

**"v2" and "older" firmware (open question for the M4):** PedroGrilo decides "v2" from whether the current GET has a `lan` object (`network.ts:227`). If not, it sends no `lan` and no `enable_prefix_delegation`. On "older" firmware (`wan_version` missing or < 1, `:251`) it sends **two requests**: `{enable_ipv6: true, wan}` first, then the full `{enable_ipv6: true, wan, lan}` (`:252`; `api.ts:748-753` sends them in order on one connection). The test M4's GET while off has neither `lan` nor `wan_version`. PedroGrilo's heuristic would call it "not v2" and drop the LAN part, yet the M4 app offers Prefix Delegation and Assigned Type. This heuristic can't decide from an "off" read. **Settle it with an IPV6_GET read while IPv6 is on (switched on in the Deco app, see the test plan) before building the ON body.**

**Settled (2026-12-08, M4 on-read):** the M4 reports `lan` but **no `wan_version`**, so it is "v2" (keeps `lan` and `enable_prefix_delegation`) **and** "older": the app's order is two requests, `{enable_ipv6: true, wan}` then the full body. The panel sends only the full body for an unchanged write-back (the first request would set nothing), and follows the two-request order for any real change.

### Text fields: base64 or plain?

Only `wan.user_info.username/password` (PPPoE with Sync IPv4 Account off). The sources disagree:
- PedroGrilo: base64, as the app does it (`network.ts:3-4`, `:245-246` `toB64`). Its reader decodes only when the value round-trips cleanly, "some firmwares return plain text" (`b64.ts:3-4`). Unlike IPv4 (`:199`), it adds no `auto_config` key.
- deco-local, for the **IPv4** PPPoE body (traced in the app): "credentials are plain text (the app neither encodes nor decodes them)" (`WRITES.md:137`). Not run live.
- The test M4 returns the IPv4 PPPoE credentials in plain text on read (`wan.md` 1.3). A read says nothing about what a write must carry.

**Decision (2026-12-21): base64, as the app sends it** (app behaviour, 3.10.795). Every path from the app's form to the router
base64-encodes the IPv6 PPPoE `username` and `password`, in both the single-WAN and the multi-WAN profile screens. When the connection is
already PPPoE IPv6, the app sends only the username or password that changed; otherwise both.

**`user_info.auto_config` is not sent on IPV6_SET.** The app only sets it when building a default for its ISP-profile screens, not for the
0x4007 body. The panel never sends `user_info.auto_config`. (`ip_info.auto_config` is a separate 6rd field, which the panel does not send
either.)

The app writes IPv4 PPPoE credentials as base64 too, so deco-local's "plain" is most likely about the read (the app returns plain text
unchanged on read). The panel sends base64 (`features/ipv6/body.ts`). Grade: **app-derived**, not run on the M4; the panel sends it only as
an untested setting the user accepts.

**The read may carry the password.** The app reads the password back from IPV6_GET's `user_info.password`, so the
panel treats IPV6_GET as possibly holding it in clear text or base64: snapshots drop it (`stripSnapshotSecrets`), the view
never has it, the version token hashes the read without it, and it is registered with `redact()` as read and decoded.

**A wrong login can lock the line.** The panel cannot check the credentials against the ISP before sending. A wrong username or
password can make the ISP block the PPPoE account after repeated failed logins, which also takes IPv4 down, and the panel can't
undo that. The confirm dialog says so.

### Partial vs full, and read-modify-write

- deco-local: full read-merge-write. While off, the full object **is** `{enable_ipv6}`, so it equals the app partial.
- App (PedroGrilo): fresh per-type object, never the GET echo, no read-only fields (`ip_info.ip`, `lan.ip`, `lan.prefix`).
- **For the M4:** off = `{enable_ipv6: false}`. On or edit = the per-type object above. Don't echo read-only keys such as `wan.ip_info.ip`, `lan.ip`, `lan.prefix` or `wan_version`. No source sends them, and echoing a GET has broken writes before (WIRELESS guest, `WRITES.md:123`; BANDWIDTH `:111`).

## IPv6 firewall writes

| Op | Body (`operation`) | Source | Grade |
|---|---|---|---|
| add `0x4231` | `{"operation":"add","params":{"firewall_list":[{"ip":"<v6>","port":<int>,"protocol":"tcp"\|"udp"\|...,"name":"<base64>"}]}}` | deco-local `deco_api.py:655-661`, `WRITES.md:84` ("add verified") | upstream-verified (X60) |
| remove `0x4232` | `{"operation":"remove","params":{"firewall_list":[{"id":"<id as string>"}]}}` | `deco_api.py:663-666`, `WRITES.md:85` (id-only entry) | upstream-verified shape, failed while IPv6 off |
| modify `0x4233` | the whole add entry plus its `id` (`wan.md` section 6); operation `"edit"` | app behaviour | **m4-verified** (job 136) |

`protocol` is `tcp`, `udp` or `all`: all three added and removed on the test M4 (jobs 129-134, 2026-12-24). `limit` = 32 rules (M4 fixture).

**Caveat, "remove only while IPv6 is on"** (deco-local `WRITES.md:87-91`, `deco_api.py:656-658, 664`): with `enable_ipv6 == false` the Lua handler fails on modify and remove with `attempt to concatenate a nil value` (a nil IPv6 prefix). **Add still succeeds while off**, which leaves an inert rule that can't be removed until IPv6 is on. So the panel must **disable add, modify and remove while IPv6 is off**, not just remove (add is the trap that creates the stuck rule).

## Post-write behaviour

- **IPv6 off → off write-back:** "near-zero" blast radius, 2 s settle, state unchanged (deco-local `deco_disruptive_test.py:18, 43`; `WRITES.md:121`). No disconnect reported.
- **Real IPv6 change:** nobody has measured it. Signals:
  - deco-local calls `set_ipv6` "DISRUPTIVE: re-applies IPv6" (`deco_api.py:613`), listed with the core-config setters that "can drop clients" (`WRITES.md:71-76`).
  - ukbodypilot: "upstream-confirmed; can affect WAN connectivity" (`deco_local/tmp.py:128`), risk "high" (`:194`), README "avoid WAN-affecting ones (`ipv6_set` ...)" (`README.md:154`).
  - PedroGrilo warns in the UI "The IPv6 connection drops for a few seconds" (`en.ts:506`), and its `netChange` treats a router that "stops answering mid-change (it restarts its network for some of them)" as possibly applied (`api.ts:707-711`).
  - **PPPoE re-dial (inferred, not observed):** with `pppoev6` and Sync IPv4 Account, IPv6 rides the same PPPoE session as IPv4. Turning IPv6 on or off, or switching to or from `pppoev6`, very likely renegotiates or re-dials that session, so **expect IPv4 internet to drop for some seconds**, possibly with a new public IPv4 address (CGNAT/PPPoE). `dynamic_ipv6` over a PPPoE WAN may also restart the WAN. Treat every real IPv6 write as a WAN blip. The LAN, Wi-Fi and the TMP control port on 192.168.68.1 should stay up (inferred). The panel host must be wired anyway.
- **Lockout:** on the test M4 the control port **never closed** after the LED writes (`docs/capabilities.md:20`, measured over Wi-Fi). X55: closed about 5-14 s and reopened about 60-95 s after a write (ukbodypilot `README.md:158-164`). No IPv6-specific timing exists anywhere. Re-measure with the Ethernet canary first. Do the read-back on the same session immediately after the ACK. For a real change, also re-read after a settle delay (deco-local used 2 s while off; use a `limits.ts` constant, for example 30 s, before trusting INTERNET_GET).
- **Error codes:** `error_code 1` "invalid args" = missing envelope (`WRITES.md:14`). The firewall nil-prefix error above. No other IPv6 codes are documented. Any non-zero `error_code` = failed, read back, stop.

## Safety notes

- **Denylist:** nothing IPv6-specific needs adding. Nearby WAN opcodes are already guarded: `IPV4_SET 0x4005`, `WAN_ISP_SET 0x404F`, `WAN_PROFILE_* 0x4058-0x405A`, `WAN_INFO_SET 0x407C`, `MAC_CLONE_SET 0x4227`, `VLAN_SET 0x420E`, `IPTV_SET 0x4225` (`denylist.ts:83-98`). The IPv6 feature must never touch them. In particular, never "fix" IPv6 PPPoE by writing the IPv4 account.
- **IPV6_SET stays guarded** except for the IPv6 feature. Every call needs a typed confirmation, someone on site, the panel host on Ethernet and the Deco app ready as a fallback.
- **IPv6 firewall add/remove are not guarded** but open inbound ports to a LAN host from the internet. Use a typed confirmation word, and allow them only while `enable_ipv6 == true`.
- **`snapshotReads` for `IPV6_SET`** (registry `:140` currently `["IPV6_GET"]`):
  - `IPV6_GET` (required; the restore source and verify target).
  - `INTERNET_GET` (recommended): the `ipv6` status and the `ipv4` dial status/IP. Diagnostic only: **don't deep-equal-verify it** (public IPs and `dial_status` change by themselves).
  - `IPV6_FIREWALL_LIST_GET` (recommended): rules become active or editable with IPv6. IPV6_SET doesn't restore them, but the snapshot records what was exposed.
  - `IPV4_GET` (optional): the WAN config the IPv6 PPPoE share depends on. Should be unchanged, so a diff means something went wrong.
  - `IPV6_CLIENT_LIST_GET` (optional, cheap).
- **Verify rule:** compare only the keys sent (`enable_ipv6`, and for on: `wan.dial_type`, `get_addr_type`, `enable_prefix_delegation`, `enable_auto_dns`, `enable_share_ipv4`, DNS when manual, `lan.assigned_type`), never `ip_info.ip`, `lan.ip`, `lan.prefix` or credentials.
- **Restore:** IPv6 is disruptive, so on a failed verify the gate stops writes (no automatic re-send). The manual restore is `{enable_ipv6:false}` (the verified shape) or the Deco app.
- **Redaction:** IPv6 addresses (WAN, LAN prefix, link-local EUI-64, firewall rule IPs) identify the network and embed MACs (`app-ui-notes.md:133`). Hash or mask them in fixtures, logs and the audit table. PPPoE credentials never leave the gate.

## Safe test plan

Preconditions: Ethernet canary re-run done, `IPV6_SET` enabled, Deco app closed (except where it is used on purpose), attended, panel host wired.

1. **Idempotent write-back (approval #1).** One login, read `0x4006` (expect exactly `{enable_ipv6:false}`; stop on anything else), snapshot `0x4006`, `0x400C`, `0x4230`, `0x4004`. Send `{"operation":"set","params":{"enable_ipv6":false}}`. Read `0x4006` back on the same session (expect identical). Re-read `0x400C` after the settle and check IPv4 is still `connected`/`online`, and whether its IP changed (it **shouldn't**; if it did, the write-back re-dials PPPoE and every IPv6 write is a WAN blip). Record the port-close timings. Promote the off shape to `m4-verified`.
2. **Capture the ON shape without a panel write.** Turn IPv6 on **in the Deco app** with the wanted settings (Sync IPv4 Account on). Close the app, then do a live read-only run of `0x4006`, `0x400C`, `0x4230`, `0x4234`. Save a redacted fixture `0x4006_IPV6_GET.on.json`. This settles the `lan`/`wan_version`/`dial_type` questions and the "slaac" label mapping (compare with what the app shows).
3. **ON write-back (approval #2, new shape).** Build the per-type body from step 2 (not an echo). Send it while IPv6 is already on with the same values. Read back and compare the sent keys. Check `0x400C` for an IPv4 re-dial.
4. **OFF from ON (approval #3).** `{enable_ipv6:false}`, read back, check IPv4. Then **ON again from the panel** (tests the restore path), read back, and confirm in the Deco app that the IPv6 screen matches.
5. **Leave it in the wanted state.** Fallback at every step: Deco app → Internet Connection → IPv6 → Internet Settings.
6. **Firewall (only with IPv6 on):** add a throwaway rule (a documentation-range address `2001:db8::1`, if the handler accepts addresses outside the LAN prefix; otherwise the panel host's own IPv6 address, an unused high port, name "deco-panel-test"), read `0x4230`, remove it by `id`, read back empty. Never run this while IPv6 is off.

## Differences between sources and models

1. **Live evidence:** only the X60 off write-back (deco-local). pydeco's `ipv6_set` is "confirmed from capture" for the key names only, with no model given. ukbodypilot lists it as upstream-confirmed, not re-tested. PedroGrilo's shapes are from the app and untested (README `:170` lists what was verified on hardware, and IPv6 is not in it).
2. **Envelope:** deco-local `operation: "set"` versus `config_version` elsewhere. The M4 accepts the deco-local form (LED).
3. **Full vs partial:** deco-local full echo (equal to the partial while off), app = per-type fresh object. For the M4: the app shape for on, the flag for off.
4. **Credentials encoding:** PedroGrilo base64 (IPv6) versus deco-local plain (IPv4). Settled from app behaviour (2026-12-21): base64 on write on every path (see "Text fields").
5. **"v2" detection:** PedroGrilo's `cur.lan`/`wan_version` heuristic can't decide on an M4 that is off. Settle it with step 2.

## Sources

Upstream commits (shallow clones in `research/upstream/`, git-ignored):

- averagenative/deco-local (MIT, (c) 2026 Dan Michael) `90e153a23889f7ae746d3365f1d98e4342523fb2`. https://github.com/averagenative/deco-local
  - `deco_api.py:362-371` envelope; `:529-536` `_update` (read-merge-write, `"set"`); `:612-614` `set_ipv6` "DISRUPTIVE"; `:655-666` firewall add/remove and nil-prefix note.
  - `deco_disruptive_test.py:17-18, 43, 60-75` IPv6 write-back test (IPv6 off, 2 s settle, body = GET).
  - `docs/WRITES.md:5-17` envelope; `:43-46` set idiom; `:71-76` disruptive setters; `:84-91` firewall bodies and caveat; `:115-121` live result "ipv6 write-back passed; unchanged"; `:137` IPv4 PPPoE credentials plain text.
  - `docs/FEATURES.md:64-70, 221` read keys (X60).
- mthsg/pydeco-tmp (MIT) `1e187b68befbc0dfc8f30b19fa5e229cc91388f9`. https://github.com/mthsg/pydeco-tmp
  - `src/pydeco/opcodes.py:38` GET keys; `:197-199` `ipv6_set` capture-confirmed top-level params `{enable_ipv6, wan, lan}` ("assigned_type").
- ukbodypilot/deco-local (MIT) `81692b56e90a1be9f8b79084c5aed739f60d7fd2`. https://github.com/ukbodypilot/deco-local
  - `deco_local/tmp.py:128, 194` risk notes; `README.md:154, 158-164` WAN warning and lockout.
- PedroGrilo/tplink-deco-dashboard (MIT, (c) 2026 Pedro Grilo) `fe36e2b693e08f6f9579f122cda127725a6ab555`. https://github.com/PedroGrilo/tplink-deco-dashboard
  - `server/deco/network.ts:1-5` (shapes from app 3.10.795, base64 credentials); `:89-109` `mapIpv6` (read keys); `:224-253` `ipv6Params` (per-type body, off = flag, v2/older split).
  - `server/deco/api.ts:707-726` `netChange`; `:748-753` `setIpv6` (read then sequential sends).
  - `shared/types.ts:313-350` enums and fields; `shared/network.ts:175-220` validation; `src/components/network/Ipv6Dialog.tsx:15-17, 77-96` which fields show per type; `src/lib/locales/en.ts:497-509, 581-593` labels and the "drops for a few seconds" warning; `server/deco/b64.ts:3-14`; `server/deco/demo.ts:333-335, 351` defaults and sample on-values; `README.md:170` what was hardware-verified.
- t0mer/Atlantis (Apache-2.0) `470b0165113a17c93abaa04d29f8815143609728`: no IPv6 code or `testdata/m5` IPv6 records (only an IPv6 regex in `internal/deco/fixture/sanitize.go:29-30`).
- TP-Link FAQ 2642 "How to set up IPv6 on Deco" (https://www.tp-link.com/au/support/faq/2642): four types (Dynamic IP, PPPoE with Sync IPv4 Account, 6to4 Tunnel, Bridge). Behaviour only.
- TP-Link community topic 654640 (https://community.tp-link.com/en/home/forum/topic/654640): M4 V2 lists the four Assigned Types. Behaviour only.
- Project: fixtures `0x4006_IPV6_GET.json`, `0x400c_INTERNET_GET.json`, `0x4004_IPV4_GET.json`, `0x4230_IPV6_FIREWALL_LIST_GET.json`, `0x4234_IPV6_CLIENT_LIST_GET.json`, `0x4001_COMP_NEGOTIATE.json` (no ipv6 component); `docs/capabilities.md:20, 27, 37-38, 85`; `docs/app-ui-notes.md:70, 109-114, 130-133`; `src/server/deco/registry.ts:80, 83, 119-120, 140`; `src/server/deco/denylist.ts:83-98`; `docs/safety.md:13, 55`.
- Not consulted: msageha/tplink-deco-be85-api (GPL).

## Confidence

| Item | Grade | Why |
|---|---|---|
| `0x4007` `{operation:"set", params:{enable_ipv6:false}}` while off | **upstream-verified** (X60 fw 1.7.1) | exact body, live, read-back unchanged; M4 GET identical |
| `0x4007` `{enable_ipv6:false}` from on (turn off) | **m4-verified** | job 7, read back |
| `0x4007` on, pppoev6 + Sync IPv4 Account, `get_addr_type` auto, PD on, auto DNS, `{enable_ipv6:true, wan, lan}` | **m4-verified** | jobs 6, 8-9 (write-back and off->on), read back |
| `0x4007` on with `dynamic_ipv6`, `6to4`, `bridge`, other address types, PD off, manual DNS (`ip_info`) or PPPoE credentials | **app-derived**, not run on hardware | field names from PedroGrilo; refused by `buildSetBody` and `buildWritebackBody` |
| two-request "older firmware" order | **m4-verified** | PedroGrilo `:251-252` order; jobs 8-9 on the M4 |
| `assigned_type` changes (slaac <-> dhcpv6) | **m4-verified** | jobs 10-13; `nd_proxy` and `rdnss` use the same key but have not run on the M4: the builder has a body, the gate refuses them as unverified |
| `assigned_type: "slaac"` = "SLAAC+Stateless DHCP" | **inferred** | elimination over four labels |
| IPv6 PPPoE credentials as base64 | **app-derived** (app behaviour, 2026-12-21) | sent only as an accepted untested setting |
| `0x4231` add `{firewall_list:[{ip, port:int, protocol, name:b64}]}`, `"add"` | **m4-verified** | jobs 129, 131, 133; `WRITES.md:84` |
| `0x4232` remove `{firewall_list:[{id}]}`, `"remove"` | **m4-verified** while IPv6 is on (upstream: fails while off) | jobs 130, 132, 134; `WRITES.md:85-91` |
| `0x4233` modify, `"edit"` | **m4-verified** | job 136; `wan.md` section 6 |
| IPv4 PPPoE re-dial on IPv6 changes | **inferred** | no measurement anywhere |
