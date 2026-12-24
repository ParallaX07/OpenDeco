import { Link, useRouterState } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  flattenMenu,
  menuGroups,
  moreMenu,
  statusLabel,
  type MenuItem,
} from "@/features/more/menu";
import { cn } from "cn";

// Screens that are not in the menu highlight the row they are opened from.
const OPENED_FROM: Record<string, string> = {
  "reboot-schedule": "system",
  "internet-ipv4-settings": "internet-ipv4",
};

// Open while the current page is inside, until the chevron says otherwise.
function useOpen(inside: boolean) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const [was, setWas] = useState(inside);
  if (was !== inside) {
    setWas(inside);
    if (inside) setChoice(null);
  }
  return [choice ?? inside, setChoice] as const;
}

const contains = (items: MenuItem[], id: string) => flattenMenu(items).some((i) => i.id === id);

// The rail closes on a click inside the tree (Sidebar.tsx); a chevron is not a navigation.
const stay = (e: React.MouseEvent) => e.stopPropagation();

const chevron = (open: boolean) => (
  <ChevronRight
    className={cn(
      "size-4 text-ink-muted transition-[rotate] duration-(--dur-move) ease-in-out",
      open && "rotate-90",
    )}
    aria-hidden
  />
);

function Entry({ item, depth, current }: { item: MenuItem; depth: number; current: string }) {
  const Icon = item.icon;
  // Not working rows stay in place, muted, with their short status word.
  const status = statusLabel(item.status);
  const children = item.children ?? [];
  const [open, setOpen] = useOpen(item.id === current || contains(children, current));
  const opened = OPENED_FROM[current] === item.id;
  return (
    <li>
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-center gap-1">
          <Link
            to="/more/$item"
            params={{ item: item.id }}
            title={status ? `${item.title} (${status})` : item.title}
            data-current={opened || undefined}
            className={cn(
              "flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-sm outline-none transition-colors duration-(--dur-in) ease-out hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring data-current:bg-surface-2 data-current:font-[550] data-[status=active]:bg-surface-2 data-[status=active]:font-[550] lg:min-h-10",
              status ? "text-ink-muted" : "text-ink",
            )}
            style={{ paddingLeft: `${0.5 + depth * 1.5}rem` }}
          >
            {depth === 0 && <Icon className="size-4 shrink-0 text-ink-muted" aria-hidden />}
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{item.title}</span>
              {status && <span className="text-xs text-ink-muted">{status}</span>}
            </span>
          </Link>
          {children.length > 0 && (
            <CollapsibleTrigger
              onClick={stay}
              aria-label={`${item.title} pages`}
              render={
                <Button variant="ghost" size="icon-lg" className="aria-expanded:bg-transparent" />
              }
            >
              {chevron(open)}
            </CollapsibleTrigger>
          )}
        </div>
        {children.length > 0 && (
          <CollapsibleContent>
            <ul>
              {children.map((c) => (
                <Entry key={c.id} item={c} depth={depth + 1} current={current} />
              ))}
            </ul>
          </CollapsibleContent>
        )}
      </Collapsible>
    </li>
  );
}

function Group({
  id,
  label,
  current,
}: {
  id: keyof typeof moreMenu;
  label: string;
  current: string;
}) {
  const items = moreMenu[id];
  const folded = id === "unavailable";
  const [open, setOpen] = useOpen(!folded || contains(items, current));
  const list = (
    <ul>
      {items.map((i) => (
        <Entry key={i.id} item={i} depth={0} current={current} />
      ))}
    </ul>
  );
  return (
    <section aria-label={label}>
      {folded ? (
        <Collapsible open={open} onOpenChange={setOpen}>
          <h3>
            <CollapsibleTrigger
              onClick={stay}
              render={<Button variant="ghost" size="pill" />}
              className="h-11 w-full justify-between px-2 text-[13px] text-ink-muted aria-expanded:bg-transparent lg:h-10"
            >
              {label}
              {chevron(open)}
            </CollapsibleTrigger>
          </h3>
          <CollapsibleContent>{list}</CollapsibleContent>
        </Collapsible>
      ) : (
        <>
          <h3 className="px-2 pb-1 text-[13px] font-medium text-ink-muted">{label}</h3>
          {list}
        </>
      )}
    </section>
  );
}

// The More tree as grouped links (desktop sidebar, expanded rail). Parents fold.
export function SidebarMenu() {
  const current = useRouterState({
    select: (s) => s.location.pathname.replace(/^\/more\//, ""),
  });
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current
      ?.querySelector("[aria-current=page], [data-current]")
      ?.scrollIntoView?.({ block: "nearest" });
  }, [current]);
  return (
    <div ref={root} className="flex flex-col gap-4">
      {menuGroups.map((g) => (
        <Group key={g.id} id={g.id} label={g.label} current={current} />
      ))}
    </div>
  );
}
