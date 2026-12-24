import dgram from "node:dgram";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { TMP_CRC_PLACEHOLDER, crc32 } from "./frame.ts";
import {
  TdpError,
  buildTdpRequest,
  deriveTdpInfo,
  discover,
  parseTdpReply,
  sshUsername,
} from "./tdp.ts";

const fixture = (rel: string) =>
  JSON.parse(readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8"));
// M5 reply recorded by Atlantis; M4 reply from the feasibility probe (redacted).
const M5 = fixture("tools/probe/fixtures/tdp_m5_atlantis.json");
const M4 = fixture("docs/probe/python/tdp.json").raw;

function reply(result: unknown, serial: number, errorCode = 0): Buffer {
  const body = Buffer.from(JSON.stringify({ error_code: errorCode, result }));
  const b = Buffer.concat([Buffer.alloc(16), body]);
  b[0] = 2;
  b.writeUInt16BE(body.length, 4);
  b.writeUInt32BE(serial, 8);
  b.writeUInt32BE(TMP_CRC_PLACEHOLDER, 12);
  b.writeUInt32BE(crc32(b), 12);
  return b;
}

describe("TDP request", () => {
  it("matches the probe's discovery datagram", () => {
    expect(buildTdpRequest(0x01020304).toString("hex")).toBe("020000010000210001020304ce8218e4");
  });
});

describe("TDP reply", () => {
  it("derives the M5 reply recorded by Atlantis", () => {
    const info = deriveTdpInfo(parseTdpReply(reply(M5, 77), 77));
    expect(info).toMatchObject({
      model: "M5",
      role: "master",
      sshAccess: true,
      port: 20001,
      needAccountDigest: true,
      tpsBanner: false,
    });
  });

  it("derives the test M4 reply: port 20001, digest, no TPS banner, SSH open", () => {
    const info = deriveTdpInfo(parseTdpReply(reply(M4, 5), 5));
    expect(info).toMatchObject({
      model: "M4R",
      role: "master",
      sshAccess: true,
      port: 20001,
      needAccountDigest: true,
      tpsBanner: false,
    });
  });

  it("treats a tpap block with pake or noc as TLS-only and prefers tpap.port", () => {
    expect(deriveTdpInfo({ tpap: { port: 30001, pake: { v: 1 } } })).toMatchObject({
      sshAccess: false,
      port: 30001,
    });
    expect(deriveTdpInfo({ tmp_port: [20001], tpap: { noc: {} } }).sshAccess).toBe(false);
    // a tpap block without pake/noc still allows SSH
    expect(deriveTdpInfo({ tmp_port: [20001], tpap: { port: 20005 } })).toMatchObject({
      sshAccess: true,
      port: 20005,
    });
  });

  it("falls back from tpap.port to tmp_port[0] to 22", () => {
    expect(deriveTdpInfo({ tmp_port: [20001, 5] }).port).toBe(20001);
    expect(deriveTdpInfo({}).port).toBe(22);
  });

  it("wants the TPS banner for banner_type or ssh_banner_type 1", () => {
    expect(deriveTdpInfo({ banner_type: 1 }).tpsBanner).toBe(true);
    expect(deriveTdpInfo({ ssh_banner_type: 1 }).tpsBanner).toBe(true);
    expect(deriveTdpInfo({ banner_type: 0 }).tpsBanner).toBe(false);
  });

  it("rejects a wrong serial, a bad checksum, a short datagram and error_code", () => {
    expect(() => parseTdpReply(reply(M5, 1), 2)).toThrow(TdpError);
    const bad = reply(M5, 1);
    bad[bad.length - 2] ^= 1;
    expect(() => parseTdpReply(bad, 1)).toThrow(/checksum/);
    expect(() => parseTdpReply(Buffer.alloc(4), 1)).toThrow(TdpError);
    expect(() => parseTdpReply(reply(M5, 1, 3), 1)).toThrow(/error_code 3/);
  });
});

describe("sshUsername", () => {
  it("is the SHA-1 hex of the trimmed, lowercased email when digest is on", () => {
    const want = createHash("sha1").update("me@example.com").digest("hex");
    expect(sshUsername("  Me@Example.COM ", true)).toBe(want);
  });
  it("is the lowercased email otherwise", () => {
    expect(sshUsername("  Me@Example.COM ", false)).toBe("me@example.com");
  });
});

describe("discover", () => {
  const sockets: dgram.Socket[] = [];
  afterEach(() => {
    for (const s of sockets.splice(0)) s.close();
  });

  function responder(answerOn: number): Promise<{ port: number; received: () => number }> {
    return new Promise((resolve) => {
      const s = dgram.createSocket("udp4");
      sockets.push(s);
      let received = 0;
      s.on("message", (msg, rinfo) => {
        received++;
        if (received < answerOn) return;
        const serial = msg.readUInt32BE(8);
        s.send(reply({ ...M4, device_model: "STRAY" }, serial + 1), rinfo.port, rinfo.address);
        s.send(reply(M4, serial), rinfo.port, rinfo.address);
      });
      s.bind(0, "127.0.0.1", () => resolve({ port: s.address().port, received: () => received }));
    });
  }

  it("retries once and ignores a stray datagram", async () => {
    const r = await responder(2); // only the retry is answered
    const info = await discover("127.0.0.1", { port: r.port, timeoutMs: 2000, retryAfterMs: 50 });
    expect(info).toMatchObject({ model: "M4R", port: 20001 });
    expect(r.received()).toBe(2);
  });

  it("gives up with null after the timeout, having sent exactly one retry", async () => {
    const r = await responder(99);
    const info = await discover("127.0.0.1", { port: r.port, timeoutMs: 250, retryAfterMs: 50 });
    expect(info).toBeNull();
    expect(r.received()).toBe(2);
  });

  it("ignores a valid-looking reply from an address other than the Deco's", async () => {
    // The Deco is 127.0.0.2; a spoofer on 127.0.0.1 answers first with a good packet.
    const deco = await new Promise<dgram.Socket>((resolve) => {
      const s = dgram.createSocket("udp4");
      sockets.push(s);
      s.bind(0, "127.0.0.2", () => resolve(s));
    });
    const spoofer = dgram.createSocket("udp4");
    sockets.push(spoofer);
    await new Promise<void>((resolve) => spoofer.bind(0, "127.0.0.1", resolve));
    deco.on("message", (msg, rinfo) => {
      const serial = msg.readUInt32BE(8);
      spoofer.send(reply({ ...M4, device_model: "SPOOF" }, serial), rinfo.port, rinfo.address);
      setTimeout(() => deco.send(reply(M4, serial), rinfo.port, rinfo.address), 30);
    });
    const info = await discover("127.0.0.2", {
      port: deco.address().port,
      timeoutMs: 2000,
      retryAfterMs: 1500,
    });
    expect(info?.model).toBe("M4R");
  });
});
