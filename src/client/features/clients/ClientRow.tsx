import type { ClientView } from "@shared/schemas/clients";
import { Link } from "@tanstack/react-router";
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
    <Link
      to={to}
      search={{ mac: client.mac }}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "flex min-h-14 items-center gap-3 border-b border-line px-4 py-2 outline-none last:border-b-0 hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring",
        selected && "bg-brand-tonal",
        !client.online && "text-ink-muted",
      )}
    >
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-2 text-brand-ink">
        <TypeIcon type={client.type} className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-[15px] font-medium text-ink">{client.name}</span>
          {client.isMe ? <MeTag /> : null}
        </span>
        <span className="block truncate text-[13px] text-ink-muted">
          {client.online ? <Speeds client={client} /> : "Offline"}
          {sub ? <span className="block truncate">{sub}</span> : null}
        </span>
      </span>
      {client.online ? <SignalIcon client={client} /> : null}
    </Link>
  );
}
