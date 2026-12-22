import { readFileSync, readdirSync } from "node:fs";
import { isIPv6 } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { ID_PLACEHOLDER_PREFIX, MASKED, Redactor } from "../../../scripts/fixtures/redact.ts";
import { FIXTURES_DIR, loadFixtures } from "./fake/fixtures.ts";
import { EXPECTED_FIRMWARE, REGISTRY } from "./registry.ts";

// The fixtures are committed, so they must hold nothing personal: this suite
// fails on a raw MAC, id, public IP, secret or e-mail address.

const files = readdirSync(FIXTURES_DIR)
  .filter((f) => f.endsWith(".json"))
  .toSorted();
const text = (file: string) => readFileSync(join(FIXTURES_DIR, file), "utf8");

// Every [key path, value] pair of a JSON document.
function walk(value: unknown, path: string[] = []): [string[], unknown][] {
  if (Array.isArray(value)) return value.flatMap((v) => walk(v, path));
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => walk(v, [...path, k]));
  }
  return [[path, value]];
}

describe("fixtures: coverage", () => {
  it("has one file per registered read, the TDP reply, and nothing else", () => {
    // `inferred` reads (live:sweep) have no recorded reply yet: one is added when a read is
    // answered on our M4 and graded m4-read. An `absent` one (status 12) has none.
    const want = REGISTRY.filter(
      (e) => e.kind === "read" && e.grade !== "inferred" && e.grade !== "absent",
    ).map((e) => `0x${e.opcode.toString(16).padStart(4, "0")}_${e.name}.json`);
    expect(files).toEqual([...want, "tdp.json"].toSorted());
  });

  it("is the M4 on the firmware the grades are tied to", () => {
    const { reads, tdp } = loadFixtures();
    const list = (reads.get(0x400f) as { device_list: { software_ver: string }[] }).device_list;
    expect(list).toHaveLength(2);
    for (const device of list) expect(device.software_ver).toBe(EXPECTED_FIRMWARE);
    expect(tdp).toMatchObject({ device_model: "M4R", need_account_digest: true });
  });
});

describe("fixtures: nothing personal", () => {
  it("holds no MAC address in any separator form", () => {
    for (const file of files) {
      expect(text(file), file).not.toMatch(/\b[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}\b/i);
      expect(text(file), file).not.toMatch(/"[0-9a-f]{12}"/i);
    }
  });

  it("holds no 32 or 40 hex id except sequential DEC0DE placeholders", () => {
    for (const file of files) {
      for (const [, value] of walk(JSON.parse(text(file)))) {
        if (typeof value === "string" && /^[0-9a-f]{32}$|^[0-9a-f]{40}$/i.test(value)) {
          expect(value, file).toMatch(new RegExp(`^${ID_PLACEHOLDER_PREFIX}0*[1-9]\\d*$`, "i"));
        }
      }
    }
  });

  it("numbers every placeholder sequentially: no hash-derived value survives", () => {
    const all = files.map(text).join("\n");
    const contiguous = (found: string[], what: string) => {
      const nums = [...new Set(found.map(Number))].toSorted((a, b) => a - b);
      expect(nums.length, what).toBeGreaterThan(0);
      expect(nums, what).toEqual(nums.map((_, i) => i + 1));
    };
    // Every MAC- token is MAC-<8 decimal digits>, numbered 1..N with no gap.
    const macs = all.match(/MAC-[0-9a-zA-Z]+/g) ?? [];
    for (const m of macs) expect(m).toMatch(/^MAC-\d{8}$/);
    contiguous(
      macs.map((m) => m.slice(4)),
      "MAC",
    );
    // Ids: one shared counter across lengths.
    const ids = (all.match(/"(?:[0-9a-f]{32}|[0-9a-f]{40})"/gi) ?? []).map((m) => m.slice(7, -1));
    for (const id of ids) expect(id).toMatch(/^0*[1-9]\d*$/);
    contiguous(ids, "id");
    // Public IPv4 placeholders and probe tokens.
    contiguous(all.match(/203\.0\.113\.\d+/g)?.map((m) => m.slice(10)) ?? ["1"], "ipv4");
    const tokens = all.match(/<id[^>]*>/g) ?? [];
    for (const t of tokens) expect(t).toMatch(/^<id-\d+>$/);
  });

  it("holds only LAN, netmask or documentation IP addresses", () => {
    const allowed =
      /^(?:192\.168\.68\.\d+|255\.\d+\.\d+\.\d+|0\.0\.0\.0|203\.0\.113\.\d+|198\.51\.100\.\d+|192\.0\.2\.\d+)$/;
    for (const file of files) {
      for (const ip of text(file).match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) ?? []) {
        expect(ip, `${file}: ${ip}`).toMatch(allowed);
      }
      for (const [, value] of walk(JSON.parse(text(file)))) {
        if (typeof value === "string" && isIPv6(value)) {
          expect(value.toLowerCase(), file).toMatch(/^2001:db8:|^::1?$/);
        }
      }
    }
  });

  it("masks every value under a password, key, token or pin key", () => {
    for (const file of files) {
      for (const [path, value] of walk(JSON.parse(text(file)))) {
        if (
          path.some((k) => /pass|psk|key|secret|token|pin/i.test(k)) &&
          typeof value === "string"
        ) {
          expect([MASKED, ""], `${file}: ${path.join(".")}`).toContain(value);
        }
      }
    }
  });

  it("holds no e-mail address, and every name is a generic one", () => {
    const nameKey = /(?<!b)ssid|name|nickname|hostname|email|owner|description/i;
    for (const file of files) {
      expect(text(file), file).not.toMatch(/@/);
      for (const [path, value] of walk(JSON.parse(text(file)))) {
        const key = path[path.length - 1] ?? "";
        if (
          nameKey.test(key) &&
          typeof value === "string" &&
          value !== "" &&
          !/^<id-\d+>$/.test(value)
        ) {
          // M4 node nicknames are plain preset room keys, not typed text
          if (/nickname/i.test(key) && /^[a-z]+(?:_[a-z]+)*$/.test(value)) continue;
          // usernames travel plain, typed text as base64
          const decoded = /user|email/i.test(key)
            ? value
            : Buffer.from(value, "base64").toString("utf8");
          expect(decoded, `${file}: ${path.join(".")}`).toMatch(
            /^(?:Deco-(?:Main|Guest|IoT|Home|Node-\d+)|Device-\d+|user-\d+)$/,
          );
        }
      }
    }
  });

  it("is already redacted: running the redactor again changes nothing", () => {
    const redactor = new Redactor();
    for (const file of files) {
      const doc: unknown = JSON.parse(text(file));
      expect(redactor.redact(doc), file).toEqual(doc);
    }
  });
});

