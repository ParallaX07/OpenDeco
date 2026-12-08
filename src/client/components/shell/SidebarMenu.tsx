import { Link } from "@tanstack/react-router";
import { menuGroups, moreMenu, statusLabel, type MenuItem } from "@/features/more/menu";
import { cn } from "cn";

function Entry({ item, depth }: { item: MenuItem; depth: number }) {
  const Icon = item.icon;
  const muted = item.status === "unavailable";
  return (
    <li>
      <Link
        to="/more/$item"
        params={{ item: item.id }}
        title={
          statusLabel(item.status) ? `${item.title} (${statusLabel(item.status)})` : item.title
        }
        className={cn(
          "flex min-h-9 items-center gap-2 rounded-lg px-2 text-sm outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring data-[status=active]:bg-brand-tonal data-[status=active]:text-brand-ink",
          muted ? "text-ink-muted" : "text-ink",
        )}
        style={{ paddingLeft: `${0.5 + depth * 1}rem` }}
      >
        {depth === 0 && <Icon className="size-4 shrink-0" aria-hidden />}
        <span className="min-w-0 flex-1 truncate">{item.title}</span>
        {statusLabel(item.status) && (
          <span className="shrink-0 text-[13px] text-ink-muted">{statusLabel(item.status)}</span>
        )}
      </Link>
      {item.children?.length ? (
        <ul>
          {item.children.map((c) => (
            <Entry key={c.id} item={c} depth={depth + 1} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

// The More tree, expanded, as grouped links (desktop sidebar, expanded rail).
export function SidebarMenu() {
  return (
    <div className="flex flex-col gap-4">
      {menuGroups.map((g) => (
        <section key={g.id} aria-label={g.label}>
          <h3 className="px-2 pb-1 text-[13px] font-semibold text-ink-muted">{g.label}</h3>
          <ul>
            {moreMenu[g.id].map((i) => (
              <Entry key={i.id} item={i} depth={0} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
