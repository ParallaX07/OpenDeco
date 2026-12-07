import { describe, expect, it } from "vite-plus/test";
import { redact, registerSecrets } from "./log.ts";

describe("redact", () => {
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
