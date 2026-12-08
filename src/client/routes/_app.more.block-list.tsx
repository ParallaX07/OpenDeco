import { createFileRoute } from "@tanstack/react-router";
import { BlockedScreen } from "@/features/clients/BlockedScreen";

export const Route = createFileRoute("/_app/more/block-list")({ component: BlockedScreen });
