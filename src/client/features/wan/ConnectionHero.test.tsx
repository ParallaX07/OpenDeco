// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { ConnectionHero } from "./ConnectionHero";

afterEach(cleanup);

describe("ConnectionHero", () => {
  it("says the state and the address, or the note in the state's place", () => {
    const { rerender } = render(<ConnectionHero state="offline" address="203.0.113.5" />);
    expect(screen.getByText("Disconnected")).toBeTruthy();
    expect(screen.getByText("203.0.113.5")).toBeTruthy();
    rerender(<ConnectionHero note="IPv6 is off" address={null} />);
    expect(screen.getByText("IPv6 is off")).toBeTruthy();
    expect(screen.getByText("Not set")).toBeTruthy();
    expect(screen.queryByText(/connected/i)).toBeNull();
  });
});
