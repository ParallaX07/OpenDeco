import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";

// Default export: MonthlyReportScreen loads it with React.lazy (recharts is big).
export default function DayChart(p: {
  title: string;
  values: number[];
  format: (v: number) => string;
  color: string;
  testId: string;
}) {
  const config = { v: { label: p.title, color: p.color } } satisfies ChartConfig;
  const rows = p.values.map((v, i) => ({ day: i + 1, v }));
  return (
    <section aria-label={p.title}>
      <h3 className="pt-4 pb-3 text-sm font-medium text-ink-muted">{p.title}</h3>
      <ChartContainer config={config} className="aspect-auto h-40 w-full" data-testid={p.testId}>
        <BarChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--line)" />
          <XAxis dataKey="day" tickLine={false} axisLine={false} minTickGap={16} />
          <YAxis
            width={68}
            tickLine={false}
            axisLine={false}
            allowDecimals={false}
            tickFormatter={p.format}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                className="bg-raised"
                labelFormatter={(_, x) => `Day ${x[0]?.payload?.day ?? ""}`}
                formatter={(v) => p.format(Number(v))}
              />
            }
          />
          <Bar dataKey="v" fill="var(--color-v)" radius={2} isAnimationActive={false} />
        </BarChart>
      </ChartContainer>
    </section>
  );
}
