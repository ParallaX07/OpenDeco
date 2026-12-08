// Shared TanStack Query keys, so client code never retypes them.
export const queryKeys = {
  health: ["health"] as const,
  auth: ["auth"] as const,
  status: ["status"] as const,
  overview: ["overview"] as const,
  clients: ["clients"] as const,
  job: (id: number) => ["job", id] as const,
};
