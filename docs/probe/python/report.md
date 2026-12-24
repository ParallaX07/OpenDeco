# Deco probe - 192.168.68.1 - 2026-12-08T00:38:56
Read-only. Close the Deco app on your phone while this runs.

## 0. Discovery (TDP, UDP 20002)
- model: M4R
- role: master
- ssh_access: True
- ssh_port: 20001
- need_account_digest: True
- tps_banner: False

## 1. Ports
- 22: closed
- 80: open
- 443: open
- 20001: open
- 20002: closed
- 30001: closed

## 2. SSH fingerprint (no login)
- port 20001: SSH-2.0-dropbear
  - kex: ecdh-sha2-nistp521, ecdh-sha2-nistp384, ecdh-sha2-nistp256, diffie-hellman-group14-sha256, kexguess2@matt.ucc.asn.au
  - hostkey: ecdsa-sha2-nistp521, ssh-rsa
  - cipher_c2s: aes128-ctr, aes256-ctr
  - mac_c2s: hmac-sha2-256, hmac-sha2-512

## 3. App protocol (TMP over SSH)
- connecting to port 20001 with paramiko (single login attempt)
- login + ALLOC OK (lib=paramiko, host key sha256 <redacted>)
  - 50/141 swept
- 62 opcodes returned data, 1 empty, 78 rejected/absent

## Verdict
- TMP: WORKS. The app's protocol is reachable; parity path is open.
  - IPv6: yes
  - Client list: yes
  - Blocked list: yes
  - Wi-Fi (host+guest): yes
  - Parental controls (HomeCare owners): yes
  - Parental controls (HomeShield/Avira): no
  - QoS / priority: yes
  - DHCP reservations: yes
  - Port forwarding: yes
  - Deco nodes: yes
- luci: not working (not requested).
