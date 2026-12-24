import { HISTORY_TARGETS, type HistoryResult } from "@shared/schemas/diagnostics";
import { History } from "lucide-react";
import { lazy, Suspense, useState, type ComponentProps } from "react";
import { SubPageBar } from "@/components/PageHeader";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  HISTORY_RANGES,
  TARGET_LABEL,
  formatDateTime,
  formatDuration,
  formatLoss,
  formatMs,
  formatUptime,
  hasMeasurement,
  type HistoryRangeId,
} from "./historyFormat";
import { useEntrance } from "@/lib/useEntrance";
import { cn } from "cn";
import { groupClass, SectionLabel } from "../ipv6/rows";
import { useHistory } from "./useHistory";

function Stat({
  label,
  value,
  testId,
  className,
}: {
  label: string;
  value: string;
  testId?: string;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)} data-testid={testId}>
      <p className="text-[13px] text-ink-muted">{label}</p>
      <p className="text-[32px] leading-[52px] font-[350] tracking-[-0.045em] tabular-nums sm:text-[44px]">
        {value}
      </p>
    </div>
  );
}

function Summary({ data }: { data: HistoryResult }) {
  const s = data.summary;
  return (
    <section aria-label="Summary" className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
        <Stat
          className="col-span-2 sm:col-span-1"
          label="Uptime"
          value={formatUptime(s.uptimePct)}
          testId="hist-uptime"
        />
        <Stat label="Outages" value={String(s.outageCount)} testId="hist-outages" />
        <Stat label="Time offline" value={formatDuration(s.outageMs)} />
      </div>
      <ul className={groupClass}>
        {HISTORY_TARGETS.map((t) => {
          const st = s.targets[t];
          return (
            <li key={t} className="flex min-h-14 items-center justify-between gap-3 px-4 py-2">
              <span className="text-[15px] font-[550]">{TARGET_LABEL[t]}</span>
              <span className="text-right text-[13px] text-ink-muted tabular-nums">
                {st && hasMeasurement(st)
                  ? `${formatMs(st.ms)} avg · ${formatLoss(st.lossPct)} loss`
                  : "not measured"}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// recharts is ~100 KB gzip: each timeline loads after the screen, in a card of
// the same size.
const LazyTargetChart = lazy(() => import("./TargetChart"));

function TargetChart(p: ComponentProps<typeof LazyTargetChart>) {
  return (
    <Suspense fallback={<Skeleton className="h-[222px]" />}>
      <LazyTargetChart {...p} />
    </Suspense>
  );
}

function Legend() {
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
      <span className="flex items-center gap-1.5">
        <span className="h-3 w-4 rounded-sm bg-danger/20" aria-hidden /> Outage
      </span>
      <span className="flex items-center gap-1.5">
        <span
          className="h-3 w-4 rounded-sm bg-[repeating-linear-gradient(45deg,var(--ink-muted)_0_1px,transparent_1px_4px)] opacity-60"
          aria-hidden
        />
        No data
      </span>
    </p>
  );
}

function OutageList({ data }: { data: HistoryResult }) {
  if (!data.outages.length)
    return <p className="text-[13px] text-ink-muted">No outages in this range.</p>;
  const rows = [...data.outages].sort((a, b) => b.start - a.start);
  return (
    <ul className={groupClass}>
      {rows.map((o) => (
        <li key={o.start} className="px-4 py-3" data-testid="hist-outage">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-[15px] font-[550] tabular-nums">{formatDateTime(o.start)}</p>
            <p className="text-[13px] text-ink-muted tabular-nums">
              {o.end === null
                ? `ongoing · ${formatDuration(data.to - o.start)}`
                : formatDuration(o.end - o.start)}
            </p>
          </div>
          <p className="text-[13px] text-ink-muted tabular-nums">
            {o.end === null ? "ongoing" : `to ${formatDateTime(o.end)}`}
          </p>
          <p className="text-[13px] break-words">{o.cause}</p>
        </li>
      ))}
    </ul>
  );
}

function Loading() {
  return (
    <div className="flex flex-col gap-3" aria-busy>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
        <Skeleton className="col-span-2 h-[72px] sm:col-span-1" />
        <Skeleton className="h-[72px]" />
        <Skeleton className="h-[72px]" />
      </div>
      <div>
        {HISTORY_TARGETS.map((t) => (
          <div key={t} className="flex min-h-14 items-center justify-between">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-4 w-32" />
          </div>
        ))}
      </div>
      <Skeleton className="h-[222px]" />
    </div>
  );
}

function Body({ data }: { data: HistoryResult }) {
  const minutes = Math.max(1, Math.round(data.intervalMs / 60_000));
  if (data.summary.samples === 0)
    return (
      <Empty data-testid="hist-empty">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <History />
          </EmptyMedia>
          <EmptyTitle>No samples yet</EmptyTitle>
          <EmptyDescription>One sample every {minutes} min.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  const measured = HISTORY_TARGETS.filter((t) => data.points.some((p) => hasMeasurement(p[t])));
  return (
    <div className="flex flex-col gap-3">
      <Summary data={data} />
      <SectionLabel>Timeline</SectionLabel>
      {measured.length ? (
        <>
          <Legend />
          {measured.map((t) => (
            <TargetChart key={t} target={t} data={data} />
          ))}
        </>
      ) : (
        <p className="text-[13px] text-ink-muted">No latency or loss was measured in this range.</p>
      )}
      <SectionLabel>Outages</SectionLabel>
      <OutageList data={data} />
    </div>
  );
}

export function ConnectionHistoryScreen() {
  const [range, setRange] = useState<HistoryRangeId>("24h");
  const q = useHistory(range);
  const entrance = useEntrance(q.data !== undefined);
  return (
    <div>
      <SubPageBar title="Connection History" />
      <div className="mt-1 flex flex-col gap-3">
        <Tabs value={range} onValueChange={(v) => setRange(v as HistoryRangeId)}>
          <TabsList aria-label="Range" className="w-full">
            {HISTORY_RANGES.map((r) => (
              <TabsTrigger key={r.id} value={r.id}>
                {r.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {q.data ? (
          <div
            className={cn(
              "transition-opacity duration-(--dur-in) ease-out",
              q.isPlaceholderData && "opacity-60",
              entrance,
            )}
          >
            <Body data={q.data} />
          </div>
        ) : q.isError ? (
          <Alert variant="destructive">
            <AlertDescription>Could not load the connection history.</AlertDescription>
          </Alert>
        ) : (
          <Loading />
        )}
      </div>
    </div>
  );
}
