import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Card, SectionLabel } from "@/features/ipv6/rows";
import { Shell } from "@/features/wan/AdvancedScreens";
import { useEntrance } from "@/lib/useEntrance";
import { cn } from "cn";
import { RebootButton } from "./RebootButton";
import { useNodes } from "./useNodes";

function LinkRow(p: {
  to: React.ReactElement;
  title: string;
  description?: string;
  // A Deco's status dot; the description says it in words.
  online?: boolean;
}) {
  return (
    <Item size="row" render={p.to} className="justify-between">
      {p.online !== undefined && (
        <ItemMedia
          variant="icon"
          className="w-5 group-has-data-[slot=item-description]/item:translate-y-0 group-has-data-[slot=item-description]/item:self-center"
        >
          <span
            className={cn("size-2 rounded-full", p.online ? "bg-ok" : "bg-danger")}
            aria-hidden
          />
        </ItemMedia>
      )}
      <ItemContent className="min-w-0 gap-0">
        <ItemTitle className="line-clamp-none">{p.title}</ItemTitle>
        {p.description && (
          <ItemDescription className="text-[13px] text-ink-muted">{p.description}</ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        <ChevronRight className="size-5 text-ink-muted" aria-hidden />
      </ItemActions>
    </Item>
  );
}

export function SystemScreen() {
  const q = useNodes();
  const entrance = useEntrance(!!q.data);
  // Shell reads one write state: the reboot's.
  const shell = { ...q, data: q.data && { ...q.data, writable: q.data.reboot } };
  return (
    <Shell title="System" area="reboot" q={shell} backTo="/more">
      {() => (
        <div className={cn("flex flex-col gap-3", entrance)}>
          <SectionLabel>Decos</SectionLabel>
          <Card>
            {q.data?.nodes.map((n) => (
              <LinkRow
                key={n.id}
                to={<Link to="/nodes/$id" params={{ id: n.id }} />}
                title={n.name}
                online={n.online}
                description={`${n.role === "main" ? "Main" : "Satellite"}, ${n.online ? "online" : "offline"}`}
              />
            ))}
          </Card>
          <Card className="mt-4">
            <LinkRow to={<Link to="/more/reboot-schedule" />} title="Reboot Schedule" />
          </Card>
          {q.data && (
            <RebootButton
              label="Reboot Network"
              wholeNetwork
              targets={q.data.nodes.filter((n) => n.online)}
              writable={q.data.reboot}
            />
          )}
        </div>
      )}
    </Shell>
  );
}
