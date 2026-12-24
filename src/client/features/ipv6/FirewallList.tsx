import { canonicalV6, strip64 } from "@shared/ipv6Addr";
import type { FirewallView, Ipv6ClientsView } from "@shared/schemas/ipv6";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { WritesOffNote } from "@/components/WritesOffNote";
import { Address } from "./Address";
import { editableRule, protocolLabel } from "./firewallPresets";
import { Card, SectionLabel } from "./rows";

// Why add and remove are unavailable, or null when they are not.
export function firewallBlockReason(view: FirewallView, writesOn: boolean): string | null {
  if (!view.ipv6Enabled)
    return "IPv6 is off. Turn it on first: a rule added now could not be removed.";
  if (!writesOn) return "Adding and removing rules is switched off.";
  if (view.limit !== null && view.rules.length >= view.limit) return "The rule list is full.";
  return null;
}

export function FirewallList(p: {
  view: FirewallView;
  writesOn: boolean;
  // Connected devices, to name a rule's address; undefined until read.
  clients?: Ipv6ClientsView["clients"];
  onAdd: () => void;
  onRemove: (rule: FirewallView["rules"][number]) => void;
  onEdit: (rule: FirewallView["rules"][number]) => void;
}) {
  const reason = firewallBlockReason(p.view, p.writesOn);
  // Remove only needs IPv6 on and writes on; a full list does not block it.
  const removeBlocked = !p.view.ipv6Enabled || !p.writesOn;
  const key = (ip: string) => canonicalV6(strip64(ip)) ?? ip;
  const devices = new Map(p.clients?.map((c) => [key(c.ip), c.name]));
  const count = p.view.rules.length;
  // The writes-off note above already says why, so it is not said twice.
  const summary =
    (p.view.ipv6Enabled && !p.writesOn ? null : reason) ??
    (count > 0
      ? `${count}${p.view.limit !== null ? ` of ${p.view.limit}` : ""} ${count === 1 && p.view.limit === null ? "rule" : "rules"}`
      : null);
  return (
    <section aria-label="Firewall Rules" className="flex flex-col gap-2">
      <SectionLabel>Firewall Rules</SectionLabel>
      <WritesOffNote area="ipv6-firewall" show={!p.writesOn} />
      <Card>
        {p.view.rules.length === 0 && (
          <Empty className="items-start px-4 py-3 text-left">
            <EmptyDescription>No rules yet.</EmptyDescription>
          </Empty>
        )}
        {p.view.rules.map((r) => {
          const device = devices.get(key(r.ip));
          const content = (
            <ItemContent className="min-w-0 gap-0">
              <ItemTitle className="w-full">
                <span className="truncate" title={r.name}>
                  {r.name || "Unnamed rule"}
                </span>
              </ItemTitle>
              {/* Always one line, so a device name arriving later moves nothing. */}
              <ItemDescription className="line-clamp-none flex text-ink-muted tabular-nums">
                {device && (
                  <>
                    <span className="truncate" title={device}>
                      {device}
                    </span>
                    <span className="shrink-0 whitespace-pre"> · </span>
                  </>
                )}
                <span className="shrink-0">
                  port {r.port} · {protocolLabel(r.protocol)}
                </span>
              </ItemDescription>
              <ItemDescription className="line-clamp-none text-ink-muted tabular-nums">
                <Address ip={r.ip} />
              </ItemDescription>
            </ItemContent>
          );
          return (
            <Item key={r.id} size="row">
              {p.view.canEdit && !removeBlocked && editableRule(r) ? (
                <Button
                  variant="ghost"
                  className="h-auto min-w-0 flex-1 shrink justify-between gap-2 p-0 text-left font-normal whitespace-normal hover:bg-surface-2 active:scale-100"
                  aria-label={`Edit ${r.name || r.ip}`}
                  onClick={() => p.onEdit(r)}
                >
                  {content}
                  <ChevronRight className="size-5 shrink-0 text-ink-muted" aria-hidden />
                </Button>
              ) : (
                content
              )}
              <ItemActions className="ml-2">
                <Button
                  variant="ghost"
                  size="icon-touch"
                  className="text-danger"
                  disabled={removeBlocked}
                  aria-label={`Remove ${r.name || r.ip}`}
                  onClick={() => p.onRemove(r)}
                >
                  <Trash2 aria-hidden />
                </Button>
              </ItemActions>
            </Item>
          );
        })}
      </Card>
      {summary && (
        <p className="text-[13px] text-ink-muted" data-testid="firewall-reason">
          {summary}
        </p>
      )}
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
