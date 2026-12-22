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
import { Spinner } from "@/components/ui/spinner";
import { formatClock, formatDate } from "@/lib/format";
import { cn } from "cn";
import { measuredValues } from "./formatValues";
import { OnuCard } from "./OnuCard";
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

const ICMP_LABEL = {
  raw: "Raw ICMP sockets: ping and traceroute work.",
  datagram: "Unprivileged ICMP: ping works, traceroute may be limited.",
  unavailable: "ICMP is not available on the panel host: ping checks are skipped.",
} as const;

const STATUS: Record<CheckStatus, { icon: typeof CircleCheck; tone: string; label: string }> = {
  pass: { icon: CircleCheck, tone: "text-ok", label: "Passed" },
  warn: { icon: CircleAlert, tone: "text-warn", label: "Warning" },
  fail: { icon: CircleX, tone: "text-danger", label: "Failed" },
  unknown: { icon: CircleHelp, tone: "text-ink-muted", label: "Could not tell" },
  unavailable: { icon: CircleMinus, tone: "text-ink-muted", label: "Unavailable on this computer" },
};

const OUTCOME_TONE = {
  healthy: "text-ok",
  warning: "text-warn",
  problem: "text-danger",
  inconclusive: "text-ink-muted",
} as const;

// "21 Dec 2026, 14:05"
export const formatDateTime = (ms: number) => `${formatDate(ms)}, ${formatClock(ms)}`;

function Values({ values }: { values: DiagCheck["values"] }) {
  const entries = measuredValues(values);
  if (!entries.length) return null;
  return (
    <p className="mt-1 text-[12px] text-ink-muted tabular-nums">
      {entries.map((e) => `${e.label}: ${e.text}`).join(" · ")}
    </p>
  );
}

function CheckRow({ check }: { check: DiagCheck }) {
  const s = STATUS[check.status];
  const Icon = s.icon;
  return (
    <li className="flex gap-3 px-4 py-3" data-testid={`check-${check.id}`}>
      <Icon className={cn("mt-0.5 size-5 shrink-0", s.tone)} aria-label={s.label} />
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-medium">{check.title}</p>
        <p className="text-sm break-words text-ink-muted">{check.evidence}</p>
        <Values values={check.values} />
      </div>
    </li>
  );
}

function Verdict({ result }: { result: DiagnosticsResult }) {
  const v = result.verdict;
  return (
    <section
      aria-label="Verdict"
      className="rounded-2xl bg-surface px-4 py-4"
      data-testid="diag-verdict"
    >
      <h2 className={cn("text-lg font-semibold", OUTCOME_TONE[v.outcome])}>{v.title}</h2>
      <p className="mt-1 text-[15px]">{v.explanation}</p>
      {v.advice.length ? (
        <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-ink-muted">
          {v.advice.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Evidence({ result }: { result: DiagnosticsResult }) {
  const groups = DIAG_LAYERS.map((layer) => ({
    layer,
    checks: result.checks.filter((c) => c.layer === layer),
  })).filter((g) => g.checks.length);
  return (
    <section aria-label="Evidence" className="flex flex-col gap-3">
      {groups.map((g) => (
        <div key={g.layer}>
          <h2 className="px-1 pb-1 text-[13px] font-semibold text-ink-muted">
            {LAYER_LABEL[g.layer]}
          </h2>
          <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
            {g.checks.map((c) => (
              <CheckRow key={c.id} check={c} />
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

export function DiagnosticsScreen() {
  const last = useLastDiagnostics().data;
  const run = useRunDiagnostics();
  const result = run.data ?? last ?? null;
  return (
    <div className="max-w-160">
      <SubPageBar title="Network Diagnostics" />
      <div className="mt-1 flex flex-col gap-3">
        <Alert className="rounded-xl border-0 bg-surface-2">
          <Info aria-hidden />
          <AlertDescription>
            These checks run from the computer hosting the panel. The Deco has no diagnostics of its
            own, so the verdict combines what it reports with what this computer can reach.
          </AlertDescription>
        </Alert>
        <div className="flex items-center gap-3">
          <Button
            size="lg"
            className="min-w-44"
            disabled={run.isPending}
            onClick={() => run.mutate()}
          >
            {run.isPending ? <Spinner data-icon="inline-start" /> : null}
            {run.isPending ? "Running..." : "Run Diagnostics"}
          </Button>
          <p className="h-5 min-w-0 text-[13px] text-ink-muted" aria-live="polite">
            {result ? `Last run ${formatDateTime(result.finishedAt)}` : ""}
          </p>
        </div>
        {result ? (
          <>
            <Verdict result={result} />
            {result.routerStale ? (
              <Alert className="rounded-xl border-0 bg-surface-2">
                <Info aria-hidden />
                <AlertTitle>Deco data is out of date</AlertTitle>
                <AlertDescription>
                  The Deco could not be fully read during this run. Older readings
                  {result.routerReadAt ? `, from ${formatDateTime(result.routerReadAt)},` : ""} are
                  marked below and did not decide the verdict.
                </AlertDescription>
              </Alert>
            ) : null}
            <Evidence result={result} />
            <p className="px-1 text-[13px] text-ink-muted" data-testid="icmp-note">
              {ICMP_LABEL[result.icmp]}
            </p>
          </>
        ) : (
          <p className="px-1 text-sm text-ink-muted">
            Press Run Diagnostics to find out whether a problem is this computer, a Deco, your
            network settings, the fibre line or the ISP.
          </p>
        )}
        <SpeedTestCard />
        <OnuCard />
      </div>
    </div>
  );
}
