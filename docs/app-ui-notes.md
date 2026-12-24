# Deco app UI notes (observed in the app, 2026-12-08)

Observed in the Deco Android app on a test M4. It describes **layout and behaviour only**, to build `DESIGN.md`. We never copy TP-Link logos, product renders, illustrations or app icons. Use lucide icons and our own simple drawings.

## Visual system (sampled colours, for reference when picking our own tokens)

| Role | Sampled | Notes |
|---|---|---|
| App background | `#000000` | Pure black in dark mode. The app also has a light theme (follows the phone): light-grey page, white cards, grey inner blocks, same teal accent |
| Card / grouped list surface | `#212124` | Rounded ~16 px, full width minus ~16 px gutter |
| Inner card (nested block) | `#2d2d31` | e.g. the speed strip inside the status card, info block on Internet Connection |
| Row divider | `#414143` | Inset: starts at the text column, not at the icon |
| Accent (links, active tab, radios, toggles, primary button) | `#2facc2` | Teal |
| Accent toggle track | `#297482` | Darker teal track, accent knob |
| Tonal button background | `#263736` | Accent text on a dark teal-grey pill ("Scan Now", "Show All Devices") |
| Download arrow | `#51c85b` | Green ↓ |
| Upload arrow | `#ee801a` | Orange ↑ |
| Healthy status dot / "Online" | `#1fe066` | Green |
| "Main" tag | `#fcd705` | Yellow pill, black text |
| "Me" tag | `#1ccee4` | Cyan text on a dark pill |
| Destructive menu item | red | "Delete Network" |
| Hero gradient header | `#005086` → `#0a828f` | Top-left blue to bottom-right teal (network detail, Network Optimization, Monthly Report) |
| Shortcut tiles | teal `#1992a7`, blue `#267ab3`, slate, navy | 2×2 grid of large rounded tiles with a big faded icon in a circle at the right |

Type: large bold page titles (~34 px) on tab roots ("More", "Parental Controls", network name). Sub-pages use a back chevron + ~22 px title in the app bar. Row titles ~18 px white, values ~16 px grey below the title. Secondary text grey.

## Structure

- **Bottom tab bar** (4 tabs, icon over label, active = accent): **Network**, **Security**, **Parental Controls**, **More**. A hamburger icon top-left on every tab root (side drawer, not captured).
- **Sub-page app bar:** back chevron, title, optional right action. Text **Save** greyed out until the form is dirty, `+` for add, `⋮` overflow.
- **Grouped lists:** rows inside rounded cards. Row = optional icon in a tinted circle, title, optional grey value line under it, optional chevron or toggle on the right. Helper text sits under the card in grey.
- **Choice screens** use radio rows (LED Control) and a segmented control (IPv4 | IPv6).
- **Empty states:** illustration, a short paragraph, and a full-width pill primary button (Parental Controls → "Create a Profile", QoS → "Enable QoS").
- **Bottom sheets** for creation flows (New Profile: ✕, title, **Next**).

## Screens seen

### Network tab (home)
1. App bar: hamburger | mail (messages) | `+` (add device).
2. Network name as the big title.
3. Two shortcut tiles: **Wi-Fi Settings**, **Guest Network**.
4. Status card: status dot + "Everything looks good." + chevron, an inner strip with ↓ / ↑ live speed, then a topology diagram: internet globe → main node (client-count badge) → satellite (client-count badge, ethernet-backhaul icon on the link), node names under each.
5. **Online Clients (N)** card + chevron: rows with a device-type icon, name (+ "Me" tag), ↓/↑ kbps, Wi-Fi signal icon on the right (green/yellow by strength).

### Network detail (tap the status card)
- Gradient header: status, "N clients", big **Download** / **Upload** numbers with units.
- **Show Map** link.
- Node list: node image, name, **Main** tag, client count, ↓/↑, backhaul label ("Ethernet"), chevron.
- `⋮` menu: **Reboot Network**, **Set Main Deco**, **Change Network Owner**, **Delete Network** (red).

### Security tab
Hero shield + "Basic protection is in effect.", **Security Scan** card ("Detecting network risks.", **Scan Now**), list: **Public IP Lookup**, **MAC Lookup**, **Antivirus**, … (more below the fold).

### Parental Controls tab
Empty state + **Create a Profile**, `+` top-right. New Profile sheet: **Profile Name**, **Select Age Range** (helper: rules are preset by age), **Pick an Avatar** grid, **Next**.

