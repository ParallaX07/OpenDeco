import {
  HISTORY_TARGETS,
  type HistoryResult,
  type HistoryTarget,
} from "@shared/schemas/diagnostics";
import { History, Info } from "lucide-react";
import { useId, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  XAxis,
  YAxis,
} from "recharts";
import { SubPageBar } from "@/components/PageHeader";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatClock, formatDate } from "@/lib/format";
import {
  HISTORY_RANGES,
  formatDuration,
  formatLoss,
  formatMs,
  formatUptime,
  gapBands,
  hasMeasurement,
  outageBands,
  type HistoryRangeId,
} from "./historyFormat";
import { useHistory } from "./useHistory";

const TARGET_LABEL: Record<HistoryTarget, string> = {
  deco: "Deco",
  gateway: "ISP gateway",
  dns: "DNS",
  v4: "Internet (IPv4)",
  v6: "Internet (IPv6)",
};

// "21 Dec 2026, 14:05", in the browser's time zone.
const formatDateTime = (ms: number) => `${formatDate(ms)}, ${formatClock(ms)}`;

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

function TargetChart({ target, data }: { target: HistoryTarget; data: HistoryResult }) {
  const pid = useId().replace(/\W/g, "");
  const rows = useMemo(
    () =>
      data.points.map((p) => ({
        ts: p.ts,
        ms: p[target].ms,
        loss: p[target].lossPct,
      })),
    [data.points, target],
  );
  const outages = outageBands(data.outages, data.from, data.to);
  const gaps = gapBands(data.gaps, data.from, data.to);
  const short = data.to - data.from <= 24 * 3_600_000 + 1;
  const tick = (v: number) =>
    short
      ? formatClock(v)
      : new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const config = {
    ms: { label: "Latency", color: "var(--chart-1)" },
    loss: { label: "Loss", color: "var(--warn)" },
  } satisfies ChartConfig;
  const xAxis = {
    dataKey: "ts",
    type: "number" as const,
    scale: "time" as const,
    domain: [data.from, data.to] as [number, number],
  };
  const bands = (
    <>
      <defs>
        <pattern
          id={pid}
          width="6"
          height="6"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <line
            x1="0"
            y1="0"
            x2="0"
            y2="6"
            stroke="var(--ink-muted)"
            strokeWidth="2"
            opacity="0.35"
          />
        </pattern>
      </defs>
      {gaps.map((g) => (
        <ReferenceArea key={`g${g.x1}`} {...g} fill={`url(#${pid})`} ifOverflow="hidden" />
      ))}
      {outages.map((o) => (
        <ReferenceArea
          key={`o${o.x1}`}
          {...o}
          fill="var(--danger)"
          fillOpacity={0.2}
          ifOverflow="hidden"
        />
      ))}
    </>
  );
  const labelFormatter = (_: unknown, p: readonly { payload?: { ts?: number } }[]) =>
    p[0]?.payload?.ts ? formatDateTime(p[0].payload.ts) : "";
  return (
    <section
      aria-label={`${TARGET_LABEL[target]} timeline`}
      className="rounded-2xl bg-surface px-3 pt-3 pb-2"
      data-testid={`hist-chart-${target}`}
    >
      <h3 className="px-1 pb-1 text-[13px] font-semibold text-ink-muted">{TARGET_LABEL[target]}</h3>
      <ChartContainer config={config} className="aspect-auto h-32 w-full">
        <LineChart data={rows} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--line)" />
          <XAxis {...xAxis} hide />
          <YAxis width={32} tickLine={false} axisLine={false} />
          {bands}
          <ChartTooltip content={<ChartTooltipContent labelFormatter={labelFormatter} />} />
          <Line
            dataKey="ms"
            type="monotone"
            stroke="var(--color-ms)"
            strokeWidth={2}
            dot={false}
            connectNulls={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ChartContainer>
      <ChartContainer config={config} className="aspect-auto h-16 w-full">
        <BarChart data={rows} margin={{ top: 2, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--line)" />
          <XAxis
            {...xAxis}
            tickFormatter={tick}
            tickLine={false}
            axisLine={false}
            minTickGap={32}
          />
          <YAxis
            width={32}
            tickLine={false}
            axisLine={false}
            domain={[0, (m: number) => Math.max(m, 5)]}
            allowDecimals={false}
            tickCount={2}
          />
          {bands}
          <ChartTooltip content={<ChartTooltipContent labelFormatter={labelFormatter} />} />
          <Bar dataKey="loss" fill="var(--color-loss)" barSize={3} isAnimationActive={false} />
        </BarChart>
      </ChartContainer>
      <p className="px-1 text-[12px] text-ink-muted">
        Latency in ms above, packet loss in % below.
      </p>
    </section>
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
