// @vitest-environment jsdom
import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { STALE_REFETCH_MS } from "@shared/cadence";
import { revalidateStale } from "@/lib/revalidateStale";
import { makeClient } from "@/test/fixtures";
import { ClientDetail } from "./ClientDetail";

// What /api/client-ipv6 answers, one reply a call (the last one repeats); null never answers.
let replies: ({ ips: string[]; refreshing?: boolean } | null)[] = [{ ips: [] }];
beforeEach(() => {
  let calls = 0;
  vi.stubGlobal("fetch", (url: string) => {
    if (!url.includes("/api/client-ipv6")) return new Promise(() => {});
    const reply = replies[Math.min(calls++, replies.length - 1)];
    if (!reply) return new Promise(() => {});
    const { ips, refreshing } = reply;
    return Promise.resolve(
      Response.json({
        readAt: 1,
        stale: !!refreshing,
        refreshing,
        prefix: null,
        clients: [{ mac: "mac-00000012", ips }],
      }),
    );
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  replies = [{ ips: [] }];
});

function show() {
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onSuccess: revalidateStale(() => client) }),
  });
  render(
    <QueryClientProvider client={client}>
      <ClientDetail client={makeClient()} />
    </QueryClientProvider>,
  );
  return () => screen.getByTestId("client-ipv6").textContent;
}

describe("ClientDetail", () => {
  it("shows node and band, MAC, IP, speeds, and the coming rows", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ClientDetail client={makeClient({ isMe: true })} />
      </QueryClientProvider>,
    );
    const text = () => screen.getByTestId("client-detail").textContent ?? "";
    expect(text()).toContain("Deco-Node-2 (5 GHz)");
    expect(text()).not.toContain("MAC-00000012");
    fireEvent.click(screen.getByRole("button", { name: "Show MAC" }));
    expect(screen.getByTestId("client-mac").textContent).toBe("MAC-00000012");
    expect(text()).toContain("192.168.68.100");
    expect(text()).toContain("10 KB/s");
    expect(text()).toContain("Strong");
    expect(screen.getByText("Me")).toBeTruthy();
    expect(screen.getByText("Family Member")).toBeTruthy();
    expect(screen.getAllByText("Coming")).toHaveLength(1);
  });

  it("shows every IPv6 address in full, or n/a, on a line that is there while loading", async () => {
    replies = [null];
    expect(show()()).toBe("IPv6: \u00a0");
    cleanup();
    replies = [{ ips: [] }];
    const none = show();
    await vi.waitFor(() => expect(none()).toBe("IPv6: n/a"));
    cleanup();
    replies = [{ ips: ["2001:db8::4", "fe80::1"] }];
    show();
    expect(await screen.findByText("2001:db8::4")).toBeTruthy();
    expect(screen.getByText("fe80::1")).toBeTruthy();
  });

  it("asks once more after a stale answer that is being re-read", async () => {
    vi.useFakeTimers();
    replies = [{ ips: [], refreshing: true }, { ips: ["2001:db8::9"] }];
    const text = show();
    await act(() => vi.advanceTimersByTimeAsync(STALE_REFETCH_MS * 2));
    expect(text()).toContain("2001:db8::9");
  });
});
