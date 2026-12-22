import type { ClientView } from "@shared/schemas/clients";
import { Link } from "@tanstack/react-router";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item";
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
}: {
  client: ClientView;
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
        "hover:bg-surface-2",
        (pick ? pick.checked : selected) && "bg-brand-tonal",
        pick && "font-normal",
        pick?.disabled && "opacity-50",
        !client.online && "text-ink-muted",
      )}
    >
      <ItemMedia variant="circle" className="bg-surface-2 text-brand-ink">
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
      <ItemContent className="min-w-0 gap-0">
        <ItemTitle className="w-full text-[15px] text-ink">
          <span className="truncate">{client.name}</span>
          {client.isMe ? <MeTag /> : null}
        </ItemTitle>
        <ItemDescription className="block truncate text-[13px] text-ink-muted">
          {client.online ? <Speeds client={client} /> : "Offline"}
          {sub ? <span className="block truncate">{sub}</span> : null}
        </ItemDescription>
      </ItemContent>
      {client.online ? <SignalIcon client={client} /> : null}
    </Item>
  );
}
