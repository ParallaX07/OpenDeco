import { describe, expect, it } from "vite-plus/test";
import { redact, registerSecrets } from "./log.ts";

describe("redact", () => {
  it("masks a whole secret that contains a MAC-like part", () => {
    registerSecrets({ DECO_PASSWORD: "pw-aa:bb:cc:dd:ee:ff-tail" });
    const out = redact("x pw-aa:bb:cc:dd:ee:ff-tail y");
    expect(out).toBe("x [redacted] y");
  });

  it("masks MAC addresses, colon or dash, any case", () => {
    expect(redact("blocked aa:bb:CC:dd:ee:ff and 02-00-00-00-00-01 ok")).toBe(
      "blocked [mac] and [mac] ok",
    );
    expect(redact({ path: "client_list.[mac=AA-BB-CC-DD-EE-FF].name" })).not.toMatch(/AA-BB/);
    expect(redact("port 20002 and 1.8.2")).toBe("port 20002 and 1.8.2");
  });

  it("masks registered secrets in strings, errors and objects", () => {
    registerSecrets({ DECO_PASSWORD: "hunter2-pass", DECO_EMAIL: "me@example.com" });
    expect(redact("login hunter2-pass failed")).not.toContain("hunter2-pass");
    expect(redact(new Error("bad me@example.com"))).not.toContain("me@example.com");
    expect(redact({ pw: "hunter2-pass" })).toBe('{"pw":"[redacted]"}');
  });

  it("masks a secret with quotes and backslashes inside an object", () => {
    registerSecrets({ DECO_PASSWORD: 'p"a\\ss' });
    const out = redact({ pw: 'p"a\\ss', nested: { again: 'x p"a\\ss y' } });
    expect(out).not.toContain("a\\\\ss");
    expect(out).not.toContain("a\\ss");
    expect(out).toContain("[redacted]");
  });

  it("masks a secret in an Error's cause chain", () => {
    registerSecrets({ SESSION_SECRET: "cause-secret-value" });
    const err = new Error("outer", { cause: new Error("inner cause-secret-value") });
    const out = redact(err);
    expect(out).not.toContain("cause-secret-value");
    expect(out).toContain("cause:");
    expect(redact(new Error("x", { cause: "cause-secret-value" }))).not.toContain(
      "cause-secret-value",
    );
  });

  it("masks a mixed-case email logged lowercased", () => {
    registerSecrets({ DECO_EMAIL: "Mixed.Case@Example.com" });
    expect(redact("user mixed.case@example.com failed")).not.toContain("mixed.case@example.com");
    expect(redact("user Mixed.Case@Example.com failed")).not.toContain("Mixed.Case@Example.com");
  });
});

describe("ONU secrets", () => {
  it("masks the ONU password and the base64 form its login form carries", () => {
    registerSecrets({ ONU_USERNAME: "onu-admin-x", ONU_PASSWORD: "onu-pass-123" });
    const b64 = Buffer.from("onu-pass-123").toString("base64");
    const out = redact({ a: "onu-pass-123", b: b64, c: "onu-admin-x", d: encodeURIComponent(b64) });
    expect(out).not.toContain("onu-pass-123");
    expect(out).not.toContain(b64);
    expect(out).not.toContain(encodeURIComponent(b64));
    expect(out).not.toContain("onu-admin-x");
  });
});
