#!/usr/bin/env node
// Deco TS-backend feasibility spike: READ-ONLY.
// Answers: can the planned TypeScript stack (Node + ssh2) do TDP discovery, log in over SSH,
// open the TMP channel, ALLOC and read? Same protocol rules as tools/probe/deco_probe.py
// (ported from t0mer/Atlantis and averagenative/deco-local). Never sends a write: every request
// has an empty-params body. One login attempt; a rejected password is not retried.
//
//   read -rs DECO_PASSWORD && export DECO_PASSWORD
//   DECO_EMAIL=you@x.com node spike.mjs --host 192.168.68.1
//   (add --port N to skip TDP's port, --raw-email to send the email without SHA-1)
// If TDP gets no reply the spike does not log in, unless --port is given.
import { createHash, randomInt } from "node:crypto";
import dgram from "node:dgram";
import { writeFileSync, mkdirSync } from "node:fs";
import { Client } from "ssh2";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) =>
  v.startsWith("--") ? [...a, [v.slice(2), arr[i + 1]?.startsWith("--") || arr[i + 1] === undefined ? true : arr[i + 1]]] : a, []));
const HOST = args.host ?? process.env.DECO_HOST ?? "192.168.68.1";
const EMAIL = process.env.DECO_EMAIL, PASSWORD = process.env.DECO_PASSWORD;
const TDP_PORT = Number(args["tdp-port"] ?? 20002);
const CRC_PLACEHOLDER = 0x5a6b7c8d;
const PT = { PUSH: 2, PUSH_ACK: 3, PULL: 4, PULL_ACK: 5 };
const READS = [[0x400f, "DEVICE_LIST_GET"], [0x4012, "CLIENT_LIST_GET"], [0x4006, "IPV6_GET"],
  [0x4009, "WIRELESS_GET"], [0x4018, "BLOCKED_LIST_GET"], [0x40c0, "IP_RESERVATION_LIST_GET"],
  [0x4029, "OWNER_LIST_GET"], [0x40e1, "HOMECARE_OWNER_LIST_GET"], [0x4278, "AVIRA_FAMILY_CARE_FAMILY_TIME_GET"], [0x4036, "QOS_MODE_GET"], [0x40b0, "PORT_FORWARDING_LIST_GET"]];
const GAP_MS = 400; // ceiling: the firmware rejects bursts (same gap as the Python probe)