describe("the redactor", () => {
  const raw = {
    device_id: "DEC0DE00A1B2C3D4E5F60718293A4B5C6D7E8F90",
    oem_id: "a1855f78fa65ee53d1c1bf01f5aa253c",
    mac: "AA:BB:CC:11:22:33",
    bssid_5g: "aa-bb-cc-11-22-34",
    other: "aabbcc112235",
    ip: "192.168.68.7",
    wan: { ip: "49.12.7.99", dns1: "8.8.8.8", gateway: "10.1.2.3", mask: "255.255.255.0" },
    v6: "2a00:1450:4001:81b::200e",
    text: "link aa:bb:cc:11:22:36 via 49.12.7.99",
    name: Buffer.from("Alice's iPhone").toString("base64"),
    nickname: Buffer.from("Living room").toString("base64"),
    host: { ssid: Buffer.from("HomeNet").toString("base64"), password: "hunter2hunter2" },
    guest: { ssid: Buffer.from("HomeNet Guest").toString("base64") },
    wifi_psk: "abcdefgh",
    token: "t0k3n",
    username: "alice@example.com",
    software_ver: "1.8.2 Build 20251027 Rel. 36869",
    list: [{ name: Buffer.from("Alice's iPhone").toString("base64") }],
    empty: { password: "", name: "" },
    n: 5,
  };
  const out = new Redactor().redact(raw) as typeof raw;
  const json = JSON.stringify(out);

  it("keeps a node's preset room key, which is not typed text", () => {
    const node = new Redactor().redact({ nickname: "master_bedroom" }) as { nickname: string };
    expect(node.nickname).toBe("master_bedroom");
  });

  it("leaves no raw identifier behind", () => {
    for (const leak of [
      "DEC0DE00",
      "a1855f78",
      "AA:BB",
      "aa-bb",
      "aabbcc",
      "49.12.7.99",
      "8.8.8.8",
      "10.1.2.3",
      "2a00:",
      "hunter2",
      "abcdefgh",
      "t0k3n",
      "alice",
      "Alice",
      "HomeNet",
      "Living",
    ]) {
      expect(json).not.toContain(leak);
      expect(json).not.toContain(Buffer.from(leak).toString("base64"));
    }
  });

  it("keeps shapes: id length and case, LAN ip, netmask, firmware, numbers, empties", () => {
    expect(out.device_id).toBe("DEC0DE0000000000000000000000000000000001");
    expect(out.oem_id).toBe("dec0de00000000000000000000000002");
    expect(out.ip).toBe("192.168.68.7");
    expect(out.wan.mask).toBe("255.255.255.0");
    expect(out.wan.ip).toMatch(/^203\.0\.113\.\d+$/);
    expect(out.v6).toMatch(/^2001:db8::/);
    expect(out.software_ver).toBe(raw.software_ver);
    expect(out.n).toBe(5);
    expect(out.empty).toEqual({ password: "", name: "" });
    expect(out.host.password).toBe(MASKED);
    expect(out.wifi_psk).toBe(MASKED);
    expect(out.mac).toBe("MAC-00000001");
    expect(out.bssid_5g).toBe("MAC-00000002");
    expect(out.other).toBe("MAC-00000003");
    expect(out.text).toMatch(/^link MAC-00000004 via 203\.0\.113\.1$/);
  });

  it("maps the same value to the same placeholder, and tells the networks apart", () => {
    expect(out.name).toBe(out.list[0]!.name);
    expect(Buffer.from(out.name, "base64").toString()).toMatch(/^Device-\d+$/);
    expect(Buffer.from(out.host.ssid, "base64").toString()).toBe("Deco-Main");
    expect(Buffer.from(out.guest.ssid, "base64").toString()).toBe("Deco-Guest");
    expect(new Redactor().redact(raw)).toEqual(out); // deterministic
    expect(new Redactor().redact(out)).toEqual(out); // idempotent
  });

  it("renumbers old hash-style placeholders, keeping equal inputs equal", () => {
    const old = {
      a: "MAC-fd0a44f1",
      list: [{ mac: "MAC-6935db0e" }, { mac: "MAC-fd0a44f1" }],
      id: "DEC0DE0514ADDC8F5334227156ABFD01B8335418",
      probe: "<id 1a2b3c4d>",
    };
    expect(new Redactor().redact(old)).toEqual({
      a: "MAC-00000001",
      list: [{ mac: "MAC-00000002" }, { mac: "MAC-00000001" }],
      id: "DEC0DE0000000000000000000000000000000001",
      probe: "<id-1>",
    });
  });
});
