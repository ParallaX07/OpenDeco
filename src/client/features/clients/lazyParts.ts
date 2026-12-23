// The client detail and the bulk bar carry the forms and dialogs, so they load
// apart from the list. Kept out of the route file: its top level runs on every page.
import { lazy } from "react";
import { lazyDialog, preloadOnInput } from "@/lib/lazy";
import type { ClientSheetProps } from "./ClientSheet";

const loadDetail = () => import("./ClientDetail").then((m) => ({ default: m.ClientDetail }));
const loadBulk = () => import("./BulkBar").then((m) => ({ default: m.BulkBar }));

export const ClientDetail = lazy(loadDetail);
export const BulkBar = lazy(loadBulk);
export const ClientSheet = lazyDialog<ClientSheetProps>(() =>
  import("./ClientSheet").then((m) => m.ClientSheet),
);
preloadOnInput(loadDetail);
preloadOnInput(loadBulk);
