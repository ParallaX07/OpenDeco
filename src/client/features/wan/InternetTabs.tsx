import { useNavigate } from "@tanstack/react-router";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

// IPv4 | IPv6, as in the app's Internet Connection screen. Two routes, one bar.
export function InternetTabs({ active }: { active: "ipv4" | "ipv6" }) {
  const navigate = useNavigate();
  return (
    <Tabs
      value={active}
      onValueChange={(v) =>
        void navigate({ to: v === "ipv4" ? "/more/internet-ipv4" : "/more/internet-ipv6" })
      }
    >
      <TabsList aria-label="Internet protocol">
        <TabsTrigger value="ipv4">IPv4</TabsTrigger>
        <TabsTrigger value="ipv6">IPv6</TabsTrigger>
      </TabsList>
    </Tabs>
  );
}
