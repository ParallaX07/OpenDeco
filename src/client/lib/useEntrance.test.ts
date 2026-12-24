// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { ENTRANCE_MS, useEntrance } from "./useEntrance";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const setup = (initial: boolean) =>
  renderHook(({ ready }) => useEntrance(ready), { initialProps: { ready: initial } });
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("useEntrance", () => {
  it("plays once from skeleton to data and never again", () => {
    const h = setup(false);
    expect(h.result.current).toBeUndefined();
    h.rerender({ ready: true });
    expect(h.result.current).toBe("settle-children");
    wait(ENTRANCE_MS - 1);
    h.rerender({ ready: true });
    expect(h.result.current).toBe("settle-children");
    wait(1);
    expect(h.result.current).toBeUndefined();
    h.rerender({ ready: false });
    h.rerender({ ready: true });
    expect(h.result.current).toBeUndefined();
  });

  it("does nothing when the data was cached at mount", () => {
    const h = setup(true);
    expect(h.result.current).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears its timer on unmount", () => {
    const h = setup(false);
    h.rerender({ ready: true });
    expect(vi.getTimerCount()).toBe(1);
    h.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
