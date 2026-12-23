// @vitest-environment jsdom
import { QueryCache, QueryClient, QueryObserver } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { STALE_LABEL_GRACE_MS, STALE_REFETCH_MS } from "@shared/cadence";
import { Freshness } from "../components/Freshness";
import { revalidateStale } from "./revalidateStale";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function watch(key: string[], replies: boolean[], refreshing = true) {
  let calls = 0;
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onSuccess: revalidateStale(() => client) }),
  });
  const observer = new QueryObserver(client, {
    queryKey: key,
    queryFn: () => {
      const stale = replies[calls++] ?? false;
      return { readAt: 1, stale, refreshing: stale && refreshing };
    },
  });
  const stop = observer.subscribe(() => {});
  await vi.advanceTimersByTimeAsync(STALE_REFETCH_MS * 3);
  stop();
  return calls;
}

test("a stale reply is fetched once more, and only once", async () => {
  expect(await watch(["a"], [true, true, true])).toBe(2);
  expect(await watch(["b"], [false])).toBe(1);
  expect(await watch(["clients", "diagnosis", "x"], [true])).toBe(1);
});

test("a stale reply with no refresh behind it is not fetched again", async () => {
  expect(await watch(["c"], [true, true], false)).toBe(1);
});

test("with no refresh under way the stale label shows at once", () => {
  render(<Freshness readAt={0} stale />);
  expect(screen.getByText(/last known/)).toBeTruthy();
});

test("the stale label waits for the follow-up", () => {
  const view = render(<Freshness readAt={0} stale refreshing />);
  expect(screen.queryByText(/last known/)).toBeNull();
  act(() => void vi.advanceTimersByTime(STALE_LABEL_GRACE_MS));
  expect(screen.getByText(/last known/)).toBeTruthy();

  view.rerender(<Freshness readAt={0} stale={false} />);
  view.rerender(<Freshness readAt={0} stale refreshing />);
  expect(screen.queryByText(/last known/)).toBeNull();
});
