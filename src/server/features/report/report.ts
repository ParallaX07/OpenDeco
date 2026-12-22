// Monthly Report (docs/protocol/report.md). Read only when a screen asks: never polled, never
// snapshotted, never logged (it holds client names and MACs).

import {
  reportReadSchema,
  reportSettingReadSchema,
  type ReportMonth,
  type ReportView,
} from "../../../shared/schemas/report.ts";
import type { Gate } from "../../gate/jobs.ts";
import { decodeText } from "../decode.ts";
import { fromGate, refuse, type Started } from "../ipv6/ipv6.ts";
import { writeState } from "../lan/common.ts";
import { readMeta, tryGet, type Reads } from "../reads.ts";

export type Deps = {
  reads: Reads;
  gate: Pick<Gate, "submit"> & Partial<Pick<Gate, "preflight">>;
  // Below m4-verified: only the live script, with explicit approval, sets this.
  verifiedShapes?: boolean;
};

// ceiling: the ten devices that used the most; the rest are in the total.
const TOP_CLIENTS = 10;

export function toMonths(value: unknown): ReportMonth[] {
  return reportReadSchema
    .parse(value)
    .map((m) => {
      const flow = m.calculate_daily_flow;
      const clients = m.calculat_daily_clients;
      const name = (b64: string | undefined, mac: string) => decodeText(b64) || mac;
      return {
        year: m.year,
        month: m.month,
        totalKb: flow?.total_flow ?? null,
        dailyKb: flow?.flow_count_list ?? [],
        topClients: (flow?.client_flow_list ?? [])
          .toSorted((a, b) => b.flow - a.flow)
          .slice(0, TOP_CLIENTS)
          .map((c) => ({ mac: c.mac, name: name(c.name, c.mac), kb: c.flow })),
        dailyClients: clients?.client_count_list ?? [],
        newClients: (clients?.new_client_list ?? []).map((c) => ({
          mac: c.mac,
          name: name(c.name, c.mac),
          date: c.date ?? "",
        })),
        scans: m.network_optimization?.scan_count ?? null,
        optimizations: m.network_optimization?.optimize_count ?? null,
      };
    })
    .toSorted((a, b) => b.year - a.year || b.month - a.month);
}

export async function loadReport(
  reads: Reads,
  opts: { refresh?: boolean } = {},
): Promise<ReportView> {
  if (opts.refresh) reads.invalidate("MONTHLY_REPORT_GET", "MONTHLY_REPORT_MGR_GET");
  const [report, mgr] = await Promise.all([
    reads.get("MONTHLY_REPORT_GET"),
    tryGet(reads, "MONTHLY_REPORT_MGR_GET"),
  ]);
  const setting = mgr ? reportSettingReadSchema.safeParse(mgr.value) : undefined;
  return {
    ...readMeta([report, ...(mgr ? [mgr] : [])]),
    setting: {
      enabled: setting?.success ? setting.data.enable : null,
      writable: writeState("MONTHLY_REPORT_MGR_SET"),
    },
    months: toMonths(report.value),
  };
}

export async function setReportEnabled(
  deps: Deps,
  req: { enable: boolean },
  opts: { writeBack?: boolean } = {},
): Promise<Started> {
  if (!deps.verifiedShapes && !writeState("MONTHLY_REPORT_MGR_SET").ok) {
    return refuse(
      "conflict",
      "This change is not supported yet: the Deco's format for it is unconfirmed.",
      "unverified",
    );
  }
  try {
    deps.gate.preflight?.("report");
  } catch (err) {
    return fromGate(err);
  }
  deps.reads.invalidate("MONTHLY_REPORT_MGR_GET");
  const { enable } = reportSettingReadSchema.parse(
    (await deps.reads.get("MONTHLY_REPORT_MGR_GET")).value,
  );
  if (enable === req.enable && !opts.writeBack) {
    return refuse("invalid", "It is already set to that.", "unchanged");
  }
  const body = (value: boolean) => ({ operation: "set", params: { enable: value } });
  try {
    const s = deps.gate.submit({
      area: "report",
      write: "MONTHLY_REPORT_MGR_SET",
      read: "MONTHLY_REPORT_MGR_GET",
      body: body(req.enable),
      paths: ["enable"],
      expectedPaths: { read: "MONTHLY_REPORT_MGR_GET", values: { enable } },
      restore: () => body(enable),
    });
    const finished = s.finished
      .then((job) => [job])
      .finally(() => deps.reads.invalidate("MONTHLY_REPORT_MGR_GET"));
    return { ok: true, jobId: s.jobId, jobIds: [s.jobId], warning: null, finished };
  } catch (err) {
    return fromGate(err);
  }
}
