import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { ENABLED_GUARDED, GUARDED } from "./denylist.ts";
import { createLivePort, PortRefusedError, type WriteBody } from "./port.ts";
import { mintGateTicket, type GateTicket } from "./ticket.ts";
import { markStateChecked } from "../gate/stateMark.ts";
import { REGISTRY } from "./registry.ts";

const BODY: WriteBody = { operation: "write", params: { enable: false } };

function fakeSession() {
  const reply = async () => ({ error_code: 0, result: { sent: true } });
  return {
    read: vi.fn(async (_opcode: number) => reply()),
    write: vi.fn(async (_opcode: number, _body: Record<string, unknown>, _ticket: GateTicket) =>
      reply(),
    ),
  };
}

const ticket = () => mintGateTicket({ area: "led", jobId: 1 });
const refusal = async (p: Promise<unknown>) =>
  (await p.catch((e: unknown) => e)) as PortRefusedError;

describe("read", () => {
  it("sends registry reads by name and returns the result", async () => {
    const s = fakeSession();
    const port = createLivePort(s);
    expect(await port.read("CLIENT_LIST_GET")).toEqual({ sent: true });
    expect(s.read).toHaveBeenCalledWith(0x4012, undefined);
  });

  it("refuses unknown names and writes", async () => {
    const port = createLivePort(fakeSession());
    expect((await refusal(port.read("FW_UPDATE"))).reason).toBe("unknown_name");
    expect((await refusal(port.read("AUTO_LED_SET"))).reason).toBe("wrong_kind");
  });
});

describe("write", () => {
  it("throws without a gate ticket, whatever else is passed", async () => {
    const s = fakeSession();
    const port = createLivePort(s);
    const unticketed = [
      undefined,
      {},
      { allowUnverified: true },
      { ticket: { area: "led", jobId: 1 }, allowUnverified: true }, // a forged lookalike
    ];
    for (const opts of unticketed) {
      const e = await refusal(port.write("AUTO_LED_SET", BODY, opts as never));
      expect(e).toBeInstanceOf(PortRefusedError);
      expect(e.reason).toBe("no_gate_ticket");
    }
    expect(s.write).not.toHaveBeenCalled();
  });

  it("refuses a write below m4-verified unless allowUnverified", async () => {
    const s = fakeSession();
    const body = { operation: "set" as const, params: { ddns_status: false } };
    const port = createLivePort(s);
    const t = () => mintGateTicket({ area: "ddns", jobId: 1 });
    expect((await refusal(port.write("DDNS_SET", body, { ticket: t() }))).reason).toBe(
      "unverified",
    );
    expect(s.write).not.toHaveBeenCalled();
    await port.write("DDNS_SET", body, { ticket: t(), allowUnverified: true });
    expect(s.write).toHaveBeenCalledWith(0x40d1, body, expect.anything(), {
      existingLinkOnly: undefined,
    });
  });

  it("refuses a ticket minted for another write area", async () => {
    const s = fakeSession();
    const port = createLivePort(s);
    const wrong = mintGateTicket({ area: "wifi", jobId: 1 });
    const e = await refusal(
      port.write("AUTO_LED_SET", BODY, { ticket: wrong, allowUnverified: true }),
    );
    expect(e.reason).toBe("wrong_area");
    expect(s.write).not.toHaveBeenCalled();
  });

  it("refuses guarded writes even with a ticket and allowUnverified", async () => {
    const s = fakeSession();
    const port = createLivePort(s);
    // No real write is guarded-and-not-enabled now (WIRELESS_SET was enabled), so this loop is empty;
    // session.test.ts covers the refusal with a temporary registry entry.
    for (const entry of REGISTRY.filter(
      (e) => e.kind === "write" && GUARDED.has(e.opcode) && !ENABLED_GUARDED.has(e.opcode),
    )) {
      const e = await refusal(
        port.write(entry.name, BODY, {
          ticket: mintGateTicket({ area: entry.area!, jobId: 1 }),
          allowUnverified: true,
        }),
      );
      expect(e.reason, entry.name).toBe("guarded");
    }
    expect(s.write).not.toHaveBeenCalled();
  });

  it("refuses any DDNS_SET body but the off body, even with allowUnverified", async () => {
    const s = fakeSession();
    const port = createLivePort(s);
    const t = mintGateTicket({ area: "ddns", jobId: 1 });
    const bodies = [
      { operation: "set", params: { ddns_status: true, mode: "tp_link" } },
      { operation: "set", params: { ddns_status: true } },
      { operation: "set", params: {} },
      { operation: "set", params: { ddns_status: false, mode: "tp_link" } },
    ];
    for (const body of bodies) {
      const err = await refusal(port.write("DDNS_SET", body, { ticket: t, allowUnverified: true }));
      expect(err.reason).toBe("bad_body");
    }
    expect(s.write).not.toHaveBeenCalled();
    await port.write(
      "DDNS_SET",
      { operation: "set", params: { ddns_status: false } },
      {
        ticket: t,
        allowUnverified: true,
      },
    );
    expect(s.write).toHaveBeenCalledTimes(1);
  });

  it("refuses a body without the operation/params envelope, and reads as writes", async () => {
    const s = fakeSession();
    const port = createLivePort(s);
    const opts = { ticket: ticket(), allowUnverified: true };
    const bad = [{ enable: true }, { operation: "write" }, { operation: "write", params: [] }];
    for (const body of bad) {
      expect((await refusal(port.write("AUTO_LED_SET", body as never, opts))).reason).toBe(
        "bad_body",
      );
    }
    expect((await refusal(port.write("CLIENT_LIST_GET", BODY, opts))).reason).toBe("wrong_kind");
    expect(s.write).not.toHaveBeenCalled();
  });
});

