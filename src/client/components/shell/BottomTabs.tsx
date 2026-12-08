import { Link } from "@tanstack/react-router";
import { sections } from "./nav";

export function BottomTabs() {
  return (
    <nav
      aria-label="Sections"
      className="grid grid-cols-4 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]"
    >
      {sections.map(({ to, label, icon: Icon }) => (
        <Link
          key={to}
          to={to}
          activeOptions={{ exact: to === "/" }}
          className="flex h-16 min-w-11 flex-col items-center justify-center gap-1 text-[13px] text-ink-muted outline-none focus-visible:ring-2 focus-visible:ring-ring"
          activeProps={{ className: "text-brand-ink" }}
        >
          <Icon className="size-6" aria-hidden />
          {label}
        </Link>
      ))}
    </nav>
  );
}
