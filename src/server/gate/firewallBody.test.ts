import { describe, expect, it } from "vite-plus/test";
import { FIREWALL_PROTOCOLS } from "../../shared/schemas/ipv6.ts";
import { FIREWALL_PROTOCOL_GRADES } from "./firewallBody.ts";
import { weakShapeProblem } from "./shapeGrades.ts";

const rule = { ip: "2001:db8::10", port: 8080, protocol: "tcp", name: "d2Vi" };
const add = (...list: unknown[]) =>
  weakShapeProblem("IPV6_FIREWALL_LIST_ADD", { firewall_list: list });
const remove = (...list: unknown[]) =>
  weakShapeProblem("IPV6_FIREWALL_LIST_REMOVE", { firewall_list: list });

describe("IPv6 firewall bodies", () => {
  it("one whole TCP rule and one id pass", () => {
    expect(add(rule)).toBeNull();
    expect(remove({ id: "0" })).toBeNull();
  });

  it("each protocol passes only once its own add is m4-verified", () => {
    for (const protocol of FIREWALL_PROTOCOLS) {
      const why = add({ ...rule, protocol });
      if (FIREWALL_PROTOCOL_GRADES[protocol] === "m4-verified") expect(why).toBeNull();
      else expect(why).toMatch(/below m4-verified/);
    }
  });

  it("refuses every other add: another protocol, a string port, two rules, extra or missing keys", () => {
    expect(add({ ...rule, protocol: "tcp/udp" })).toMatch(/refused/);
    expect(add({ ...rule, protocol: "TCP" })).toMatch(/refused/);
    expect(add({ ...rule, port: "8080" })).toMatch(/refused/);
    expect(add({ ...rule, port: 0 })).toMatch(/refused/);
    expect(add({ ...rule, id: "1" })).toMatch(/refused/);
    expect(add({ ...rule, ip: "192.0.2.1" })).toMatch(/refused/);
    expect(add({ ip: rule.ip, port: 1, protocol: "tcp" })).toMatch(/refused/);
    expect(add(rule, rule)).toMatch(/refused/);
    expect(add()).toMatch(/refused/);
  });

  it("a modify is one whole rule with its id; anything else is refused", () => {
    const modify = (...list: unknown[]) =>
      weakShapeProblem("IPV6_FIREWALL_LIST_MODIFY", { firewall_list: list });
    expect(modify({ ...rule, id: "0" })).toBeNull();
    expect(modify(rule)).toMatch(/refused/);
    expect(modify({ id: "0", port: 1 })).toMatch(/refused/);
    expect(modify({ ...rule, id: "" })).toMatch(/refused/);
    expect(modify({ ...rule, id: "0" }, { ...rule, id: "1" })).toMatch(/refused/);
  });

  it("refuses a remove of anything but one id", () => {
    expect(remove()).toMatch(/refused/);
    expect(remove({ id: "" })).toMatch(/refused/);
    expect(remove({ id: "0" }, { id: "1" })).toMatch(/refused/);
    expect(remove(rule)).toMatch(/refused/);
  });
});