describe("tickets", () => {
  it("are minted only under src/server/gate/ (or in tests and ticket.ts)", () => {
    const root = join(import.meta.dirname, "..");
    const scripts = join(root, "..", "..", "scripts");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith(".ts") && readFileSync(path, "utf8").includes("mintGateTicket")) {
          const rel = (
            path.startsWith(scripts) ? `scripts/${relative(scripts, path)}` : relative(root, path)
          ).replaceAll("\\", "/");
          if (!rel.startsWith("gate/") && !rel.endsWith(".test.ts") && rel !== "deco/ticket.ts") {
            offenders.push(rel);
          }
        }
      }
    };
    walk(root);
    walk(scripts);
    expect(offenders).toEqual([]);
  });
});

describe("per-shape grades at the port", () => {
  it("sends the verified IPV4_SET ping shape and refuses every other shape (entry is m4-verified)", async () => {
    const s = fakeSession();
    const port = createLivePort(s, new Set([0x4005]));
    expect(REGISTRY.find((e) => e.name === "IPV4_SET")!.grade).toBe("m4-verified");
    // As the gate sends it: a fresh ticket marked with the state-checked params.
    const checkedFor = (params: unknown) => {
      const ticket = mintGateTicket({ area: "wan", jobId: 1 });
      markStateChecked(ticket, params);
      return ticket;
    };
    const t = mintGateTicket({ area: "wan", jobId: 1 });
    const ping: WriteBody = { operation: "set", params: { wan: { enable_ping: true } } };
    await port.write("IPV4_SET", ping, { ticket: checkedFor(ping.params) });
    expect(s.write).toHaveBeenCalledTimes(1);
    const weak: WriteBody[] = [
      {
        operation: "set",
        params: { wan: { dial_type: "dynamic_ip", enable_auto_dns: true, mtu_size: 1400 } },
      },
      {
        operation: "set",
        params: {
          wan: {
            dial_type: "static_ip",
            mtu_size: 1480,
            ip_info: {
              ip: "198.51.100.20",
              mask: "255.255.255.0",
              gateway: "198.51.100.1",
              dns1: "1.1.1.1",
            },
          },
        },
      },
    ];
    for (const body of weak) {
      expect((await refusal(port.write("IPV4_SET", body, { ticket: t }))).reason).toBe(
        "unverified",
      );
    }
    expect(s.write).toHaveBeenCalledTimes(1);
    // PPPoE with Manual DNS is verified (jobs 55-57): the port sends it.
    const pppoe: WriteBody = {
      operation: "set",
      params: {
        wan: {
          dial_type: "pppoe",
          enable_auto_dns: false,
          mtu_size: 1480,
          ip_info: { dns1: "1.1.1.1" },
        },
      },
    };
    await port.write("IPV4_SET", pppoe, { ticket: checkedFor(pppoe.params) });
    expect(s.write).toHaveBeenCalledTimes(2);
    await port.write("IPV4_SET", weak[0]!, {
      ticket: checkedFor(weak[0]!.params),
      allowUnverified: true,
    });
    expect(s.write).toHaveBeenCalledTimes(3);
  });

  it("refuses IPV4_SET without the state check's mark, or with one for another body", async () => {
    const s = fakeSession();
    const port = createLivePort(s, new Set([0x4005]));
    const body: WriteBody = { operation: "set", params: { wan: { enable_ping: true } } };
    const other = mintGateTicket({ area: "wan", jobId: 1 });
    markStateChecked(other, { wan: { enable_ping: false } });
    for (const t of [mintGateTicket({ area: "wan", jobId: 1 }), other]) {
      for (const allowUnverified of [false, true]) {
        const e = await refusal(port.write("IPV4_SET", body, { ticket: t, allowUnverified }));
        expect(e.reason).toBe("no_state_check");
      }
    }
    expect(s.write).not.toHaveBeenCalled();
  });
});

