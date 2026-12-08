import { Link } from "@tanstack/react-router";
import { ChevronRight, Search } from "lucide-react";
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "cn";
import { filterMenu, menuGroups, moreMenu, statusLabel, type MenuItem } from "./menu";

function Tag({ item }: { item: MenuItem }) {
  const label = statusLabel(item.status);
  return label ? (
    <span className="shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-[13px] text-ink-muted">
      {label}
    </span>
  ) : null;
}

export function MenuRow({ item, link = true }: { item: MenuItem; link?: boolean }) {
  const Icon = item.icon;
  const muted = item.status === "unavailable" || item.status === "coming";
  const className = cn(
    "flex min-h-14 items-center gap-3 px-4 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring",
    muted ? "text-ink-muted" : "text-ink",
  );
  const body = (
    <>
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-brand-tonal text-brand-ink">
        <Icon className="size-5" aria-hidden />
      </span>
      <span className="min-w-0 flex-1 text-base leading-tight font-medium">{item.title}</span>
      <Tag item={item} />
      {link && <ChevronRight className="size-5 shrink-0 text-ink-muted" aria-hidden />}
    </>
  );
  return link ? (
    <Link to="/more/$item" params={{ item: item.id }} className={className}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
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
      <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface">
        {items.map((i) => (
          <li key={i.id}>
            <MenuRow item={i} link={links} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Tiles({ items }: { items: MenuItem[] }) {
  return (
    <ul className="grid grid-cols-2 gap-3">
      {items.map((i) => {
        const Icon = i.icon;
        return (
          <li key={i.id}>
            <Link
              to="/more/$item"
              params={{ item: i.id }}
              className="flex min-h-20 items-center gap-3 rounded-2xl bg-brand-tonal p-4 text-brand-ink outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Icon className="size-6 shrink-0" aria-hidden />
              <span className="min-w-0">
                <span className="block truncate text-base font-medium">{i.title}</span>
                {statusLabel(i.status) && (
                  <span className="block text-[13px] text-ink-muted">{statusLabel(i.status)}</span>
                )}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

// The More tab: search, tiles, group 1, group 2, in the app's order.
export function MoreMenu() {
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const results = filterMenu([...moreMenu.tiles, ...moreMenu.group1, ...moreMenu.group2], query);
  return (
    <div className="flex flex-col gap-4">
      <label className="relative block">
        <span className="sr-only">Search for a feature</span>
        <Search
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-muted"
          aria-hidden
        />
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search for a feature"
          className="h-11 rounded-full border-0 bg-surface-2 pl-9"
        />
      </label>
      {searching ? (
        results.length ? (
          <MenuCard items={flatResults(results)} label="Search results" />
        ) : (
          <p className="px-1 text-sm text-ink-muted">No feature matches "{query.trim()}".</p>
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
