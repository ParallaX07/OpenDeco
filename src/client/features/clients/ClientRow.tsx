import type { ClientView } from "@shared/schemas/clients";
import { Link } from "@tanstack/react-router";
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item";
import { cn } from "cn";
import { connectedTo, MeTag, SignalIcon, Speeds, TypeIcon } from "./clientUi";

// One list row; tapping selects the client (?mac=), so the detail is linkable.
export function ClientRow({
  client,
  selected = false,
  to = "/clients",
}: {
  client: ClientView;
  selected?: boolean;
  to?: "/clients";
}) {
  const sub = connectedTo(client);
  return (
    <Item
      size="row"
      render={
        <Link to={to} search={{ mac: client.mac }} aria-current={selected ? "true" : undefined} />
      }
      className={cn(
        "hover:bg-surface-2",
        selected && "bg-brand-tonal",
        !client.online && "text-ink-muted",
      )}
    >
      <ItemMedia variant="circle" className="bg-surface-2 text-brand-ink">
        <TypeIcon type={client.type} />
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
