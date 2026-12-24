import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, Search } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { cn } from "cn";
import { SectionLabel } from "@/features/ipv6/rows";
import { menuGroups, moreMenu, parentOf, searchMenu, statusLabel, type MenuItem } from "./menu";

export function MenuRow(p: { item: MenuItem; path?: string; plain?: boolean }) {
  const { item, path } = p;
  const Icon = item.icon;
  const status = statusLabel(item.status);
  return (
    <Item
      size="row"
      render={<Link to="/more/$item" params={{ item: item.id }} />}
      // Not working rows stay in place, muted, so the working ones stand out.
      className={status ? "text-ink-muted" : "text-ink"}
    >
      {!p.plain && (
        <ItemMedia variant="icon">
          <Icon aria-hidden />
        </ItemMedia>
      )}
      <ItemContent className="min-w-0 gap-0">
        <ItemTitle className="line-clamp-none leading-tight">{item.title}</ItemTitle>
        {path && <ItemDescription className="text-ink-muted">{path}</ItemDescription>}
      </ItemContent>
      <ItemActions className="gap-1">
        {status && <span className="text-xs whitespace-nowrap text-ink-muted">{status}</span>}
        <ChevronRight className="size-5 shrink-0 text-ink-muted" aria-hidden />
      </ItemActions>
    </Item>
  );
}

// A flat group of rows. `paths` names each row's parent (search results); `plain` drops the
// icons, for sub-pages where every row would show the same one.
export function MenuCard({
  items,
  label,
  paths,
  plain,
}: {
  items: MenuItem[];
  label?: string;
  paths?: boolean;
  plain?: boolean;
}) {
  if (!items.length) return null;
  return (
    <ItemGroup variant="bleed" aria-label={label}>
      {items.map((i) => (
        <MenuRow
          key={i.id}
          item={i}
          path={paths ? parentOf(i.id)?.title : undefined}
          plain={plain}
        />
      ))}
    </ItemGroup>
  );
}

function Tiles({ items }: { items: MenuItem[] }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {items.map((i) => {
        const Icon = i.icon;
        const status = statusLabel(i.status);
        return (
          <Item
            key={i.id}
            render={<Link to="/more/$item" params={{ item: i.id }} />}
            className={cn(
              "min-h-16 flex-nowrap gap-2.5 rounded-lg bg-surface-2 px-3 [a]:hover:bg-surface-2/70",
              status ? "text-ink-muted" : "text-ink",
            )}
          >
            <ItemMedia>
              <Icon className="size-5 text-ink-muted" aria-hidden />
            </ItemMedia>
            <ItemContent className="min-w-0 gap-0">
              <ItemTitle className="line-clamp-none text-[15px] leading-tight font-[550]">
                {i.title}
              </ItemTitle>
              {status && <span className="text-xs text-ink-muted">{status}</span>}
            </ItemContent>
          </Item>
        );
      })}
    </div>
  );
}

// Nothing in it can be used, so it starts closed.
function Folded({ label, items }: { label: string; items: MenuItem[] }) {
  return (
    <Collapsible className="pt-4">
      <h2>
        <CollapsibleTrigger
          render={<Button variant="ghost" size="pill" />}
          className="group/fold -mx-4 w-[calc(100%+2rem)] justify-between px-4 text-sm text-ink-muted aria-expanded:bg-transparent"
        >
          {label}
          <ChevronDown
            className="size-5 transition-[rotate] duration-(--dur-move) ease-in-out group-data-panel-open/fold:rotate-180"
            aria-hidden
          />
        </CollapsibleTrigger>
      </h2>
      <CollapsibleContent>
        <MenuCard items={items} />
      </CollapsibleContent>
    </Collapsible>
  );
}

// The More tab: search, shortcut tiles, then the labelled groups.
export function MoreMenu() {
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const results = searchMenu(query);
  return (
    <div className="flex flex-col gap-3">
      <InputGroup>
        <InputGroupInput
          type="search"
          className="[&::-webkit-search-cancel-button]:grayscale"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search for a feature"
          aria-label="Search for a feature"
        />
        <InputGroupAddon className="text-ink-muted">
          <Search aria-hidden />
        </InputGroupAddon>
      </InputGroup>
      {searching ? (
        results.length ? (
          // Search lists hits flat (children included), so a deep hit is one tap away.
          <MenuCard items={results} label="Search results" paths />
        ) : (
          <Empty className="p-4">
            <EmptyDescription>No feature matches "{query.trim()}".</EmptyDescription>
          </Empty>
        )
      ) : (
        menuGroups.map((g) =>
          g.id === "tiles" ? (
            <section key={g.id} aria-label={g.label}>
              <Tiles items={moreMenu[g.id]} />
            </section>
          ) : g.id === "unavailable" ? (
            <Folded key={g.id} label={g.label} items={moreMenu[g.id]} />
          ) : (
            <section key={g.id} aria-label={g.label} className="flex flex-col gap-2">
              <SectionLabel>{g.label}</SectionLabel>
              <MenuCard items={moreMenu[g.id]} />
            </section>
          ),
        )
      )}
    </div>
  );
}
