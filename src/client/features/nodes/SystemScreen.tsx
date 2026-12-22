import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Card, SectionLabel } from "@/features/ipv6/rows";
import { Shell } from "@/features/wan/AdvancedScreens";
import { RebootButton } from "./RebootButton";
import { useNodes } from "./useNodes";

function LinkRow(p: { to: React.ReactElement; title: string; description?: string }) {
  return (
    <Item size="row" render={p.to} className="justify-between gap-4 hover:bg-surface-2">
      <ItemContent className="min-w-0 gap-0">
        <ItemTitle className="line-clamp-none text-base">{p.title}</ItemTitle>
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
  // Shell reads one write state: the reboot's.
  const shell = { ...q, data: q.data && { ...q.data, writable: q.data.reboot } };
  return (
    <Shell title="System" area="reboot" q={shell} backTo="/more">
      {() => (
        <>
          <SectionLabel>Decos</SectionLabel>
          <Card>
            {q.data?.nodes.map((n) => (
              <LinkRow
                key={n.id}
                to={<Link to="/nodes/$id" params={{ id: n.id }} />}
                title={n.name}
                description={`${n.role === "main" ? "Main" : "Satellite"}, ${n.online ? "online" : "offline"}`}
              />
            ))}
          </Card>
          <Card>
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
        </>
      )}
    </Shell>
  );
}