describe("acceptUnverifiedShapes at the port (IPV6_SET only)", () => {
  const weak: WriteBody = {
    operation: "set",
    params: { enable_ipv6: true, wan: { dial_type: "bridge" }, lan: {} },
  };
  it("sends an untested IPV6_SET shape only with the flag", async () => {
    const s = fakeSession();
    const port = createLivePort(s, new Set([0x4007]));
    const t = mintGateTicket({ area: "ipv6", jobId: 1 });
    expect((await refusal(port.write("IPV6_SET", weak, { ticket: t }))).reason).toBe("unverified");
    expect(s.write).not.toHaveBeenCalled();
    await port.write("IPV6_SET", weak, { ticket: t, acceptUnverifiedShapes: true });
    expect(s.write).toHaveBeenCalledTimes(1);
  });

  it("never sends an IPV6_SET body outside the app's template, whatever the caller allows", async () => {
    const s = fakeSession();
    const port = createLivePort(s, new Set([0x4007]));
    const t = mintGateTicket({ area: "ipv6", jobId: 1 });
    const outside: WriteBody[] = [
      { operation: "set", params: { enable_ipv6: true, wan: { dial_type: "bridge", x: 1 } } },
      {
        operation: "set",
        params: {
          enable_ipv6: true,
          wan: { dial_type: "pppoev6", enable_share_ipv4: false, user_info: { vpn_server: "a" } },
        },
      },
      {
        operation: "set",
        params: { enable_ipv6: true, wan: { dial_type: "bridge" }, lan: { ip: "x" } },
      },
      // keys the app always sends are missing
      { operation: "set", params: { enable_ipv6: true, wan: { dial_type: "dynamic_ipv6" } } },
      {
        operation: "set",
        params: {
          enable_ipv6: true,
          wan: { dial_type: "pppoev6", get_addr_type: "auto", enable_auto_dns: true },
        },
      },
      // manual DNS without ip_info
      {
        operation: "set",
        params: {
          enable_ipv6: true,
          wan: { dial_type: "dynamic_ipv6", get_addr_type: "auto", enable_auto_dns: false },
        },
      },
      // credentials in plain text, not base64 as the app's adapter writes them
      {
        operation: "set",
        params: {
          enable_ipv6: true,
          wan: {
            dial_type: "pppoev6",
            get_addr_type: "auto",
            enable_auto_dns: true,
            enable_share_ipv4: false,
            user_info: { username: "isp-user", password: "secret!" },
          },
        },
      },
    ];
    for (const body of outside) {
      for (const opts of [{ acceptUnverifiedShapes: true }, { allowUnverified: true }]) {
        const err = await refusal(port.write("IPV6_SET", body, { ticket: t, ...opts }));
        expect(err.reason).toBe("bad_body");
      }
    }
    expect(s.write).not.toHaveBeenCalled();
  });

  it("refuses the flag on any other write, nothing sent", async () => {
    const s = fakeSession();
    const port = createLivePort(s, ENABLED_GUARDED);
    for (const e of REGISTRY.filter((x) => x.kind === "write" && x.name !== "IPV6_SET")) {
      const t = mintGateTicket({ area: e.area ?? "", jobId: 1 });
      const err = await refusal(
        port.write(
          e.name,
          { operation: "set", params: {} },
          {
            ticket: t,
            acceptUnverifiedShapes: true,
          },
        ),
      );
      expect(err).toBeInstanceOf(PortRefusedError);
    }
    expect(s.write).not.toHaveBeenCalled();
  });
});
