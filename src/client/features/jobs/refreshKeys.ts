import { queryKeys } from "@shared/query-keys";

// The data views refetched when a write job ends: the server drops its cached
// router reads then, and any of these may show what the write changed.
export const JOB_END_REFRESH_KEYS = [
  queryKeys.status,
  queryKeys.overview,
  queryKeys.clients,
  queryKeys.ipv4,
  queryKeys.ipv6,
  queryKeys.macClone,
  queryKeys.wanPort,
  queryKeys.iptv,
  queryKeys.portForwarding,
  queryKeys.upnp,
  queryKeys.sipAlg,
  queryKeys.ddns,
  queryKeys.staticRoutes,
  queryKeys.dhcp,
  queryKeys.lanIp,
  queryKeys.wifi,
  queryKeys.nodes,
  queryKeys.led,
  queryKeys.rebootSchedule,
  queryKeys.optimization,
  queryKeys.qos,
  // Refetched only while the screen is open, from the server's cache unless the switch moved.
  queryKeys.report,
] as const;

// The data views refetched after a session action (release, resume, unlock):
// they may have been served stale while the session was unusable.
export const SESSION_REFRESH_KEYS = [
  queryKeys.status,
  queryKeys.overview,
  queryKeys.clients,
  queryKeys.ipv4,
  queryKeys.ipv6,
] as const;
