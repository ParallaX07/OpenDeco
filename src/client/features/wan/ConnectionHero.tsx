import { cn } from "cn";

export type ConnectionState = "online" | "offline" | "unknown";

const STATE = {
  online: { text: "Connected", dot: "bg-ok" },
  offline: { text: "Disconnected", dot: "bg-danger" },
  unknown: { text: "Status unknown", dot: "bg-warn" },
} as const;

// The screen's current state: is it connected, and on which address.
export function ConnectionHero(p: {
  // Undefined while unread, or when it does not apply: the line stays, empty.
  state?: ConnectionState;
  // Said instead of the state, e.g. that IPv6 is off.
  note?: string;
  address: string | null;
  detail?: string | null;
}) {
  const s = p.state && STATE[p.state];
  return (
    <section aria-label="Connection" className="flex flex-col gap-1 py-1">
      <p className="flex min-h-5 items-center gap-2 text-sm font-medium">
        {s && <span className={cn("size-2 rounded-full", s.dot)} aria-hidden />}
        {p.note ?? s?.text}
      </p>
      <dl className="flex flex-col">
        <dt className="text-[13px] text-ink-muted">IP Address</dt>
        <dd
          className={cn(
            "font-[350] tracking-tight break-all tabular-nums",
            // An IPv6 address does not fit at the IPv4 size.
            p.address && p.address.length > 15 ? "text-xl leading-7" : "text-[32px] leading-10",
          )}
        >
          {p.address ?? "Not set"}
        </dd>
      </dl>
      {p.detail && <p className="text-[13px] text-ink-muted">{p.detail}</p>}
    </section>
  );
}
