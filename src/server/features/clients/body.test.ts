import { describe, expect, it } from "vite-plus/test";
import { ipv4ToInt, intToIpv4 } from "../../../shared/ipv4.ts";
import { macKey, parseMac } from "../../../shared/mac.ts";
import { loadFixtures } from "../../deco/fake/fixtures.ts";
import type { Gate, WriteSpec } from "../../gate/jobs.ts";
import { setClientType } from "./actions.ts";
import {
  buildBlock,
  buildDeviceType,
  buildRename,
  buildReservationAdd,
  buildReservationEdit,
  buildReservationRemove,
  buildUnblock,
} from "./body.ts";

const fx = loadFixtures();
const NOBODY_HOST = () => ({ macs: new Set<string>(), ips: new Set(["192.168.68.2"]) });
const clients = (fx.reads.get(0x4012) as any).client_list as any[];
const blocked = (fx.reads.get(0x4018) as any).client_list as any[];
const resv = (fx.reads.get(0x40c0) as any).reservation_list as any[];

describe("body shapes against the M4 fixtures", () => {
  it("rename: the sparse entry, echoed keys from the read, flag set, no owner_id", () => {
    const e = clients[2];
    expect(buildRename(e, "TmV3")).toEqual({
      operation: "set",
      params: {
        client_list: [
          {
            mac: e.mac,
            name: "TmV3",
            user_set_name_type: true,
            client_type: "phone",
            enable_priority: false,
            remain_time: 0,
            space_id: "1",
          },
        ],
      },
    });
  });

  it("rename leaves out echoed keys the read lacks", () => {
    const body = buildRename({ mac: "AA-BB-CC-DD-EE-FF", name: "eA==" }, "eQ==");
    expect(body.params).toEqual({
      client_list: [{ mac: "AA-BB-CC-DD-EE-FF", name: "eQ==", user_set_name_type: true }],
    });
  });

  it("device type: the rename entry with the new type and the name as read (inferred)", () => {
    const e = clients[0];
    const item = (buildDeviceType(e, "tv").params as any).client_list[0];
    expect(item).toMatchObject({ mac: e.mac, name: e.name, client_type: "tv" });
    expect(item).not.toHaveProperty("owner_id");
  });

  it("block: {mac, name, client_type} as listed", () => {
    expect(buildBlock(clients[2])).toEqual({
      operation: "block",
      params: {
        client_list: [{ mac: clients[2].mac, name: clients[2].name, client_type: "phone" }],
      },
    });
    expect(buildBlock(blocked[0]).params).toEqual({ client_list: [blocked[0]] });
  });

  it("unblock sends bare MACs; reservations use add/edit/remove with their shapes", () => {
    expect(buildUnblock(blocked[0].mac)).toEqual({
      operation: "unblock",
      params: { client_list: [blocked[0].mac] },
    });
    expect(buildReservationAdd("02-00-00-00-00-01", "192.168.68.240")).toEqual({
      operation: "add",
      params: { reservation_list: [{ mac: "02-00-00-00-00-01", ip: "192.168.68.240" }] },
    });
    expect(buildReservationEdit(resv[0], { mac: resv[0].mac, ip: "192.168.68.111" })).toEqual({
      operation: "edit",
      params: {
        original_mac: resv[0].mac,
        original_ip: resv[0].ip,
        mac: resv[0].mac,
        ip: "192.168.68.111",
      },
    });
    expect(buildReservationRemove(resv[1].mac)).toEqual({
      operation: "remove",
      params: { reservation_list: [resv[1].mac] },
    });
  });
});

describe("MAC and IPv4 helpers", () => {
  it("normalises to uppercase with dashes from any separator and case", () => {
    for (const m of ["aa:bb:cc:dd:ee:ff", "AA-BB-CC-DD-EE-FF", "aabb.ccdd.eeff", "aabbccddeeff"]) {
      expect(parseMac(m)).toBe("AA-BB-CC-DD-EE-FF");
    }
    expect(parseMac("02:00:00:00:00:01")).toBe("02-00-00-00-00-01");
    expect(parseMac("aa:bb:cc")).toBeNull();
    expect(parseMac("gg:bb:cc:dd:ee:ff")).toBeNull();
  });
  it("compares MACs across separators and case", () => {
    expect(macKey("AA-BB-CC-DD-EE-FF")).toBe(macKey("aa:bb:cc:dd:ee:ff"));
  });
  it("parses dotted quads strictly", () => {
    expect(intToIpv4(ipv4ToInt("192.168.68.5")!)).toBe("192.168.68.5");
    for (const bad of ["192.168.68", "256.1.1.1", "a.b.c.d", "1.2.3.4.5"]) {
      expect(ipv4ToInt(bad)).toBeNull();
    }
  });
});

describe("device type through the service", () => {
  const reads = {
    get: async (name: string) => ({
      value: structuredClone(
        fx.reads.get(
          (
            {
              CLIENT_LIST_GET: 0x4012,
              BLOCKED_LIST_GET: 0x4018,
              IP_RESERVATION_LIST_GET: 0x40c0,
              DEVICE_LIST_GET: 0x400f,
              IPV4_GET: 0x4004,
              LAN_IP_GET: 0x4211,
              DHCP_GET: 0x4213,
              BANDWIDTH_GET: 0x4219,
            } as Record<string, number>
          )[name]!,
        ),
      ),
      readAt: 1,
      stale: false,
    }),
    peek: () => null,
    invalidate: () => {},
  };
  const specs: WriteSpec[] = [];
  const gate: Pick<Gate, "submit"> = {
    submit: (spec) => {
      specs.push(spec);
      return { jobId: 1, finished: Promise.resolve({} as never) };
    },
  };

  it("is refused unless the verified-shapes switch is on", async () => {
    const r = await setClientType(
      { reads, gate, db: undefined as never, host: NOBODY_HOST },
      { requesterIp: "127.0.0.1" },
      { mac: "MAC-00000010", type: "tv" },
    );
    expect(r).toMatchObject({ ok: false, reason: "unverified_shape" });
    expect(specs).toEqual([]);
  });

  it("builds the gate spec with the switch on, with a restore to the old type", async () => {
    const r = await setClientType(
      { reads, gate, db: undefined as never, host: NOBODY_HOST, verifiedShapes: true },
      { requesterIp: "127.0.0.1" },
      { mac: "MAC-00000010", type: "tv" },
    );
    expect(r.ok).toBe(true);
    const spec = specs[0]!;
    expect(spec).toMatchObject({
      write: "CLIENT_LIST_SET",
      paths: expect.arrayContaining([
        "client_list.[mac=MAC-00000010].client_type",
        "client_list.[mac=MAC-00000010].name",
      ]),
    });
    const restore = spec.restore!({ client_list: clients }) as any;
    expect(restore.params.client_list[0]).toMatchObject({
      mac: "MAC-00000010",
      client_type: "phone",
    });
  });
});
