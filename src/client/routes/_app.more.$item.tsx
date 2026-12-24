import { createFileRoute, redirect } from "@tanstack/react-router";
import { ComingSoon } from "@/components/ComingSoon";
import { SubPageBar } from "@/components/PageHeader";
import { SectionLabel } from "@/features/ipv6/rows";
import { MenuCard } from "@/features/more/MenuList";
import { findMenuItem, parentOf, type MenuItem } from "@/features/more/menu";

export const Route = createFileRoute("/_app/more/$item")({
  // NAT Forwarding was a level of its own; its rows now sit on Advanced.
  beforeLoad: ({ params }) => {
    if (params.item === "nat-forwarding") {
      throw redirect({ to: "/more/$item", params: { item: "advanced" }, replace: true });
    }
  },
  component: MoreItem,
});

// A parent's rows under their section labels.
function SubMenu({ items, label }: { items: MenuItem[]; label: string }) {
  return [...new Set(items.map((i) => i.section))].map((s) => (
    <section key={s ?? ""} aria-label={s ?? label} className="flex flex-col gap-2">
      {s ? <SectionLabel>{s}</SectionLabel> : null}
      <MenuCard plain items={items.filter((i) => i.section === s)} />
    </section>
  ));
}

// Any More item without its own screen yet: its sub-list if it has one, and
// "coming" or "not on this Deco" for the rest.
function MoreItem() {
  const { item: id } = Route.useParams();
  const item = findMenuItem(id);
  const parent = parentOf(id);
  if (!item) {
    return (
      <div>
        <SubPageBar title="Not found" />
        <p className="text-[13px] text-ink-muted">There is no feature with this name.</p>
      </div>
    );
  }
  return (
    <div>
      <SubPageBar title={item.title} backTo={parent ? `/more/${parent.id}` : "/more"} />
      <div className="flex flex-col gap-3">
        {item.children?.length ? <SubMenu items={item.children} label={item.title} /> : null}
        {item.status === "unavailable" ? (
          <p className="text-[13px] text-ink-muted">
            {item.note ?? "Needs TP-Link's cloud or an account change."}
          </p>
        ) : (
          !item.children?.length && <ComingSoon rows={0} message="Coming in a later version." />
        )}
      </div>
    </div>
  );
}
