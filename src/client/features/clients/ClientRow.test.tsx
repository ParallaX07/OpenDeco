// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { makeClient } from "@/test/fixtures";
import { ClientRow } from "./ClientRow";

afterEach(cleanup);

// `pick` renders the row without a router.
const pick = { checked: false, disabled: false, toggle: () => {} };
const row = (v6?: { prefix: string | null; ips: string[] }, online = true) => {
  cleanup();
  return render(<ClientRow client={makeClient({ online })} pick={pick} v6={v6} />).container
    .textContent;
};
const prefix = "2001:db8:1:2::1";

describe("ClientRow address line", () => {
  it("has the IPv4 address before IPv6 arrives", () => {
    expect(row({ prefix: null, ips: [] })).toContain("192.168.68.100");
  });

  it("adds the first IPv6 address shortened, with a count of the others", () => {
    const text = row({ prefix, ips: ["2001:db8:1:2:e960:4967:e9c5:6f06", "fe80::1"] });
    expect(text).toContain("192.168.68.100 · …e9c5:6f06 +1");
    // Not part of the row's accessible name.
    expect(screen.getByText(/6f06/).getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps the end of an off-prefix address", () => {
    expect(row({ prefix, ips: ["2001:db8:9:9:e960:4967:e9c5:6f06"] })).toContain(
      "192.168.68.100 · 2001…e9c5:6f06",
    );
  });

  it("is only on online rows that are given addresses", () => {
    expect(row(undefined)).not.toContain("192.168.68.100");
    expect(row({ prefix, ips: ["fe80::1"] }, false)).not.toContain("192.168.68.100");
  });
});
