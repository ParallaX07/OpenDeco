import type { HistoryResult, HistoryTarget } from "@shared/schemas/diagnostics";
import { useId, useMemo } from "react";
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
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { formatClock } from "@/lib/format";
import { TARGET_LABEL, formatDateTime, gapBands, outageBands } from "./historyFormat";

// Default export: ConnectionHistoryScreen loads it with React.lazy.
export default function TargetChart({
  target,
  data,
}: {
  target: HistoryTarget;
  data: HistoryResult;
}) {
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
