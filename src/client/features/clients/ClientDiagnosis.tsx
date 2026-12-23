import { Freshness } from "@/components/Freshness";
import { Skeleton } from "@/components/ui/skeleton";
import { useClientDiagnosis } from "@/features/diagnostics/useDiagnostics";
import { bandLabel, signalWord } from "./clientUi";

// Per-client diagnosis (signal, band, Deco and its backhaul). Hidden for wired
// clients; when the server cannot say (404/503) a short fixed-height line stands in.
export function ClientDiagnosis({ mac, wired }: { mac: string; wired: boolean }) {
  const q = useClientDiagnosis(mac, !wired);
  if (wired) return null;
  if (q.isError) {
    return (
      <p className="h-9 rounded-2xl bg-surface-2 px-4 text-sm leading-9 text-ink-muted">
        No diagnosis available
      </p>
    );
  }
  if (q.isPending) return <Skeleton className="h-36 w-full rounded-2xl" />;
  const d = q.data;
  if (d.level === "wired") return null;
  const facts: [string, string][] = [];
  if (d.signalLevel !== null) facts.push(["Signal", signalWord(d.signalLevel)]);
  if (d.band) facts.push(["Band", bandLabel(d.band)]);
  if (d.nodeName) facts.push(["Connected to", d.nodeName]);
  if (d.nodeBackhaul) {
    facts.push([
      "Deco link",
      `${d.nodeBackhaul.type === "wired" ? "Wired" : "Wireless"}${
        d.nodeBackhaul.level !== null ? `, ${signalWord(d.nodeBackhaul.level)}` : ""
      }${d.nodeBackhaul.weak ? " (weak)" : ""}`,
    ]);
  }
  return (
    <section aria-label="Diagnosis" className="rounded-2xl bg-surface-2 px-4 py-3">
      <h3 className="text-[13px] font-semibold text-ink-muted">Diagnosis</h3>
      <p className="mt-1 text-[15px] font-medium">{d.title}</p>
      <p className="text-sm text-ink-muted">{d.explanation}</p>
      {facts.length ? (
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-[13px]">
          {facts.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-ink-muted">{k}</dt>
              <dd className="text-right">{v}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {d.advice.length ? (
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-[13px] text-ink-muted">
          {d.advice.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
      ) : null}
      <div className="mt-2 -mb-2 -mx-1">
        <Freshness readAt={d.readAt} stale={d.stale} />
      </div>
    </section>
  );
}
