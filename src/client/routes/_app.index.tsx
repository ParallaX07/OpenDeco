import { createFileRoute } from "@tanstack/react-router";
import { TabTitle } from "@/components/PageHeader";
import { Skeleton } from "@/components/ui/skeleton";

export const Route = createFileRoute("/_app/")({ component: Overview });

// Placeholder until the overview feature lands: skeletons sized like the final
// topology card and summary cards (wide topology beside the cards on lg).
function Overview() {
  return (
    <div>
      <TabTitle>Overview</TabTitle>
      <div className="grid gap-3 lg:grid-cols-[2fr_1fr] lg:gap-4" aria-busy="true">
        <Skeleton className="h-72 rounded-2xl" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1 lg:gap-4">
          <Skeleton className="h-28 rounded-2xl" />
          <Skeleton className="h-28 rounded-2xl" />
        </div>
      </div>
      <p className="mt-3 px-1 text-[13px] text-ink-muted">The network overview is coming next.</p>
    </div>
  );
}
