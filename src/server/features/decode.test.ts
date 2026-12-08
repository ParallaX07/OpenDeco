import { describe, expect, it } from "vite-plus/test";
import { decodeText, nodeName } from "./decode.ts";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

describe("decodeText", () => {
  it("decodes base64 client names, including non-ASCII", () => {
    expect(decodeText(b64("Office-PC"))).toBe("Office-PC");
    expect(decodeText(b64("Café ☕"))).toBe("Café ☕");
  });
  it("keeps plain text that is not strict base64 (M4 node room keys)", () => {
    expect(decodeText("bedroom")).toBe("bedroom");
    expect(decodeText("master_bedroom")).toBe("master_bedroom");
  });
  it("keeps plain text that happens to be valid base64 but not UTF-8", () => {
    // "basement" is 8 base64 characters but decodes to non-UTF-8 bytes.
    expect(decodeText("basement")).toBe("basement");
  });
  it("is empty for a missing value", () => {
    expect(decodeText(undefined)).toBe("");
  });
});

describe("nodeName", () => {
  it("turns preset room keys into words", () => {
    expect(nodeName("bedroom")).toBe("Bedroom");
    expect(nodeName("master_bedroom")).toBe("Master Bedroom");
  });
  it("shows a custom base64 nickname as typed", () => {
    expect(nodeName(b64("Deco-Node-1"))).toBe("Deco-Node-1");
    expect(nodeName(b64("upstairs hall"))).toBe("upstairs hall");
  });
});
