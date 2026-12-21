import type { DiagCheck } from "@shared/schemas/diagnostics";

// The measured values worth showing, with their label and unit. Anything not
// listed here (reason codes, ids, internal flags) stays out of the screen.
const SHOWN: Record<string, { label: string; unit?: string }> = {
  interfaces: { label: "Interfaces" },
  onDecoNetwork: { label: "On the Deco's network" },
  target: { label: "Target" },
  rttMs: { label: "Latency", unit: "ms" },
  rttAvgMs: { label: "Latency", unit: "ms" },
  lossPct: { label: "Packet loss", unit: "%" },
  worstLossPct: { label: "Worst packet loss", unit: "%" },
  pmtu: { label: "Path MTU", unit: "bytes" },
  hops: { label: "Hops" },
  tried: { label: "Targets tried" },
  answered: { label: "Answered" },
  speedMbps: { label: "Link speed", unit: "Mb/s" },
  backhaul: { label: "Backhaul" },
  errorCode: { label: "Error code" },
  connectType: { label: "Connection type" },
  deco: { label: "Through the Deco" },
  direct: { label: "Directly" },
  ponState: { label: "PON state" },
  rxDbm: { label: "Rx power", unit: "dBm" },
  txDbm: { label: "Tx power", unit: "dBm" },
  isp: { label: "ISP's server" },
};

export type ValueEntry = { label: string; text: string };

// "Latency 12 ms", "On the Deco's network yes"; null and empty values are dropped.
export function measuredValues(values: DiagCheck["values"]): ValueEntry[] {
  const out: ValueEntry[] = [];
  for (const [key, v] of Object.entries(values)) {
    const meta = SHOWN[key];
    if (!meta || v === null || v === undefined || v === "") continue;
    const text = typeof v === "boolean" ? (v ? "yes" : "no") : String(v);
    out.push({ label: meta.label, text: meta.unit ? `${text} ${meta.unit}` : text });
  }
  return out;
}
