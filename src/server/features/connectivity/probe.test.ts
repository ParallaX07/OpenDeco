import { describe, expect, it } from "vite-plus/test";
import { createSystemProbe } from "./probe.ts";

const probeWith = (err: (Error & { code?: unknown }) | null, stderr = "") =>
  createSystemProbe((_f, _a, _o, cb) => cb(err, "", stderr), undefined, "linux");

describe("system ping probe", () => {
  it("a reply is a reply, an exit error is no reply", async () => {
    expect(await probeWith(null).ping("192.0.2.1")).toBe("reply");
    expect(await probeWith(Object.assign(new Error("x"), { code: 1 })).ping("192.0.2.1")).toBe(
      "no_reply",
    );
  });

  it("a missing binary or a denied ICMP send is unavailable, not a dead link", async () => {
    for (const code of ["ENOENT", "EPERM", "EACCES"]) {
      const p = probeWith(Object.assign(new Error("x"), { code }));
      expect(await p.ping("192.0.2.1")).toBe("unavailable");
    }
    const denied = probeWith(
      Object.assign(new Error("x"), { code: 2 }),
      "ping: socket: Operation not permitted",
    );
    expect(await denied.ping("192.0.2.1")).toBe("unavailable");
  });

  it("only an IPv4 literal ever reaches the command", async () => {
    let called = false;
    const p = createSystemProbe(
      (_f, _a, _o, cb) => ((called = true), cb(null, "", "")),
      undefined,
      "linux",
    );
    expect(await p.ping("-f; rm")).toBe("unavailable");
    expect(called).toBe(false);
  });
});
