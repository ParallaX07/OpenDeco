import { FIREWALL_PROTOCOLS, type FirewallProtocol, type FirewallView } from "@shared/schemas/ipv6";

// The app's Service Type presets in its order, plus HTTPS and SSH. Only a shortcut to fill
// the form: the type is derived from port and protocol, never stored or sent.
export const SERVICE_PRESETS: readonly {
  name: string;
  port: number;
  protocol: FirewallProtocol;
}[] = [
  { name: "DNS", port: 53, protocol: "all" },
  { name: "FTP", port: 21, protocol: "tcp" },
  { name: "GOPHER", port: 70, protocol: "tcp" },
  { name: "HTTP", port: 80, protocol: "tcp" },
  { name: "HTTPS", port: 443, protocol: "tcp" },
  { name: "NNTP", port: 119, protocol: "tcp" },
  { name: "POP3", port: 110, protocol: "tcp" },
  { name: "SMTP", port: 25, protocol: "tcp" },
  { name: "SOCK", port: 1080, protocol: "all" },
  { name: "SSH", port: 22, protocol: "tcp" },
  { name: "TELNET", port: 23, protocol: "tcp" },
];

export const CUSTOM_SERVICE = "Custom";

// Compact ("All") for rows and controls, "TCP and UDP" for sentences.
export function protocolLabel(protocol: string, style: "short" | "sentence" = "short"): string {
  if (protocol !== "all") return protocol.toUpperCase();
  return style === "short" ? "All" : "TCP and UDP";
}

// Only a rule the form can hold: one plain port and a protocol the panel sends.
export const editableRule = (r: FirewallView["rules"][number]): boolean =>
  typeof r.port === "number" && FIREWALL_PROTOCOLS.some((x) => x === r.protocol);
