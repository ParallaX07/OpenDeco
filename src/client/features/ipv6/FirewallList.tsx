import type { FirewallView } from "@shared/schemas/ipv6";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { WritesOffNote } from "@/components/WritesOffNote";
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
      <WritesOffNote area="ipv6-firewall" show={!p.writesOn} />
      <Card>
        {p.view.rules.length === 0 && (
          <Empty>
            <EmptyDescription>No IPv6 firewall rules.</EmptyDescription>
          </Empty>
        )}
        {p.view.rules.map((r) => (
          <Item key={r.id} size="row">
            <ItemContent className="min-w-0 gap-0">
              <ItemTitle className="w-full text-base">{r.name || "Unnamed rule"}</ItemTitle>
              <ItemDescription className="line-clamp-none text-ink-muted tabular-nums break-all">
                {r.ip} · {r.protocol.toUpperCase()} {r.port}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                variant="ghost"
                size="icon-touch"
                className="text-danger"
                disabled={removeBlocked}
                aria-label={`Remove ${r.name || r.ip}`}
                onClick={() => p.onRemove(r.id, r.name)}
              >
                <Trash2 aria-hidden />
              </Button>
            </ItemActions>
          </Item>
        ))}
      </Card>
      <p className="min-h-5 px-1 text-[13px] text-ink-muted" data-testid="firewall-reason">
        {reason ??
          `${p.view.rules.length}${p.view.limit !== null ? ` of ${p.view.limit}` : ""} rules. A rule opens a port to that device from the internet.`}
      </p>
      <Button
        variant="secondary"
        size="pill"
        className="self-start"
        disabled={reason !== null}
        onClick={p.onAdd}
      >
        <Plus aria-hidden /> Add a rule
      </Button>
    </section>
  );
}
