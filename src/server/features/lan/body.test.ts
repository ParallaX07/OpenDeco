import { describe, expect, it } from "vite-plus/test";
import { isDdnsOffParams } from "../../gate/policy.ts";
import { stripSnapshotSecrets } from "../../gate/snapshotSecrets.ts";
import {
  ddnsOffBody,
  enableBody,
  pfAdd,
  pfAddFromItem,
  pfDelete,
  pfEdit,
  routeAdd,
  routeEdit,
  routeRemove,
} from "./body.ts";

const f = {
  name: "panel-test",
  protocol: "tcp",
  externalPort: "40999",
  internalIp: "192.168.68.120",
  internalPort: "40999",
};

// Bodies exactly as docs/protocol/lan.md gives them.
describe("Port Forwarding bodies", () => {
  it("add: custom service, base64 name, lowercase protocol, string ports", () => {
    expect(pfAdd(f)).toEqual({
      operation: "add",
      params: {
        service_type: "custom",
        service_name: Buffer.from("panel-test").toString("base64"),
        external_port: "40999",
        internal_ip: "192.168.68.120",
        internal_port: "40999",
        protocol: "tcp",
      },
    });
  });

  it("add leaves out external_ip and external_subnet", () => {
    expect(Object.keys(pfAdd(f).params)).not.toContain("external_ip");
    expect(Object.keys(pfAdd(f).params)).not.toContain("external_subnet");
  });

  it("edit: the read item with the changed fields, id and unknown keys kept", () => {
    const item = { port_forwarding_id: "7", service_type: "ftp", future_key: 1, protocol: "tcp" };
    const body = pfEdit(item, { ...f, protocol: "udp" });
    expect(body.operation).toBe("edit");
    expect(body.params).toMatchObject({
      port_forwarding_id: "7",
      service_type: "ftp",
      future_key: 1,
      protocol: "udp",
      external_port: "40999",
    });
  });

  it("delete: one id; the undo of a delete is an add without the id", () => {
    expect(pfDelete("7")).toEqual({ operation: "delete", params: { port_forwarding_id: "7" } });
    expect(pfAddFromItem({ port_forwarding_id: "7", protocol: "tcp" })).toEqual({
      operation: "add",
      params: { protocol: "tcp" },
    });
  });
});

describe("UPNP and SIP ALG bodies", () => {
  it("is {enable} with operation set", () => {
    expect(enableBody(true)).toEqual({ operation: "set", params: { enable: true } });
    expect(enableBody(false)).toEqual({ operation: "set", params: { enable: false } });
  });
});

describe("DDNS", () => {
  it("the only body is the turn-off, with no way to name a provider", () => {
    expect(ddnsOffBody()).toEqual({ operation: "set", params: { ddns_status: false } });
    expect(ddnsOffBody.length).toBe(0);
    expect(isDdnsOffParams(ddnsOffBody().params)).toBe(true);
  });

  it("refuses every other body, TP-Link mode first", () => {
    for (const p of [
      { ddns_status: true, mode: "tp_link", domain_name: "x.tplinkdns.com" },
      { ddns_status: true },
      { ddns_status: false, mode: "tp_link" },
      { mode: "tp_link" },
      {},
      null,
      [],
    ]) {
      expect(isDdnsOffParams(p), JSON.stringify(p)).toBe(false);
    }
  });

  it("a saved snapshot never holds the provider account", () => {
    const read = {
      ddns_enable: true,
      ddns_info: { mode: "no_ip", username: "dXNlcg==", password: "cGFzcw==", domain_name: "a.b" },
    };
    expect(stripSnapshotSecrets(read)).toEqual({
      ddns_enable: true,
      ddns_info: { mode: "no_ip", domain_name: "a.b" },
    });
  });
});

describe("Static Routing bodies", () => {
  const r = {
    name: "Static Route 1",
    ip: "198.51.100.0",
    mask: "255.255.255.0",
    gateway: "192.168.68.2",
  };
  it("add: enable true, plain name, interface lan", () => {
    expect(routeAdd(r)).toEqual({
      operation: "add",
      params: {
        enable: true,
        name: "Static Route 1",
        ip: "198.51.100.0",
        mask: "255.255.255.0",
        gateway: "192.168.68.2",
        interface: "lan",
      },
    });
  });

  it("edit keeps the read item's id and enable; remove takes an id list", () => {
    const body = routeEdit({ id: "3", enable: false, name: "old", gateway: "192.168.68.9" }, r);
    expect(body).toEqual({
      operation: "edit",
      params: { id: "3", enable: false, ...r, interface: "lan" },
    });
    expect(routeRemove("3")).toEqual({
      operation: "remove",
      params: { route_static_id_list: ["3"] },
    });
  });
});
