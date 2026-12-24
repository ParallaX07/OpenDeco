import {
  DIAG_LAYERS,
  type CheckStatus,
  type DiagCheck,
  type DiagLayer,
  type DiagnosticsResult,
} from "@shared/schemas/diagnostics";
import { CircleAlert, CircleCheck, CircleHelp, CircleMinus, CircleX, Info } from "lucide-react";
import { SubPageBar } from "@/components/PageHeader";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { formatClock, formatDate } from "@/lib/format";
import { useEntrance } from "@/lib/useEntrance";
import { cn } from "cn";
import { groupClass, SectionLabel } from "../ipv6/rows";
import { measuredValues } from "./formatValues";
import { SpeedTestCard } from "./SpeedTestCard";
import { useLastDiagnostics, useRunDiagnostics } from "./useDiagnostics";

export const LAYER_LABEL: Record<DiagLayer, string> = {
  host_link: "This computer's link",
  deco_lan: "Deco on your network",
  mesh: "Mesh and Deco units",
  wan_port: "WAN port",
  pppoe: "Internet connection (PPPoE)",
  isp_gateway: "ISP gateway",
  beyond: "Beyond the ISP",
  dns: "DNS",
  ipv6: "IPv6",
  path: "Path to the internet",
};

// Colour is for problems only; a pass stays quiet.
const STATUS: Record<CheckStatus, { icon: typeof CircleCheck; tone: string; label: string }> = {
  pass: { icon: CircleCheck, tone: "text-ink-muted", label: "Passed" },
  warn: { icon: CircleAlert, tone: "text-warn", label: "Warning" },
  fail: { icon: CircleX, tone: "text-danger", label: "Failed" },
  unknown: { icon: CircleHelp, tone: "text-ink-muted", label: "Could not tell" },
  unavailable: { icon: CircleMinus, tone: "text-ink-muted", label: "Unavailable on this computer" },
};

const OUTCOME_TONE = {
  healthy: "text-ink",
  warning: "text-warn",
  problem: "text-danger",
  inconclusive: "text-ink",
} as const;

// "21 Dec 2026, 14:05"
export const formatDateTime = (ms: number) => `${formatDate(ms)}, ${formatClock(ms)}`;

function Values({ values }: { values: DiagCheck["values"] }) {
  const entries = measuredValues(values);
  if (!entries.length) return null;
  return (
    <p className="text-[13px] text-ink-muted tabular-nums">
      {entries.map((e) => `${e.label}: ${e.text}`).join(" · ")}
    </p>
  );
}

const FADE = "col-start-1 row-start-1 size-5 transition-opacity duration-(--dur-in) ease-out";

// While a run is going the row's icon is a spinner; the result crossfades back in.
function CheckRow({ check, running }: { check: DiagCheck; running: boolean }) {
  const s = STATUS[check.status];
  const Icon = s.icon;
  return (
    <li className="flex min-h-14 items-start gap-3 px-4 py-3" data-testid={`check-${check.id}`}>
      <span className="grid shrink-0">
        <Icon
          className={cn(FADE, s.tone, running ? "opacity-0" : "starting:opacity-0")}
          aria-label={s.label}
        />
        {running ? <Spinner className="col-start-1 row-start-1 size-5 text-ink-muted" /> : null}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[15px] leading-5 font-[550]">{check.title}</p>
        <p className="text-[13px] break-words text-ink-muted">{check.evidence}</p>
        <Values values={check.values} />
      </div>
    </li>
  );
}

function Verdict({ result }: { result: DiagnosticsResult }) {
  const v = result.verdict;
  return (
    <section aria-label="Verdict" className="pt-2" data-testid="diag-verdict">
      <h2
        className={cn(
          "text-[22px] leading-7 font-[550] tracking-[-0.02em]",
          OUTCOME_TONE[v.outcome],
        )}
      >
        {v.title}
      </h2>
      <p className="mt-1 text-[15px]">{v.explanation}</p>
      {v.advice.length ? (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-[13px] text-ink-muted">
          {v.advice.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

const problem = (c: DiagCheck) => c.status === "fail" || c.status === "warn";
// Stable: problems move up, everything else keeps the path order.
const problemsFirst = <T,>(list: T[], isProblem: (item: T) => boolean) =>
  list.toSorted((a, b) => Number(isProblem(b)) - Number(isProblem(a)));

// A run in progress keeps the last result's order; rows only move when the new result lands.
function Evidence({ result, running }: { result: DiagnosticsResult; running: boolean }) {
  const groups = problemsFirst(
    DIAG_LAYERS.map((layer) => ({
      layer,
      checks: problemsFirst(
        result.checks.filter((c) => c.layer === layer),
        problem,
      ),
    })).filter((g) => g.checks.length),
    (g) => g.checks.some(problem),
  );
  return (
    <section aria-label="Evidence" className="flex flex-col gap-3">
      {groups.map((g) => (
        <div key={g.layer}>
          <SectionLabel>{LAYER_LABEL[g.layer]}</SectionLabel>
          <ul className={groupClass}>
            {g.checks.map((c) => (
              <CheckRow key={c.id} check={c} running={running} />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function Running() {
  return (
    <ul className={groupClass} aria-busy="true">
      {[0, 1, 2, 3].map((i) => (
        <li key={i} className="flex min-h-14 items-center gap-3 px-4 py-3">
          <Spinner className="size-5 text-ink-muted" />
          <Skeleton className="h-4 w-48" />
        </li>
      ))}
    </ul>
  );
}

export function DiagnosticsScreen() {
  const last = useLastDiagnostics().data;
  const run = useRunDiagnostics();
  const result = run.data ?? last ?? null;
  const entrance = useEntrance(result !== null);
  return (
    <div>
      <SubPageBar title="Network Diagnostics" />
      <div className="mt-1 flex flex-col gap-3">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
          <Button
            size="pill"
            className="sm:min-w-48"
            disabled={run.isPending}
            onClick={() => run.mutate()}
          >
            {run.isPending ? <Spinner data-icon="inline-start" /> : null}
            {run.isPending ? "Running..." : "Run Diagnostics"}
          </Button>
          <p
            className="min-w-0 text-center text-[13px] text-ink-muted empty:sr-only"
            aria-live="polite"
          >
            {result ? `Last run ${formatDateTime(result.finishedAt)}` : ""}
          </p>
        </div>
        {result ? (
          <div className={cn("flex flex-col gap-3", entrance)}>
            <Verdict result={result} />
            {result.routerStale ? (
              <Alert>
                <Info aria-hidden />
                <AlertTitle>Deco data is out of date</AlertTitle>
                <AlertDescription>
                  Older readings
                  {result.routerReadAt ? `, from ${formatDateTime(result.routerReadAt)},` : ""} did
                  not decide the verdict.
                </AlertDescription>
              </Alert>
            ) : null}
            <Evidence result={result} running={run.isPending} />
            {result.icmp === "unavailable" ? (
              <p className="text-[13px] text-ink-muted" data-testid="icmp-note">
                Ping is not available on this computer: skipped.
              </p>
            ) : null}
          </div>
        ) : run.isPending ? (
          <Running />
        ) : null}
        <SpeedTestCard />
      </div>
    </div>
  );
}
