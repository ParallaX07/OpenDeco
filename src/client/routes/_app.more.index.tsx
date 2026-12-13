import { createFileRoute } from "@tanstack/react-router";
import { LogOut } from "lucide-react";
import { ModeChip } from "@/components/shell/ModeChip";
import { ThemeSelect } from "@/components/shell/ThemeSelect";
import { TabTitle } from "@/components/PageHeader";
import { Item, ItemGroup } from "@/components/ui/item";
import { MoreMenu } from "@/features/more/MenuList";
import { useLogout } from "@/hooks/useLogout";

export const Route = createFileRoute("/_app/more/")({ component: More });

function More() {
  const logout = useLogout();
  return (
    <div className="max-w-160">
      <div className="flex items-center justify-between gap-3">
        <TabTitle>More</TabTitle>
        <ModeChip className="min-w-0 sm:hidden" />
      </div>
      <MoreMenu />
      <section aria-label="Appearance" className="mt-4 flex flex-col gap-3 md:hidden">
        <ThemeSelect />
        <ItemGroup className="gap-0 overflow-hidden rounded-2xl bg-surface">
          <Item
            size="row"
            render={<button type="button" onClick={() => logout.mutate()} />}
            className="font-medium text-ink hover:bg-surface-2"
          >
            <LogOut className="size-5" aria-hidden />
            Sign out
          </Item>
        </ItemGroup>
      </section>
    </div>
  );
}
