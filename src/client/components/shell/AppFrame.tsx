import { Outlet } from "@tanstack/react-router";
import { useBulkToast } from "@/features/clients/useBulk";
import { SessionBanner } from "@/features/session/SessionBanner";
import { SessionDialogs } from "@/features/session/SessionDialogs";
import { RevertConfirm, useJobSync } from "@/features/jobs/WriteStatus";
import { BottomTabs } from "./BottomTabs";
import { ModeChip } from "./ModeChip";
import { Sidebar } from "./Sidebar";

// Phone: banner on top, content, bottom tabs. Tablet: icon rail + the same
// top bar. Desktop: sidebar + top bar (banner left, mode right). Write jobs
// show as toasts (useJobSync).
export function AppFrame() {
  useJobSync();
  useBulkToast();
  return (
    <div className="min-h-dvh bg-app text-ink">
      <Sidebar />
      <div className="md:pl-16 lg:pl-64">
        <header className="sticky top-0 z-30 bg-app pt-[env(safe-area-inset-top)]">
          <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-2 md:px-6 lg:px-8">
            <div className="min-w-0 flex-1">
              <SessionBanner />
            </div>
            <ModeChip className="hidden max-w-1/2 sm:inline-flex" />
          </div>
        </header>
        {/* Room for the phone's tab bar. */}
        <main className="mx-auto max-w-7xl px-4 pt-2 pb-30 md:px-6 md:pb-10 lg:px-8">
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
