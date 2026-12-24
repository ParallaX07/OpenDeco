import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

type Tab = "ipv4" | "ipv6";

// Each route mounts its own bar, so remember where the indicator was to slide it from there.
let last: Tab | null = null;

// IPv4 | IPv6, as in the app's Internet Connection screen. Two routes, one bar.
export function InternetTabs({ active }: { active: Tab }) {
  const navigate = useNavigate();
  const [shown, setShown] = useState<Tab>(last ?? active);
  useEffect(() => {
    last = active;
    // Two frames: the indicator has to be painted at the old tab before it can move.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setShown(active));
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);
  return (
    <Tabs
      value={shown}
      onValueChange={(v) =>
        void navigate({ to: v === "ipv4" ? "/more/internet-ipv4" : "/more/internet-ipv6" })
      }
    >
      <TabsList aria-label="Internet protocol" className="w-full md:w-64">
        <TabsTrigger value="ipv4">IPv4</TabsTrigger>
        <TabsTrigger value="ipv6">IPv6</TabsTrigger>
      </TabsList>
    </Tabs>
  );
}
