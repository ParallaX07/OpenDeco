import { Link } from "@tanstack/react-router";
import { sections } from "./nav";

export function BottomTabs() {
  return (
    <nav
      aria-label="Sections"
      className="grid grid-cols-3 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]"
    >
      {sections.map(({ to, label, icon: Icon }) => (
        <Link
          key={to}
          to={to}
          // Fuzzy: /more/* is More, /clients?mac= is Clients. The search never decides.
          activeOptions={{ exact: to === "/", includeSearch: false }}
          className="flex h-16 min-w-11 flex-col items-center justify-center gap-1 text-[13px] text-ink-muted outline-none focus-visible:ring-2 focus-visible:ring-ring data-[status=active]:font-semibold data-[status=active]:text-brand-ink"
        >
          <Icon className="size-6" aria-hidden />
          {label}
        </Link>
      ))}
    </nav>
  );
}
