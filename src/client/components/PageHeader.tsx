import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { ChevronLeft } from "lucide-react";

const TITLE = "text-[26px] leading-8 font-[550] tracking-[-0.025em]";

// Tab roots: the title alone. Screens put their actions beside it.
export function TabTitle({ children }: { children: React.ReactNode }) {
  return (
    <h1 data-slot="page-header" className={`py-3 ${TITLE}`}>
      {children}
    </h1>
  );
}

// Sub-pages: back chevron up to lg (the sidebar replaces it there).
export function SubPageBar({ title, backTo = "/more" }: { title: string; backTo?: string }) {
  return (
    <div data-slot="page-header" className="-ml-2 flex min-h-14 items-center gap-1 lg:ml-0">
      <Button
        variant="ghost"
        size="icon-touch"
        nativeButton={false}
        render={<Link to={backTo} />}
        aria-label="Back"
        className="text-ink lg:hidden"
      >
        <ChevronLeft className="size-6" aria-hidden />
      </Button>
      <h1 title={title} className={`min-w-0 truncate ${TITLE}`}>
        {title}
      </h1>
    </div>
  );
}
