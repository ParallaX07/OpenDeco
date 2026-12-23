// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { StaticRoutingScreen } from "./StaticRoutingScreen";

const add = vi.fn();
const idle = { mutate: vi.fn(), isPending: false };
vi.mock("./useLan", () => ({
  useStaticRoutes: () => ({
    data: { maxCount: 8, lan: null, system: null, routes: [] },
  }),
  useAddRoute: () => ({ mutate: add, isPending: false }),
  useEditRoute: () => idle,
  useRemoveRoute: () => idle,
}));
vi.mock("@/features/wan/AdvancedScreens", () => ({
  Shell: (p: { children: (writesOn: boolean) => React.ReactNode }) => p.children(true),
}));

afterEach(() => {
  cleanup();
  add.mockClear();
});

async function submit(ip: string) {
  render(<StaticRoutingScreen />);
  fireEvent.click(screen.getByRole("button", { name: /Add/ }));
  const values = { Name: "Lab", "Destination network": ip, "Subnet mask": "255.255.255.0" };
  for (const [label, value] of Object.entries({ ...values, Gateway: "192.168.68.2" })) {
    fireEvent.change(await screen.findByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
}

describe("StaticRoutingScreen", () => {
  it("saves a private destination without asking", async () => {
    await submit("10.1.2.0");
    await vi.waitFor(() => expect(add).toHaveBeenCalled());
    expect(screen.queryByText("Route internet addresses?")).toBeNull();
  });

  it("asks for the word before saving a public destination", async () => {
    await submit("198.51.100.0");
    const word = await screen.findByLabelText(/to confirm/);
    expect(document.body.textContent).toContain(
      "Traffic to 198.51.100.0 / 255.255.255.0 will go through 192.168.68.2.",
    );
    expect(add).not.toHaveBeenCalled();
    fireEvent.change(word, { target: { value: "routes" } });
    fireEvent.click(screen.getByRole("button", { name: "Save route" }));
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({ ip: "198.51.100.0", confirm: "routes" }),
    );
  });
});
