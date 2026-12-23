import { HISTORY_TARGETS, type HistoryResult } from "@shared/schemas/diagnostics";
import { History, Info } from "lucide-react";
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
import { useHistory } from "./useHistory";

function Stat({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="rounded-2xl bg-surface px-4 py-3" data-testid={testId}>
      <p className="text-[13px] text-ink-muted">{label}</p>
      <p className="mt-0.5 text-xl font-semibold tabular-nums">{value}</p>
    </div>
  );
}

function Summary({ data }: { data: HistoryResult }) {
  const s = data.summary;
  return (
    <section aria-label="Summary" className="flex flex-col gap-2">
      <div className="grid grid-cols-3 gap-2">
        <Stat label="Uptime" value={formatUptime(s.uptimePct)} testId="hist-uptime" />
        <Stat label="Outages" value={String(s.outageCount)} testId="hist-outages" />
        <Stat label="Time offline" value={formatDuration(s.outageMs)} />
      </div>
      <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
        {HISTORY_TARGETS.map((t) => {
          const st = s.targets[t];
          return (
            <li key={t} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="text-[15px]">{TARGET_LABEL[t]}</span>
              <span className="text-sm text-ink-muted tabular-nums">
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
    <Suspense fallback={<Skeleton className="h-[254px] rounded-2xl" />}>
      <LazyTargetChart {...p} />
    </Suspense>
  );
}

function Legend() {
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[12px] text-ink-muted">
      <span className="flex items-center gap-1.5">
        <span className="h-3 w-4 rounded-sm bg-danger/20" aria-hidden /> Outage
      </span>
      <span className="flex items-center gap-1.5">
        <span
          className="h-3 w-4 rounded-sm bg-[repeating-linear-gradient(45deg,var(--ink-muted)_0_1px,transparent_1px_4px)] opacity-60"
          aria-hidden
        />
        No data (the panel was not sampling)
      </span>
    </p>
  );
}

function OutageList({ data }: { data: HistoryResult }) {
  if (!data.outages.length)
    return (
      <p className="rounded-2xl bg-surface px-4 py-3 text-sm text-ink-muted">
        No outages in this range.
      </p>
    );
  const rows = [...data.outages].sort((a, b) => b.start - a.start);
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
      {rows.map((o) => (
        <li key={o.start} className="px-4 py-3" data-testid="hist-outage">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-[15px] font-medium tabular-nums">{formatDateTime(o.start)}</p>
            <p className="text-sm text-ink-muted tabular-nums">
              {o.end === null
                ? `ongoing · ${formatDuration(data.to - o.start)}`
                : formatDuration(o.end - o.start)}
            </p>
          </div>
          <p className="text-sm text-ink-muted tabular-nums">
            {o.end === null ? "ongoing" : `to ${formatDateTime(o.end)}`}
          </p>
          <p className="mt-0.5 text-sm break-words">{o.cause}</p>
        </li>
      ))}
    </ul>
  );
}

function Loading() {
  return (
    <div className="flex flex-col gap-3" aria-busy>
      <div className="grid grid-cols-3 gap-2">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-[66px] rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-[222px] rounded-2xl" />
      <Skeleton className="h-[222px] rounded-2xl" />
    </div>
  );
}

function Body({ data }: { data: HistoryResult }) {
  const minutes = Math.max(1, Math.round(data.intervalMs / 60_000));
  if (data.summary.samples === 0)
    return (
      <Empty className="rounded-2xl bg-surface" data-testid="hist-empty">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <History />
          </EmptyMedia>
          <EmptyTitle>No samples yet</EmptyTitle>
          <EmptyDescription>
            The panel records a sample every {minutes} min. Check back after it has been running for
            a while.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  const measured = HISTORY_TARGETS.filter((t) => data.points.some((p) => hasMeasurement(p[t])));
  return (
    <div className="flex flex-col gap-3">
      <Summary data={data} />
      <h2 className="px-1 text-[13px] font-semibold text-ink-muted">Timeline</h2>
      {measured.length ? (
        measured.map((t) => <TargetChart key={t} target={t} data={data} />)
      ) : (
        <p className="rounded-2xl bg-surface px-4 py-3 text-sm text-ink-muted">
          No latency or loss was measured in this range.
        </p>
      )}
      <Legend />
      <h2 className="px-1 text-[13px] font-semibold text-ink-muted">Outages</h2>
      <OutageList data={data} />
    </div>
  );
}

export function ConnectionHistoryScreen() {
  const [range, setRange] = useState<HistoryRangeId>("24h");
  const q = useHistory(range);
  return (
    <div className="max-w-160">
      <SubPageBar title="Connection History" />
      <div className="mt-1 flex flex-col gap-3">
        <Alert className="rounded-xl border-0 bg-surface-2">
          <Info aria-hidden />
          <AlertDescription>
            Pings from the panel host to the Deco, the ISP gateway and public targets, plus the
            Deco's own status while the panel is in use. Times are in your browser's time zone.
          </AlertDescription>
        </Alert>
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
          <div className={q.isPlaceholderData ? "opacity-60 transition-opacity" : undefined}>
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
