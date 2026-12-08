import { Link } from "@tanstack/react-router";
import { ChevronRight, Search } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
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
import { filterMenu, menuGroups, moreMenu, statusLabel, type MenuItem } from "./menu";

function Tag({ item }: { item: MenuItem }) {
  const label = statusLabel(item.status);
  return label ? (
    <Badge variant="muted" className="h-auto text-[13px] font-normal">
      {label}
    </Badge>
  ) : null;
}

export function MenuRow({ item, link = true }: { item: MenuItem; link?: boolean }) {
  const Icon = item.icon;
  const muted = item.status === "unavailable" || item.status === "coming";
  return (
    <Item
      size="row"
      render={link ? <Link to="/more/$item" params={{ item: item.id }} /> : undefined}
      className={cn(muted ? "text-ink-muted" : "text-ink", link && "hover:bg-surface-2")}
    >
      <ItemMedia variant="circle" className="bg-brand-tonal text-brand-ink">
        <Icon aria-hidden />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none text-base leading-tight">{item.title}</ItemTitle>
      </ItemContent>
      <ItemActions>
        <Tag item={item} />
        {link && <ChevronRight className="size-5 shrink-0 text-ink-muted" aria-hidden />}
      </ItemActions>
    </Item>
  );
}

// A card of rows.
export function MenuCard({
  items,
  label,
  links = true,
}: {
  items: MenuItem[];
  label?: string;
  links?: boolean;
}) {
  if (!items.length) return null;
  return (
    <section aria-label={label}>
      <ItemGroup className="gap-0 divide-y divide-line overflow-hidden rounded-2xl bg-surface">
        {items.map((i) => (
          <MenuRow key={i.id} item={i} link={links} />
        ))}
      </ItemGroup>
    </section>
  );
}

function Tiles({ items }: { items: MenuItem[] }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      {items.map((i) => {
        const Icon = i.icon;
        return (
          <Item
            key={i.id}
            render={<Link to="/more/$item" params={{ item: i.id }} />}
            className="min-h-20 flex-nowrap gap-3 rounded-2xl bg-brand-tonal p-4 text-brand-ink hover:bg-brand-tonal/80"
          >
            <ItemMedia>
              <Icon className="size-6" aria-hidden />
            </ItemMedia>
            <ItemContent className="min-w-0 gap-0">
              <ItemTitle className="block w-full truncate text-base">{i.title}</ItemTitle>
              {statusLabel(i.status) && (
                <ItemDescription className="text-[13px] text-ink-muted">
                  {statusLabel(i.status)}
                </ItemDescription>
              )}
            </ItemContent>
          </Item>
        );
      })}
    </div>
  );
}

// The More tab: search, tiles, group 1, group 2, in the app's order.
export function MoreMenu() {
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const results = filterMenu([...moreMenu.tiles, ...moreMenu.group1, ...moreMenu.group2], query);
  return (
    <div className="flex flex-col gap-4">
      <InputGroup className="h-11 rounded-full border-0 bg-surface-2">
        <InputGroupInput
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search for a feature"
          aria-label="Search for a feature"
        />
        <InputGroupAddon className="pl-3 text-ink-muted">
          <Search aria-hidden />
        </InputGroupAddon>
      </InputGroup>
      {searching ? (
        results.length ? (
          <MenuCard items={flatResults(results)} label="Search results" />
        ) : (
          <Empty className="p-4">
            <EmptyDescription>No feature matches "{query.trim()}".</EmptyDescription>
          </Empty>
        )
      ) : (
        <>
          <Tiles items={moreMenu.tiles} />
          {menuGroups
            .filter((g) => g.id !== "tiles")
            .map((g) => (
              <MenuCard key={g.id} items={moreMenu[g.id]} label={g.label} />
            ))}
        </>
      )}
    </div>
  );
}

// Search lists hits flat (children included), so a deep hit is one tap away.
function flatResults(items: MenuItem[]): MenuItem[] {
  return items.flatMap((i) => (i.children?.length ? [i, ...flatResults(i.children)] : [i]));
}
