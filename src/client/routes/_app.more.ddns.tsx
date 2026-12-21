import { createFileRoute } from "@tanstack/react-router";
import { DdnsScreen } from "@/features/lan/DdnsScreen";

export const Route = createFileRoute("/_app/more/ddns")({ component: DdnsScreen });
