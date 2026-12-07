import { describe, expect, it } from "vite-plus/test";
import { redact, registerSecrets } from "./log.ts";

describe("redact", () => {
  it("masks registered secrets in strings, errors and objects", () => {
    registerSecrets({ DECO_PASSWORD: "hunter2-pass", DECO_EMAIL: "me@example.com" });
    expect(redact("login hunter2-pass failed")).not.toContain("hunter2-pass");
    expect(redact(new Error("bad me@example.com"))).not.toContain("me@example.com");
    expect(redact({ pw: "hunter2-pass" })).toBe('{"pw":"[redacted]"}');
  });
});
