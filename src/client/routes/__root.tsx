import { Outlet, createRootRoute } from "@tanstack/react-router";

export const Route = createRootRoute({
  component: () => (
    <div className="min-h-dvh bg-app pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-ink">
      <Outlet />
    </div>
  ),
});
