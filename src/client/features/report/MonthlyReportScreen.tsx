// Monthly Report: what the Deco counted. Read when the screen opens or on Refresh, never polled.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@shared/query-keys";
import { reportViewSchema, type ReportMonth, type ReportView } from "@shared/schemas/report";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { toast } from "sonner";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { Button } from "@/components/ui/button";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { api, ApiError } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { ConfirmDialog } from "../clients/dialogs";
import { usePost } from "../clients/useClientActions";
import { Card, InfoRow, SectionLabel, SwitchRow } from "../ipv6/rows";
import { NotVerified } from "../wifi/NotVerified";
import { useJobActive } from "../wifi/useWifi";

const fetchReport = (path = "/api/report") => api(path, reportViewSchema);

// The Deco's figures are KB in 1024 steps as the app reads them; not yet confirmed on our M4.
export function formatKb(kb: number): string {
  if (kb < 1024) return `${Math.round(kb)} KB`;
  if (kb < 1024 ** 2) return `${(kb / 1024).toFixed(1)} MB`;
  return `${(kb / 1024 ** 2).toFixed(2)} GB`;
}

export const monthLabel = (m: { year: number; month: number }) =>
  new Date(m.year, m.month - 1, 1).toLocaleDateString("en-GB", { month: "long", year: "numeric" });

// "2026-12-2" as "2 Dec 2026"; anything else as sent.
export function reportDate(raw: string): string {
  const [y, m, d] = raw.split("-").map(Number);
  return y && m && d ? formatDate(new Date(y, m - 1, d).getTime()) : raw;
}

function DayChart(p: {
  title: string;
  values: number[];
  format: (v: number) => string;
  color: string;
  testId: string;
}) {
  const config = { v: { label: p.title, color: p.color } } satisfies ChartConfig;
  const rows = p.values.map((v, i) => ({ day: i + 1, v }));
  return (
    <section aria-label={p.title} className="rounded-2xl bg-surface px-3 pt-3 pb-2">
      <h3 className="px-1 pb-1 text-[13px] font-semibold text-ink-muted">{p.title}</h3>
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

export function MonthView({ month: m }: { month: ReportMonth }) {
  return (
    <>
      {m.totalKb !== null ? (
        <Card>
          <InfoRow label="Total traffic" value={formatKb(m.totalKb)} />
        </Card>
      ) : null}
      {m.dailyKb.length ? (
        <DayChart
          title="Traffic per day"
          values={m.dailyKb}
          format={formatKb}
          color="var(--chart-1)"
          testId="report-traffic"
        />
      ) : null}
      {m.topClients.length ? (
        <>
          <SectionLabel>Top devices by traffic</SectionLabel>
          <Card>
            {m.topClients.map((c) => (
              <InfoRow key={c.mac} label={c.name} value={formatKb(c.kb)} />
            ))}
          </Card>
        </>
      ) : null}
      {m.dailyClients.length ? (
        <DayChart
          title="Connected devices per day"
          values={m.dailyClients}
          format={String}
          color="var(--chart-2)"
          testId="report-devices"
        />
      ) : null}
      {m.newClients.length ? (
        <>
          <SectionLabel>New devices</SectionLabel>
          <Card>
            {m.newClients.map((c) => (
              <InfoRow key={`${c.mac}-${c.date}`} label={c.name} value={reportDate(c.date)} />
            ))}
          </Card>
        </>
      ) : null}
      {m.scans !== null || m.optimizations !== null ? (
        <>
          <SectionLabel>Network Optimization</SectionLabel>
          <Card>
            {m.scans !== null ? <InfoRow label="Scans" value={String(m.scans)} /> : null}
            {m.optimizations !== null ? (
              <InfoRow label="Optimizations" value={String(m.optimizations)} />
            ) : null}
          </Card>
        </>
      ) : null}
    </>
  );
}

export function ReportSetting(p: {
  setting: ReportView["setting"];
  writesOn: boolean;
  pending: boolean;
  onSet: (enable: boolean) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const { enabled, writable } = p.setting;
  if (enabled === null) return null;
  return (
    <>
      <WritesOffNote area="report" show={!p.writesOn} />
      <NotVerified show={!writable.ok} />
      <Card>
        <SwitchRow
          label="Monthly Report"
          helper="The Deco records each device's traffic while this is on."
          checked={enabled}
          disabled={!p.writesOn || !writable.ok || p.pending}
          onChange={(v) => (v ? p.onSet(true) : setConfirming(true))}
        />
      </Card>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Turn off Monthly Report?"
        description={
          <p>
            Traffic isn't recorded while it is off, and the reports of past months might be lost.
          </p>
        }
        confirmLabel="Turn off"
        danger
        pending={p.pending}
        onConfirm={() => {
          setConfirming(false);
          p.onSet(false);
        }}
      />
    </>
  );
}

export function MonthlyReportScreen() {
  const qc = useQueryClient();
  const { data, error } = useQuery({
    queryKey: queryKeys.report,
    queryFn: () => fetchReport(),
    refetchOnWindowFocus: false,
    retry: false,
  });
  const refresh = useMutation({
    mutationFn: () => fetchReport("/api/report?refresh=1"),
    meta: { handled: true },
    onSuccess: (fresh) => qc.setQueryData(queryKeys.report, fresh),
    onError: (err) => toast.error(err instanceof ApiError ? err.message : "Could not refresh"),
  });
  const writesOn = useWritesOn("report");
  const busy = useJobActive();
  const save = usePost<{ enable: boolean }>(
    () => "/api/report/setting",
    (v) => v,
  );
  const [picked, setPicked] = useState<string | null>(null);
  const key = (m: ReportMonth) => `${m.year}-${m.month}`;
  const month = data?.months.find((m) => key(m) === picked) ?? data?.months[0];
  return (
    <div className="max-w-160">
      <SubPageBar title="Monthly Report" />
      <Freshness readAt={data?.readAt} stale={data?.stale} />
      {!data && error ? (
        <Unavailable error={error} />
      ) : !data ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-11 rounded-2xl" />
          <Skeleton className="h-50 rounded-2xl" />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            {month ? (
              <NativeSelect
                aria-label="Month"
                value={key(month)}
                onChange={(e) => setPicked(e.target.value)}
              >
                {data.months.map((m) => (
                  <NativeSelectOption key={key(m)} value={key(m)}>
                    {monthLabel(m)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            ) : (
              <p className="px-1 text-sm text-ink-muted">The Deco has no report yet.</p>
            )}
            <Button
              variant="secondary"
              size="pill"
              disabled={refresh.isPending}
              onClick={() => refresh.mutate()}
            >
              {refresh.isPending ? <Spinner /> : <RefreshCw aria-hidden />} Refresh
            </Button>
          </div>
          {month ? <MonthView key={key(month)} month={month} /> : null}
          <ReportSetting
            setting={data.setting}
            writesOn={writesOn}
            pending={busy || save.isPending}
            onSet={(enable) => save.mutate({ enable })}
          />
        </div>
      )}
    </div>
  );
}
