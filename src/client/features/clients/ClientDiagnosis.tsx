import { Freshness } from "@/components/Freshness";
import { Skeleton } from "@/components/ui/skeleton";
import { useClientDiagnosis } from "@/features/diagnostics/useDiagnostics";
import { SectionLabel } from "@/features/ipv6/rows";
import { signalWord } from "./clientUi";

// Per-client diagnosis (signal, band, Deco and its backhaul). Hidden for wired
// clients; when the server cannot say (404/503) a short fixed-height line stands in.
export function ClientDiagnosis({ mac, wired }: { mac: string; wired: boolean }) {
  const q = useClientDiagnosis(mac, !wired);
  if (wired) return null;
  if (q.isError) {
    return <p className="h-9 text-[13px] leading-9 text-ink-muted">No diagnosis available</p>;
  }
  if (q.isPending) return <Skeleton className="h-24 w-full" />;
  const d = q.data;
  if (d.level === "wired") return null;
  // Signal, band and Deco are already at the top of the detail; only the Deco's own link is new.
  const link = d.nodeBackhaul
    ? `${d.nodeBackhaul.type === "wired" ? "Wired" : "Wireless"}${
        d.nodeBackhaul.level !== null ? `, ${signalWord(d.nodeBackhaul.level)}` : ""
      }${d.nodeBackhaul.weak ? " (weak)" : ""}`
    : null;
  return (
    <section aria-label="Diagnosis">
      <SectionLabel>Diagnosis</SectionLabel>
      <p className="pt-2 text-[15px] font-[550]">{d.title}</p>
      <p className="text-[13px] text-ink-muted">{d.explanation}</p>
      {link ? <p className="text-[13px] text-ink-muted">Deco link: {link}</p> : null}
      {d.advice.length ? (
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13px] text-ink-muted">
          {d.advice.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      ) : null}
      <Freshness readAt={d.readAt} stale={d.stale} />
    </section>
  );
}
