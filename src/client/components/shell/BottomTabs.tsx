import { Link } from "@tanstack/react-router";
import { sections } from "./nav";

export function BottomTabs() {
  return (
    <nav
      aria-label="Sections"
      className="grid grid-cols-3 border-t border-line bg-app pb-[env(safe-area-inset-bottom)]"
    >
      {sections.map(({ to, label, icon: Icon }) => (
        <Link
          key={to}
          to={to}
          // Fuzzy: /more/* is More, /clients?mac= is Clients. The search never decides.
          activeOptions={{ exact: to === "/", includeSearch: false }}
          className="group flex h-14 min-w-11 flex-col items-center justify-center gap-1 text-xs text-ink-muted outline-none transition-colors duration-(--dur-in) ease-out focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-[status=active]:font-[550] data-[status=active]:text-ink"
        >
          <Icon
            className="size-6 transition-transform duration-(--dur-press) ease-out group-active:scale-97"
            aria-hidden
          />
          {label}
        </Link>
      ))}
    </nav>
  );
}
