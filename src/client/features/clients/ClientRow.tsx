import { shortV6 } from "@shared/ipv6Addr";
import type { ClientView } from "@shared/schemas/clients";
import { Link } from "@tanstack/react-router";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Item, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item";
import { cn } from "cn";
import { connectedTo, MeTag, SignalIcon, Speeds, TypeIcon } from "./clientUi";

// Picking clients for a bulk action: the row ticks instead of opening.
export type RowPick = { checked: boolean; disabled: boolean; toggle: () => void };

// One list row; tapping selects the client (?mac=), so the detail is linkable.
export function ClientRow({
  client,
  selected = false,
  to = "/clients",
  pick,
  v6,
}: {
  client: ClientView;
  // Given (even empty): an online row has the address line.
  v6?: { prefix: string | null; ips: readonly string[] };
  selected?: boolean;
  to?: "/clients";
  pick?: RowPick;
}) {
  const sub = connectedTo(client);
  return (
    <Item
      size="row"
      render={
        pick ? (
          <Label />
        ) : (
          <Link to={to} search={{ mac: client.mac }} aria-current={selected ? "true" : undefined} />
        )
      }
      className={cn(
        "py-2.5 hover:bg-surface-2",
        (pick ? pick.checked : selected) && "bg-surface-2",
        pick && "font-normal",
        pick?.disabled && "opacity-50",
      )}
    >
      <ItemMedia variant="icon">
        {pick ? (
          <Checkbox
            className="size-5"
            checked={pick.checked}
            disabled={pick.disabled}
            onCheckedChange={pick.toggle}
            aria-label={`Select ${client.name}`}
          />
        ) : (
          <TypeIcon type={client.type} />
        )}
      </ItemMedia>
      <ItemContent className="min-w-0 gap-0 text-[13px] leading-[18px] text-ink-muted">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <ItemTitle className={cn("w-full leading-5", client.online && "text-ink")}>
              <span className="truncate" title={client.name}>
                {client.name}
              </span>
              {client.isMe ? <MeTag /> : null}
            </ItemTitle>
            {sub ? <span className="block truncate">{sub}</span> : null}
          </div>
          {/* A fixed column: polled numbers never move anything. */}
          {client.online ? (
            <span className="w-[5.25rem] shrink-0 text-right whitespace-nowrap tabular-nums">
              <Speeds client={client} />
            </span>
          ) : null}
        </div>
        {/* IPv4 is there from the first paint, so IPv6 arriving moves nothing. */}
        {v6 && client.online ? (
          <span className="flex tabular-nums">
            <span className="shrink-0">{client.ip || "n/a"}</span>
            {/* Kept out of the row's accessible name; the detail has the full addresses. */}
            {v6.ips[0] ? (
              <span aria-hidden className="min-w-0 truncate whitespace-pre">
                {` · ${shortV6(v6.ips[0], v6.prefix)}`}
              </span>
            ) : null}
            {/* Outside the truncated part, so a narrow row still shows there are more. */}
            {v6.ips.length > 1 ? (
              <span aria-hidden className="shrink-0 whitespace-pre">
                {` +${v6.ips.length - 1}`}
              </span>
            ) : null}
          </span>
        ) : null}
      </ItemContent>
      {client.online ? <SignalIcon client={client} /> : null}
    </Item>
  );
}
