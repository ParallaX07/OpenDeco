import { createFileRoute } from "@tanstack/react-router";
import { LogOut } from "lucide-react";
import { ModeChip } from "@/components/shell/ModeChip";
import { ThemeSelect } from "@/components/shell/ThemeSelect";
import { TabTitle } from "@/components/PageHeader";
import { MoreMenu } from "@/features/more/MenuList";
import { useLogout } from "@/hooks/useLogout";

export const Route = createFileRoute("/_app/more/")({ component: More });

function More() {
  const logout = useLogout();
  return (
    <div className="max-w-160">
      <div className="flex items-center justify-between gap-3">
        <TabTitle>More</TabTitle>
        <ModeChip className="sm:hidden" />
      </div>
      <MoreMenu />
      <section aria-label="Appearance" className="mt-4 flex flex-col gap-3 md:hidden">
        <ThemeSelect />
        <button
          type="button"
          onClick={() => logout.mutate()}
          className="flex min-h-14 items-center gap-3 rounded-2xl bg-surface px-4 text-base font-medium text-ink outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <LogOut className="size-5" aria-hidden />
          Sign out
        </button>
      </section>
    </div>
  );
}