### More tab (order matters)
Search bar ("Search for a feature"). Tiles: **Deco Lab**, **Monthly Report**, **ECO Mode**, **QoS**. A dismissible VPN promo card. Then list group 1: **Wi-Fi Settings**, **Guest Network**, **IoT Network**, **WPS**, **Internet Connection**, **Block List**, **Device Isolation**, **Network Optimization**, **VPN**, **Advanced**. List group 2: **Connection Notifications**, **Managers**, **LED Control**, **System**.

### Monthly Report
Gradient header with month picker ("December ▾"), a **Network** tab. Cards: **Network Scans** (nudge + Scan Now), **Connected Devices** (daily bar chart), **New Devices** (count + list with name and MAC), **Consumption of traffic** (monthly total, daily line chart with tooltip, top-5 devices by usage, paged).

### QoS
Intro illustration and text ("prioritize specific devices for a set duration"), **Enable QoS** button. **With a manager account it shows: "Currently using a manager account and cannot modify these items."**

### Wi-Fi Settings → Advanced
Card: **Security** (WPA2), **Band** (2.4 GHz, 5 GHz). Card: **Hide Network** toggle, with helper text (manual join needed, WPS unavailable).

### Internet Connection
Segmented **IPv4 | IPv6**. IPv4: **Ignore Ping from WAN** toggle. Info card: **Internet Connection Type** (PPPoE), **IP Address**, **Subnet Mask**, **Default Gateway**, **Primary DNS**, **Secondary DNS**. Link row **Internet Settings**.
**Internet Settings → Internet Connection Type** (M4, 2026-12-14): radio list **Dynamic IP**, **Static IP**, **PPPoE**, **L2TP**, **PPTP**, **DS-Lite**, **V6 Plus**, **MAP-E(OCN)**. **Ignore Ping from WAN** reads *on* while IPV4_GET `enable_ping` is `true`.

### Network Optimization
Intro (radar illustration, text, white **Scan** pill) → scanning (rows **Wi-Fi Interference** / **2.4 GHz Wi-Fi Interference** / **5 GHz Wi-Fi Interference**, "Detecting…") → result ("Some frequency bands … optimize them now", **Optimize**) → optimizing ("The network may be unstable during optimization.") → **Perfect** with per-band results ("Channel 9 → Channel 2", "Channel 153 is perfect").

### Advanced (order matters)
Card: **Operation Mode** (Wi-Fi Router). Card: **WAN Port**, **Static Routing**, **IPTV/VLAN** (Disabled), **MAC Clone** (Disabled), **DDNS** (Disabled). Card: **LAN IP**, **DHCP Server**, **Address Reservation**. Card: **Fast Roaming** (Disabled), **Beamforming** (Enabled), **NAT Forwarding**.

- **Address Reservation:** `+` top-right, rows with a device icon, name, "IP: …", "MAC: …".
- **DHCP Server:** "N IP addresses assigned.", fields **Start IP**, **End IP**, **Default Gateway** (read-only, dimmed), **Primary DNS** / **Secondary DNS** (placeholder "Optional"), **Save**.
- **NAT Forwarding:** **Port Forwarding** (row), **SIP ALG** (Enabled), **UPNP** (Enabled).

### System
Node card: image, name, **Main** tag, **Online** (green), Model, MAC, Firmware Version, tonal **Show All Devices** button. Card: **Update Deco**, **Reboot Deco**, **Reboot Schedule**. Card: **Backup** (with description), **Network Nickname**.

### LED Control
Section label **LED Status**, radio rows **Always On**, **Always Off**, **Scheduled Off**, **Save**.

## Screens added on 2026-12-08 (second batch)

Two were reference images from TP-Link's online help (light theme, another Deco model), because the app blocked screenshots there: the main **IPv6** screen and the main **Wi-Fi Settings** screen. Everything else is from the M4.

### Clients (Network → Online Clients)
App bar: back, **Clients**, search icon, block-list icon. Section **Online Clients (N)** with a sort icon on the right. Rows as on the home screen (device icon, name, "Me" tag, ↓/↑ kbps, signal icon). A separate card **Offline Clients** with the count and a chevron.

### Client detail
- Centre: device-type icon, **name + chevron** (tap to rename/change type), "Connected to: ‹node›(5 GHz)", "MAC: …" with an info icon, "IP: …".
- A dismissible banner when the client uses a private MAC ("Your device is using a Private MAC Address…", Learn More).
- Stats strip: **Download**, **Upload**, **Signal** (word: Medium, …).
- **High Priority** toggle (QoS).
- Card: **Family Member** › (parental profile), **Device Isolation** (Off) ›.
- Card: **Specified Connection** ›, **Mesh Technology** (On) ›.

