import { queryKeys } from "@shared/query-keys";
import { describe, expect, it } from "vite-plus/test";
import { JOB_END_REFRESH_KEYS, SESSION_REFRESH_KEYS } from "./refreshKeys";

describe("refresh keys", () => {
  it("refetches every internet view when a job ends", () => {
    for (const key of [
      queryKeys.ipv4,
      queryKeys.ipv6,
      queryKeys.macClone,
      queryKeys.wanPort,
      queryKeys.iptv,
      queryKeys.wifi,
      queryKeys.dhcp,
      queryKeys.lanIp,
    ]) {
      expect(JOB_END_REFRESH_KEYS).toContain(key);
    }
  });

  it("refetches IPv4 and IPv6 after a session action", () => {
    expect(SESSION_REFRESH_KEYS).toContain(queryKeys.ipv4);
    expect(SESSION_REFRESH_KEYS).toContain(queryKeys.ipv6);
  });
});
