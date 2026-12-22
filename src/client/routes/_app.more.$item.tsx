import { createFileRoute } from "@tanstack/react-router";
import { ComingSoon } from "@/components/ComingSoon";
import { SubPageBar } from "@/components/PageHeader";
import { MenuCard } from "@/features/more/MenuList";
import { findMenuItem, parentOf } from "@/features/more/menu";

export const Route = createFileRoute("/_app/more/$item")({ component: MoreItem });

// Any More item without its own screen yet: its sub-list if it has one, and
// "coming" or "not on this Deco" for the rest.
function MoreItem() {
  const { item: id } = Route.useParams();
  const item = findMenuItem(id);
  const parent = parentOf(id);
  if (!item) {
    return (
      <div className="max-w-160">
        <SubPageBar title="Not found" />
        <p className="px-1 text-sm text-ink-muted">There is no feature with this name.</p>
      </div>
    );
  }
  return (
    <div className="max-w-160">
      <SubPageBar title={item.title} backTo={parent ? `/more/${parent.id}` : "/more"} />
      <div className="mt-2 flex flex-col gap-3">
        {item.children?.length ? <MenuCard items={item.children} label={item.title} /> : null}
        {item.status === "unavailable" ? (
          <p className="px-1 text-sm text-ink-muted">
            {item.note ??
              "Not on this Deco: this feature needs TP-Link's cloud or an account change, which the panel never does."}
          </p>
        ) : (
          !item.children?.length && (
            <ComingSoon message={`${item.title} is coming in a later version.`} />
          )
        )}
      </div>
    </div>
  );
}
