// Shared TanStack Query keys, so client code never retypes them.
export const queryKeys = {
  health: ["health"] as const,
  auth: ["auth"] as const,
  status: ["status"] as const,
  overview: ["overview"] as const,
  clients: ["clients"] as const,
  clientDetail: (mac: string) => ["clients", "detail", mac.toLowerCase()] as const,
  blocked: ["clients", "blocked"] as const,
  reservations: ["clients", "reservations"] as const,
  ipv6: ["ipv6"] as const,
  ipv6Firewall: ["ipv6", "firewall"] as const,
  wifi: ["wifi"] as const,
  wifiPasswords: ["wifi", "passwords"] as const,
  job: (id: number) => ["job", id] as const,
};