// ---- CRC32 (IEEE) ----
const T = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = T[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

// ---- TDP ----
export function tdpRequest(serial) {
  const b = Buffer.alloc(16); b[0] = 2; b.writeUInt16BE(1, 2); b[6] = 0x21; b.writeUInt32BE(serial, 8);
  b.writeUInt32BE(CRC_PLACEHOLDER, 12); b.writeUInt32BE(crc32(b), 12); return b;
}
export function tdpParse(b, serial) {
  if (b.length < 16 || b[0] !== 2 || b.readUInt32BE(8) !== serial) throw new Error("no match");
  const c = Buffer.from(b); c.writeUInt32BE(CRC_PLACEHOLDER, 12);
  if (b.readUInt32BE(12) !== crc32(c)) throw new Error("crc");
  const env = JSON.parse(b.subarray(16, 16 + b.readUInt16BE(4)).toString());
  if (env.error_code) throw new Error(`error_code ${env.error_code}`);
  const r = env.result ?? {}, tpap = r.tpap ?? null;
  return { model: r.device_model, role: r.role, sshAccess: !tpap || !(tpap.pake || tpap.noc),
    port: tpap?.port || r.tmp_port?.[0] || 22, digest: !!r.need_account_digest,
    tps: r.banner_type === 1 || r.ssh_banner_type === 1 };
}
function discover() {
  return new Promise((resolve) => {
    const s = dgram.createSocket("udp4"), serial = randomInt(1 << 28);
    let closed = false;
    const done = (v) => { if (closed) return; closed = true; clearTimeout(t); clearTimeout(retry); s.close(); resolve(v); };
    const t = setTimeout(() => done(null), 6000);
    s.on("message", (m) => { try { done(tdpParse(m, serial)); } catch {} });
    s.send(tdpRequest(serial), TDP_PORT, HOST);
    const retry = setTimeout(() => { if (!closed) s.send(tdpRequest(serial), TDP_PORT, HOST); }, 3000);
  });
}

// ---- TMP framing ----
export function tmp5(payload, seq) {
  const h = Buffer.alloc(16); h[0] = 1; h[1] = 1; h[2] = 5; h.writeUInt16BE(payload.length, 4); h.writeUInt32BE(seq, 8);
  h.writeUInt32BE(CRC_PLACEHOLDER, 12); const f = Buffer.concat([h, payload]); f.writeUInt32BE(crc32(f), 12); return f;
}
export function biz(op, ptype, body, txid, offset = 0) {
  const h = Buffer.alloc(20); h[0] = 1; h[1] = 2; h.writeUInt16BE(op, 2); h[4] = ptype; h.writeUInt16BE(txid, 6);
  h.writeUInt32BE(body.length ? crc32(body) : 0, 8); h.writeUInt32BE(body.length, 12); h.writeUInt32BE(offset, 16);
  return Buffer.concat([h, body]);
}
const parseBiz = (p) => ({ op: p.readUInt16BE(2), ptype: p[4], err: p[5], txid: p.readUInt16BE(6), total: p.readUInt32BE(12), body: p.subarray(20) });

class Tmp {
  constructor(stream) { this.s = stream; this.buf = Buffer.alloc(0); this.waiters = []; this.seq = 1; this.txid = 0; this.pushes = [];
    stream.on("data", (d) => { this.buf = Buffer.concat([this.buf, d]); this.pump(); }); }
  pump() {
    for (;;) {
      if (this.buf.length >= 4 && this.buf[2] === 4) { this.buf = this.buf.subarray(4); this.s.write(Buffer.from([1, 1, 4, 0])); continue; }
      if (this.buf.length >= 4 && this.buf[2] === 2) { this.buf = this.buf.subarray(4); continue; }
      if (this.buf.length < 16) return;
      const len = this.buf.readUInt16BE(4); if (this.buf.length < 16 + len) return;
      const payload = this.buf.subarray(16, 16 + len); this.buf = this.buf.subarray(16 + len);
      this.waiters.shift()?.(payload);
    }
  }
  next(ms = 15000) { return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error("timeout")), ms); this.waiters.push((p) => { clearTimeout(t); res(p); }); }); }
  send(op, ptype, body, tx, off = 0) { this.s.write(tmp5(biz(op, ptype, body, tx, off), this.seq++)); }
  async request(op) {
    const tx = this.txid; this.txid = (this.txid + 1) & 0xffff;
    const body = op === 1 ? Buffer.alloc(0) : Buffer.from(JSON.stringify({ config_version: Date.now() })); // no "params": read
    this.send(op, PT.PUSH, body, tx);
    let data = Buffer.alloc(0);
    for (;;) {
      const raw = await this.next(); if (!raw.length) throw new Error(`NAK 0x${op.toString(16)}`);
      const p = parseBiz(raw);
      if (p.txid !== tx || p.op !== op) { this.pushes.push(p.op); continue; }
      if (p.err) throw Object.assign(new Error(`status ${p.err}`), { code: p.err });
      if (p.ptype === PT.PUSH_ACK) { this.send(op, PT.PULL, Buffer.alloc(0), tx, 0); continue; }
      data = Buffer.concat([data, p.body]);
      if (!p.total || data.length >= p.total) return data;
      this.send(op, PT.PULL, Buffer.alloc(0), tx, data.length);
    }
  }
}

