import { Link } from "@tanstack/react-router";
import { LogOut, PanelLeft, PanelLeftClose } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLogout } from "@/hooks/useLogout";
import { useUiStore } from "@/stores/ui";
import { cn } from "cn";
import { sections } from "./nav";
import { SidebarMenu } from "./SidebarMenu";
import { ThemeSelect } from "./ThemeSelect";

// Tablet (md-lg): 64px icon rail, expands over the content on demand.
// Desktop (lg+): always the full sidebar with the More tree expanded.
// Hidden on phones (the bottom tab bar replaces it).
const SHOW = "hidden group-data-[expanded=true]/side:inline lg:inline";

export function Sidebar() {
  const expanded = useUiStore((s) => s.railExpanded);
  const setExpanded = useUiStore((s) => s.setRailExpanded);
  const logout = useLogout();
  const collapse = () => setExpanded(false);

  return (
    <aside
      data-expanded={expanded}
      aria-label="Main"
      className="group/side fixed inset-y-0 left-0 z-40 hidden w-16 flex-col border-r border-line bg-surface pt-[env(safe-area-inset-top)] data-[expanded=true]:w-64 data-[expanded=true]:shadow-lg md:flex lg:w-64 lg:shadow-none"
    >
      <div className="flex h-14 shrink-0 items-center gap-2 px-3">
        <Button
          variant="ghost"
          size="icon-touch"
          aria-label={expanded ? "Collapse menu" : "Expand menu"}
          onClick={() => setExpanded(!expanded)}
          className="text-ink lg:hidden"
        >
          {expanded ? (
            <PanelLeftClose className="size-5" aria-hidden />
          ) : (
            <PanelLeft className="size-5" aria-hidden />
          )}
        </Button>
        <span className={cn(SHOW, "truncate px-1 text-lg font-semibold lg:px-2")}>Deco Panel</span>
      </div>

      <nav
        aria-label="Sections"
        className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 pb-3"
      >
        {sections.map(({ to, label, icon: Icon }) => (
          <Link
            key={to}
            to={to}
            activeOptions={{ exact: to === "/", includeSearch: false }}
            onClick={collapse}
            title={label}
            // The expanded sidebar lists More as a heading with its tree below.
            className={cn(
              "flex min-h-11 items-center gap-3 rounded-full px-3 text-base font-medium text-ink outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring data-[status=active]:bg-brand-tonal data-[status=active]:text-brand-ink",
              to === "/more" && "group-data-[expanded=true]/side:mt-2 lg:mt-2",
            )}
          >
            <Icon className="size-5 shrink-0" aria-hidden />
            <span className={cn(SHOW, "truncate")}>{label}</span>
          </Link>
        ))}
        <div
          className="hidden px-1 pt-2 group-data-[expanded=true]/side:block lg:block"
          onClick={collapse}
        >
          <SidebarMenu />
        </div>
      </nav>

      <div className="flex shrink-0 flex-col gap-2 border-t border-line p-3">
        <ThemeSelect iconsOnly className="hidden group-data-[expanded=true]/side:flex lg:flex" />
        <Button
          variant="ghost"
          size="pill"
          onClick={() => logout.mutate()}
          title="Sign out"
          className="justify-start gap-3 px-3 font-normal text-ink-muted"
        >
          <LogOut className="size-5 shrink-0" aria-hidden />
          <span className={SHOW}>Sign out</span>
        </Button>
      </div>
    </aside>
  );
}
