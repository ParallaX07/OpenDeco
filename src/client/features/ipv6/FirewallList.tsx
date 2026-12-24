import { canonicalV6, strip64 } from "@shared/ipv6Addr";
import type { FirewallView, Ipv6ClientsView } from "@shared/schemas/ipv6";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { WritesOffNote } from "@/components/WritesOffNote";
import { editableRule } from "./FirewallDialogs";
import { protocolLabel } from "./firewallPresets";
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
  return (
    <section aria-label="Firewall Rules" className="flex flex-col gap-2">
      <SectionLabel>Firewall Rules</SectionLabel>
      <WritesOffNote area="ipv6-firewall" show={!p.writesOn} />
      <Card>
        {p.view.rules.length === 0 && (
          <Empty>
            <EmptyDescription>
              No rules yet. Add one to let the internet reach a service on one of your devices over
              IPv6.
            </EmptyDescription>
          </Empty>
        )}
        {p.view.rules.map((r) => {
          const content = (
            <ItemContent className="min-w-0 gap-0">
              <ItemTitle className="w-full text-base">{r.name || "Unnamed rule"}</ItemTitle>
              {/* Always one line, so a device name arriving later moves nothing. */}
              <ItemDescription className="line-clamp-none flex text-ink-muted tabular-nums">
                {devices.get(key(r.ip)) && (
                  <>
                    <span className="truncate">{devices.get(key(r.ip))}</span>
                    <span className="shrink-0 whitespace-pre"> · </span>
                  </>
                )}
                <span className="shrink-0">
                  {protocolLabel(r.protocol)} · port {r.port}
                </span>
              </ItemDescription>
              <ItemDescription className="line-clamp-none text-ink-muted tabular-nums break-all">
                {r.ip}
              </ItemDescription>
            </ItemContent>
          );
          return (
            <Item key={r.id} size="row">
              {p.view.canEdit && !removeBlocked && editableRule(r) ? (
                <Button
                  variant="ghost"
                  className="h-auto min-w-0 flex-1 shrink justify-between gap-2 p-0 text-left font-normal whitespace-normal hover:bg-surface-2"
                  aria-label={`Edit ${r.name || r.ip}`}
                  onClick={() => p.onEdit(r)}
                >
                  {content}
                  <ChevronRight className="size-5 shrink-0 text-ink-muted" aria-hidden />
                </Button>
              ) : (
                content
              )}
              <ItemActions>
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