function connect(info) {
  return new Promise((resolve, reject) => {
    const email = EMAIL.trim().toLowerCase();
    const username = info.digest && !args["raw-email"] ? createHash("sha1").update(email).digest("hex") : email;
    const c = new Client(); let hostKey = "";
    c.on("ready", () => c.forwardOut("127.0.0.1", 54321, "127.0.0.1", 20002, (err, stream) => err ? reject(err) : resolve({ c, stream, hostKey })))
     .on("error", reject)
     .connect({ host: HOST, port: info.port, username, password: PASSWORD, readyTimeout: 15000, tryKeyboard: false,
       ident: "JSCH-0.1.54", // TPS banner (info.tps) would need a patched ssh2; reported below
       hostVerifier: (key) => { hostKey = createHash("sha256").update(key).digest("base64"); return true; },
       algorithms: { // modern first, then what the app's JSch 0.1.54 negotiates (Atlantis sshconn)
         serverHostKey: ["ssh-ed25519", "ecdsa-sha2-nistp256", "rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"],
         kex: ["curve25519-sha256", "ecdh-sha2-nistp256", "diffie-hellman-group14-sha256", "diffie-hellman-group14-sha1", "diffie-hellman-group1-sha1"],
         cipher: ["aes128-ctr", "aes256-ctr", "aes128-gcm@openssh.com", "aes128-cbc", "aes256-cbc", "3des-cbc"],
         hmac: ["hmac-sha2-256", "hmac-sha2-512", "hmac-sha1"] } });
  });
}

const redact = (o, k = "") => Array.isArray(o) ? o.map((v) => redact(v, k)) : o && typeof o === "object"
  ? Object.fromEntries(Object.entries(o).map(([kk, v]) => [kk, redact(v, kk)]))
  : typeof o === "string" && /pass|psk|key|secret|token|pin/i.test(k) && o ? `<redacted len=${o.length}>` : o;

async function main() {
  if (!EMAIL || !PASSWORD) { console.error("set DECO_EMAIL and DECO_PASSWORD"); process.exit(2); }
  const out = `spike-out/${new Date().toISOString().replace(/[:.]/g, "-")}`; mkdirSync(out, { recursive: true });
  const report = { node: process.version, host: HOST };
  const tdp = await discover();
  report.tdp = tdp ?? "no reply";
  console.log("TDP:", tdp ?? "no reply");
  if (!tdp && !args.port) {
    report.verdict = "no TDP reply: not logging in (check --host / LAN, or pass --port to override)";
    console.log(report.verdict); return finish(out, report);
  }
  const info = { port: Number(args.port) || tdp?.port || 20001, digest: tdp ? tdp.digest : true, tps: tdp?.tps ?? false };
  if (tdp && !tdp.sshAccess) { report.verdict = "TLS-only Deco: SSH path closed"; return finish(out, report); }
  if (info.tps) console.log("NOTE: Deco wants the TPS banner; stock ssh2 sends SSH-2.0-. Expect a patch to be needed.");
  let conn;
  try { conn = await connect(info); } catch (e) {
    report.connect = `${e.level ?? ""} ${e.message}`.trim();
    report.verdict = /auth/i.test(e.level ?? e.message) ? "login rejected (not retried)" : "SSH failed";
    console.log("connect failed:", report.connect); return finish(out, report);
  }
  report.hostKeySha256 = conn.hostKey;
  const tmp = new Tmp(conn.stream); const results = {};
  try {
    report.allocTokenLen = (await tmp.request(1)).length;
    for (const [op, name] of READS) {
      await new Promise((r) => setTimeout(r, GAP_MS));
      try { const doc = JSON.parse((await tmp.request(op)).toString() || "null");
        results[name] = doc?.error_code ? { error_code: doc.error_code } : "ok";
        writeFileSync(`${out}/${name}.json`, JSON.stringify(redact(doc?.result ?? doc), null, 2));
      } catch (e) { results[name] = { error: e.message }; }
    }
  } catch (e) { report.tmpError = e.message; }
  finally { conn.stream.end(); conn.c.end(); }
  report.reads = results; report.pushesSeen = [...new Set(tmp.pushes)].map((x) => "0x" + x.toString(16));
  const ok = Object.values(results).filter((v) => v === "ok").length;
  report.verdict = ok ? `TS backend FEASIBLE: ${ok}/${READS.length} reads answered` : "TS backend: connected but no reads answered";
  finish(out, report);
}
function finish(out, report) { writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2)); }

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
