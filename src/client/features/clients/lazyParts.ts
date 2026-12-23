// The client detail and the bulk bar carry the forms and dialogs, so they load
// apart from the list. Kept out of the route file: its top level runs on every page.
import { lazyDialog, lazyPart } from "@/lib/lazy";
import type { ClientSheetProps } from "./ClientSheet";

export const ClientDetail = lazyPart(() => import("./ClientDetail").then((m) => m.ClientDetail));
export const BulkBar = lazyPart(() => import("./BulkBar").then((m) => m.BulkBar));
export const ClientSheet = lazyDialog<ClientSheetProps>(() =>
  import("./ClientSheet").then((m) => m.ClientSheet),
);
