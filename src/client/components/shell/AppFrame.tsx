import { Outlet, useRouterState } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { useBulkToast } from "@/features/clients/useBulk";
import { SessionBanner } from "@/features/session/SessionBanner";
import { SessionDialogs } from "@/features/session/SessionDialogs";
import { RevertConfirm, useJobSync } from "@/features/jobs/WriteStatus";
import { useMediaQuery } from "@/hooks/useIsDesktop";
import { BottomTabs } from "./BottomTabs";
import { ModeChip } from "./ModeChip";
import { pageWidth } from "./nav";
import { cn } from "cn";

// Phones never show the sidebar, so they never download it.
const Sidebar = lazy(() => import("./Sidebar").then((m) => ({ default: m.Sidebar })));

// Phone: banner and mode on top, content, bottom tabs. Tablet: icon rail + the
// same top bar. Desktop: sidebar + top bar. The column is left aligned beside the
// sidebar; its width is set here (pageWidth). Write jobs show as toasts (useJobSync).
export function AppFrame() {
  useJobSync();
  useBulkToast();
  // Tailwind's `md`, where the sidebar appears. It is fixed over padding the
  // content already reserves, so arriving late moves nothing.
  const wide = useMediaQuery("(min-width: 768px)");
  const width = pageWidth(useRouterState({ select: (s) => s.location.pathname }));
  return (
    <div className="min-h-dvh bg-app text-ink">
      {wide ? (
        <Suspense fallback={null}>
          <Sidebar />
        </Suspense>
      ) : null}
      <div className="md:pl-16 lg:pl-64">
        <header className="sticky top-0 z-30 bg-app pt-[env(safe-area-inset-top)]">
          <div className={cn("flex items-center gap-4 px-4 py-1 md:px-8", width)}>
            <div className="min-w-0 flex-1">
              <SessionBanner />
            </div>
            <ModeChip />
          </div>
        </header>
        {/* Room for the phone's tab bar. */}
        <main className={cn("px-4 pb-30 md:px-8 md:pb-10", width)}>
          <Outlet />
        </main>
      </div>
      <div className="fixed inset-x-0 bottom-0 z-30 md:hidden">
        <BottomTabs />
      </div>
      <SessionDialogs />
      <RevertConfirm />
    </div>
  );
}
