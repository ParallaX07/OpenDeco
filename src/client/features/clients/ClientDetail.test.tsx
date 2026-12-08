// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { makeClient } from "@/test/fixtures";
import { ClientDetail } from "./ClientDetail";

afterEach(cleanup);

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
    for (const l of [
      "Family Member",
      "Device Isolation",
      "Specified Connection",
      "Mesh Technology",
    ]) {
      expect(screen.getByText(l)).toBeTruthy();
    }
    expect(screen.getAllByText("Coming")).toHaveLength(4);
  });
});
