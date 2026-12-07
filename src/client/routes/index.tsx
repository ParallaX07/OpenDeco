import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { healthSchema } from "@shared/schemas/health";
import { queryKeys } from "@shared/query-keys";

export const Route = createFileRoute("/")({
  component: Home,
});

async function fetchHealth() {
  const res = await fetch("/api/health");
  if (!res.ok) throw new Error(`health ${res.status}`);
  return healthSchema.parse(await res.json());
}

function Home() {
  const { data, isError } = useQuery({ queryKey: queryKeys.health, queryFn: fetchHealth });
  // Reserved status line: same height whether loading, ok or failed.
  const status = isError
    ? "Server unreachable"
    : data
      ? `Server ok · ${data.decoMode} · writes ${data.writes.length ? data.writes.join(", ") : "off"}`
      : "Checking server…";

  return (
    <main className="mx-auto max-w-md px-4 py-8">
      <h1 className="text-2xl font-semibold">Deco Panel</h1>
      <p className="mt-1 text-sm text-ink-muted">
        Unofficial local control panel for TP-Link Deco.
      </p>
      <p className="mt-6 min-h-6 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
        {status}
      </p>
    </main>
  );
}
