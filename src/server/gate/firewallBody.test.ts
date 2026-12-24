import { describe, expect, it } from "vite-plus/test";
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

  it("refuses every other add: UDP, All, a string port, two rules, extra or missing keys", () => {
    expect(add({ ...rule, protocol: "udp" })).toMatch(/refused/);
    expect(add({ ...rule, protocol: "all" })).toMatch(/refused/);
    expect(add({ ...rule, port: "8080" })).toMatch(/refused/);
    expect(add({ ...rule, port: 0 })).toMatch(/refused/);
    expect(add({ ...rule, id: "1" })).toMatch(/refused/);
    expect(add({ ...rule, ip: "192.0.2.1" })).toMatch(/refused/);
    expect(add({ ip: rule.ip, port: 1, protocol: "tcp" })).toMatch(/refused/);
    expect(add(rule, rule)).toMatch(/refused/);
    expect(add()).toMatch(/refused/);
  });

  it("refuses a remove of anything but one id", () => {
    expect(remove()).toMatch(/refused/);
    expect(remove({ id: "" })).toMatch(/refused/);
    expect(remove({ id: "0" }, { id: "1" })).toMatch(/refused/);
    expect(remove(rule)).toMatch(/refused/);
  });
});
