import type { Query, QueryClient } from "@tanstack/react-query";
import { STALE_REFETCH_MS } from "@shared/cadence";

/**
 * The server answers an expired read with the old value marked `stale` and reads the router in the
 * background, so fetch that query once more shortly after. A follow-up that is still stale schedules
 * nothing; the next poll gets its own.
 */
export function revalidateStale(client: () => QueryClient) {
  const waiting = new WeakSet<object>();
  return (data: unknown, query: Query<unknown, unknown, unknown>) => {
    const reply = data as { stale?: unknown; readAt?: unknown } | undefined;
    // Client diagnosis is never served stale-while-revalidate, so a second GET could reach the router.
    if (
      reply?.stale !== true ||
      typeof reply.readAt !== "number" ||
      query.queryKey[1] === "diagnosis"
    )
      return;
    if (waiting.has(query)) return;
    waiting.add(query);
    setTimeout(() => {
      void client()
        .refetchQueries(
          { queryKey: query.queryKey, exact: true, type: "active" },
          { cancelRefetch: false },
        )
        .finally(() => waiting.delete(query));
    }, STALE_REFETCH_MS);
  };
}
