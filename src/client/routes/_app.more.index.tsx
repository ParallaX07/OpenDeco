import { createFileRoute, useRouter } from "@tanstack/react-router";
import { LogOut } from "lucide-react";
import { useEffect, useState } from "react";
import { ThemeSelect } from "@/components/shell/ThemeSelect";
import { TabTitle } from "@/components/PageHeader";
import { Item, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item";
import { MoreMenu } from "@/features/more/MenuList";
import { useLogout } from "@/hooks/useLogout";

export const Route = createFileRoute("/_app/more/")({ component: More });

// Where More was scrolled to when a row was opened, so coming back up from it returns there.
let leftAt = 0;

function More() {
  const logout = useLogout();
  const router = useRouter();
  // Still the previous screen while this one mounts. From another tab, start at the top.
  const [top] = useState(() =>
    router.state.resolvedLocation?.pathname.startsWith("/more/") ? leftAt : 0,
  );
  useEffect(() => {
    // After the router's own scroll to the top.
    const frame = requestAnimationFrame(() => window.scrollTo(0, top));
    return () => cancelAnimationFrame(frame);
  }, [top]);
  return (
    <div onClickCapture={() => (leftAt = window.scrollY)}>
      <TabTitle>More</TabTitle>
      <MoreMenu />
      <section aria-label="Appearance" className="mt-7 flex flex-col gap-3 md:hidden">
        <ThemeSelect />
        <ItemGroup variant="bleed">
          <Item
            size="row"
            render={<button type="button" onClick={() => logout.mutate()} />}
            className="text-left text-ink"
          >
            <ItemMedia variant="icon">
              <LogOut aria-hidden />
            </ItemMedia>
            <ItemTitle>Sign out</ItemTitle>
          </Item>
        </ItemGroup>
      </section>
    </div>
  );
}
