// The client detail over the list: a bottom sheet, up to lg.
import type { ClientView } from "@shared/schemas/clients";
import { Freshness } from "@/components/Freshness";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { ClientDetail } from "./ClientDetail";

export type ClientSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  client: ClientView | undefined;
  // The list's read behind `client`.
  readAt?: number;
  stale?: boolean;
  refreshing?: boolean;
};

export function ClientSheet(p: ClientSheetProps) {
  return (
    <Sheet open={p.open} onOpenChange={p.onOpenChange}>
      <SheetContent>
        <SheetTitle className="sr-only">Client detail</SheetTitle>
        <Freshness readAt={p.readAt} stale={p.stale} refreshing={p.refreshing} />
        {p.client ? <ClientDetail key={p.client.mac} client={p.client} /> : null}
      </SheetContent>
    </Sheet>
  );
}
