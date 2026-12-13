import { createFileRoute } from "@tanstack/react-router";
import { MacCloneScreen } from "@/features/wan/AdvancedScreens";

export const Route = createFileRoute("/_app/more/mac-clone")({ component: MacCloneScreen });
