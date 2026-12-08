import type { FirewallView } from "@shared/schemas/ipv6";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, SectionLabel } from "./rows";

// Why add and remove are unavailable, or null when they are not.
export function firewallBlockReason(view: FirewallView, writesOn: boolean): string | null {
  if (!view.ipv6Enabled)
    return "IPv6 is off. Turn it on first: a rule added now could not be removed.";
  if (!writesOn)
    return "Adding and removing rules is not enabled yet: it has not been tested on this Deco.";
  if (view.limit !== null && view.rules.length >= view.limit) return "The rule list is full.";
  return null;
}

export function FirewallList(p: {
  view: FirewallView;
  writesOn: boolean;
  onAdd: () => void;
  onRemove: (id: string, name: string) => void;
}) {
  const reason = firewallBlockReason(p.view, p.writesOn);
  // Remove only needs IPv6 on and writes on; a full list does not block it.
  const removeBlocked = !p.view.ipv6Enabled || !p.writesOn;
  return (
    <section aria-label="Firewall Rules" className="flex flex-col gap-2">
      <SectionLabel>Firewall Rules</SectionLabel>
      <Card>
        {p.view.rules.length === 0 && (
          <p className="px-4 py-6 text-sm text-ink-muted">No IPv6 firewall rules.</p>
        )}
        {p.view.rules.map((r) => (
          <div key={r.id} className="flex min-h-14 items-center gap-3 px-4 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate text-base font-medium">{r.name || "Unnamed rule"}</div>
              <div className="text-sm break-all text-ink-muted tabular-nums">
                {r.ip} · {r.protocol.toUpperCase()} {r.port}
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="size-11 text-danger"
              disabled={removeBlocked}
              aria-label={`Remove ${r.name || r.ip}`}
              onClick={() => p.onRemove(r.id, r.name)}
            >
              <Trash2 aria-hidden />
            </Button>
          </div>
        ))}
      </Card>
      <p className="min-h-5 px-1 text-[13px] text-ink-muted" data-testid="firewall-reason">
        {reason ??
          `${p.view.rules.length}${p.view.limit !== null ? ` of ${p.view.limit}` : ""} rules. A rule opens a port to that device from the internet.`}
      </p>
      <Button
        className="h-11 self-start rounded-full bg-brand-tonal px-5 text-brand-ink"
        disabled={reason !== null}
        onClick={p.onAdd}
      >
        <Plus aria-hidden /> Add a rule
      </Button>
    </section>
  );
}