### Specified Connection (per client)
**Save** top-right. **Current Connection**: Linked Deco, Connection Type (5 GHz). **Preferred Deco** radios: Auto (Recommended), then each node (name + node MAC). Helper: connects to the fastest Deco. **Preferred Wi-Fi Band** radios: Auto (Recommended), 2.4 GHz, 5 GHz. Helper, then "Note: All preferences will be reset after the Deco network is changed."

### Mesh Technology (per client)
One toggle, **Mesh Technology**. Helper: turning it off stops seamless roaming between Decos for this device.

### IPv6 (Internet Connection → IPv6), main screen (online reference)
**Save** top-right. Cards: **Internet Connection Type** (e.g. PPPoE) | **Sync IPv4 Account** toggle, then **Username** / **Password** (required when not synced) | **Get IPv6 Address** (Auto), **Prefix Delegation** toggle | **DNS Address** (Auto) | **Assigned Type** (DHCPv6).

Sub-screens on our M4 (radio lists):
- **Get IPv6 Address:** Stateful, Stateless, Non-Address, Auto (test unit: Auto).
- **Assigned Type:** ND proxy, SLAAC+Stateless DHCP, DHCPv6, SLAAC+RDNSS (test unit: SLAAC+Stateless DHCP).

### Wi-Fi Settings, main screen (online reference)
**Save** top-right, big title. A card with the SSID field (Wi-Fi icon, clear button) and the password field (lock icon). Helper: use a mix of letters, numbers and symbols. Rows: **Security** (WPA2), **Advanced** (→ Security, Band, Hide Network), **Share Wi-Fi** (accent, share icon).

### Parental Controls: create and edit a profile
1. **New Profile** sheet: name field (with clear button), **Select Age Range** as a wheel picker (0-7, 8-12, 13-17, 18+, shown as "18+ years old" in accent), helper text, **Pick an Avatar** (7 stock avatars + upload), **Next**.
2. **Select Devices** sheet: back, **Done**, search field, a row "Same device appears multiple times?" ›, then a checkbox list of all known clients (icon, name, MAC, signal icon if online).
3. **Profile detail:** avatar, name, **Edit Profile** (accent link). Card: **N Device(s)** with a red dot (status). Card: **Blocked Content** (None), **Web Filter** (Adult (18+ years old)). Card: **Bedtime** (Off), **Time Limits** (Off). Then a **Delete Profile** card in red.
   - **Blocked Content:** big title, helper ("websites added here and those containing the keywords are not accessible"), **+ Add a Keyword or Website**, **Save**.
   - **Filtered Content** (Web Filter): big title, helper, **Filter Level** card (Adult, 18+ years old), **Manage Categories**: Adult Content, Download, Games, Media, Online Communication, Pay to Surf, Social Networking. Each has an accent ⊕ (add to the blocked list) and an ⓘ info button. **Save**.
   - **Bedtime:** big title, helper ("Set No Internet Bedtime…"), rows **School nights** (Off), **Weekends** (Off), link card **Set Weekdays and Weekends**, **Save**.
   - **Time Limits:** helper ("how much time your kids spend online every day"), rows **Weekdays** (No Limits), **Weekends** (No Limits), link card **Set Weekdays and Weekends**, **Save**.

## Screens added on 2026-12-08 (third batch)

### Internet Connection → IPv6 tab (M4, light theme)
The IPv6 tab is a **status view**, not the settings form. Card: **Internet Connection Type** (Dynamic IP on the test unit), **IP Address** (`::` while no global address), **Primary DNS**, **Secondary DNS** (empty). Section label **LAN Info**, card: **Address Prefix** (`::`), **IP Address** (the LAN link-local `fe80::…/64`). Then a row **Firewall Rules** ›, then the accent link **Internet Settings**, which opens the IPv6 settings form recorded in the second batch.

Note: the link-local address is derived from the node MAC (EUI-64), so treat it as a MAC: hash or hide it in fixtures and logs.

### IPv4 (older app layout, same fields)
Teal app bar "IPv4", section **WAN**: **Ignore Ping from WAN** toggle (on), **Internet Connection Type** (PPPoE, in accent), **IP Address**, **Subnet Mask** (255.255.255.255 on PPPoE), **Default Gateway**, **Primary DNS**, **Secondary DNS**. Same content as the current IPv4 tab, flat list instead of cards.
