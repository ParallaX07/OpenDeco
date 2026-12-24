// Monthly Report: what the Deco counted. Read when the screen opens or on Refresh, never polled.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@shared/query-keys";
import { reportViewSchema, type ReportMonth, type ReportView } from "@shared/schemas/report";
import { RefreshCw } from "lucide-react";
import { lazy, Suspense, useState, type ComponentProps } from "react";
import { toast } from "sonner";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { Button } from "@/components/ui/button";
import { Item } from "@/components/ui/item";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { api, ApiError } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useEntrance } from "@/lib/useEntrance";
import { cn } from "cn";
import { ConfirmDialog } from "../clients/dialogs";
import { usePost } from "../clients/useClientActions";
import { Card, InfoRow, SectionLabel, SwitchRow } from "../ipv6/rows";
import { NotVerified } from "../wifi/NotVerified";
import { useJobActive } from "../wifi/useWifi";

const fetchReport = (path = "/api/report", signal?: AbortSignal) =>
  api(path, reportViewSchema, { signal });

// The Deco's figures are KB in 1024 steps as the app reads them; not yet confirmed on the test M4.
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

// recharts is ~100 KB gzip: the chart loads after the screen, in a card of the
// same size.
const LazyDayChart = lazy(() => import("./DayChart"));

function DayChart(p: ComponentProps<typeof LazyDayChart>) {
  return (
    <Suspense
      fallback={
        <section aria-label={p.title}>
          <h3 className="pt-4 pb-3 text-sm font-medium text-ink-muted">{p.title}</h3>
          <Skeleton className="h-40 w-full" />
        </section>
      }
    >
      <LazyDayChart {...p} />
    </Suspense>
  );
}

// A long name truncates; the figure never wraps.
function DeviceRow({ name, value }: { name: string; value: string }) {
  return (
    <Item size="row" className="justify-between gap-4">
      <span className="min-w-0 truncate text-[15px] font-[550]" title={name}>
        {name}
      </span>
      <span className="shrink-0 text-[15px] tabular-nums">{value}</span>
    </Item>
  );
}

// Charts beside the lists from lg up. On phones the columns dissolve into one:
// total, traffic chart, devices by traffic, then the rest.
export function MonthView({ month: m }: { month: ReportMonth }) {
  const [total, unit] = m.totalKb === null ? [] : formatKb(m.totalKb).split(" ");
  return (
    <div className="flex flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] lg:gap-x-10">
      <div className="contents min-w-0 lg:flex lg:flex-col lg:gap-3">
        {total ? (
          <div>
            <p className="text-[13px] text-ink-muted">Total traffic</p>
            <p className="tabular-nums">
              <span className="text-[44px] leading-[52px] font-[350] tracking-[-0.045em]">
                {total}
              </span>{" "}
              <span className="text-base text-ink-muted">{unit}</span>
            </p>
          </div>
        ) : null}
        {m.dailyKb.length ? (
          <DayChart
            title="Traffic per day"
            values={m.dailyKb}
            format={formatKb}
            color="var(--chart-2)"
            testId="report-traffic"
          />
        ) : null}
        {m.dailyClients.length ? (
          <div className="order-2 lg:order-none">
            <DayChart
              title="Connected devices per day"
              values={m.dailyClients}
              format={String}
              color="var(--chart-3)"
              testId="report-devices"
            />
          </div>
        ) : null}
      </div>
      <div className="contents min-w-0 lg:flex lg:flex-col lg:gap-3">
        {m.topClients.length ? (
          <div className="order-1 flex flex-col gap-3 lg:order-none">
            <SectionLabel>Top devices by traffic</SectionLabel>
            <Card>
              {m.topClients.map((c) => (
                <DeviceRow key={c.mac} name={c.name} value={formatKb(c.kb)} />
              ))}
            </Card>
          </div>
        ) : null}
        {m.newClients.length ? (
          <div className="order-3 flex flex-col gap-3 lg:order-none">
            <SectionLabel>New devices</SectionLabel>
            <Card>
              {m.newClients.map((c) => (
                <DeviceRow key={`${c.mac}-${c.date}`} name={c.name} value={reportDate(c.date)} />
              ))}
            </Card>
          </div>
        ) : null}
        {m.scans !== null || m.optimizations !== null ? (
          <div className="order-4 flex flex-col gap-3 lg:order-none">
            <SectionLabel>Network Optimization</SectionLabel>
            <Card>
              {m.scans !== null ? <InfoRow label="Scans" value={String(m.scans)} /> : null}
              {m.optimizations !== null ? (
                <InfoRow label="Optimizations" value={String(m.optimizations)} />
              ) : null}
            </Card>
          </div>
        ) : null}
      </div>
    </div>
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
    queryFn: ({ signal }) => fetchReport(undefined, signal),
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
  const entrance = useEntrance(data !== undefined);
  return (
    <div>
      <SubPageBar title="Monthly Report" />
      <Freshness
        readAt={data?.readAt}
        stale={data?.stale || !!error}
        refreshing={data?.refreshing && !error}
      />
      {!data && error ? (
        <Unavailable error={error} />
      ) : !data ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-12 w-48" />
          <Skeleton className="h-[72px] w-56" />
          <Skeleton className="h-52" />
        </div>
      ) : (
        <div className={cn("flex flex-col gap-3", entrance)}>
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
              <p className="text-sm text-ink-muted">The Deco has no report yet.</p>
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
