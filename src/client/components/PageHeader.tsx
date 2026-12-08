import { Link } from "@tanstack/react-router";
import { ChevronLeft } from "lucide-react";

// Tab roots: large title.
export function TabTitle({ children }: { children: React.ReactNode }) {
  return <h1 className="py-3 text-3xl leading-tight font-bold tracking-tight">{children}</h1>;
}

// Sub-pages: app bar with back chevron up to lg (the sidebar replaces it there).
export function SubPageBar({ title, backTo = "/more" }: { title: string; backTo?: string }) {
  return (
    <div className="-ml-2 flex items-center gap-1 py-1">
      <Link
        to={backTo}
        aria-label="Back"
        className="grid size-11 shrink-0 place-items-center rounded-full text-ink outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
      >
        <ChevronLeft className="size-6" aria-hidden />
      </Link>
      <h1 className="min-w-0 truncate text-xl font-semibold lg:ml-2 lg:text-2xl">{title}</h1>
    </div>
  );
}
