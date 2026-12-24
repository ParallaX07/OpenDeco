import { describe, expect, it } from "vite-plus/test";
import { Route } from "@/routes/_app.more.$item";

const load = (item: string) =>
  (Route.options.beforeLoad as (o: { params: { item: string } }) => void)({ params: { item } });

describe("old NAT Forwarding URL", () => {
  it("lands on Advanced", () => {
    expect(() => load("nat-forwarding")).toThrow(
      expect.objectContaining({
        options: expect.objectContaining({ params: { item: "advanced" }, replace: true }),
      }),
    );
    expect(() => load("advanced")).not.toThrow();
  });
});
