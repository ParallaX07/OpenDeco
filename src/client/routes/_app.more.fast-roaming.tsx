import { createFileRoute } from "@tanstack/react-router";
import { FastRoamingScreen } from "@/features/wifi/ExtrasScreens";

export const Route = createFileRoute("/_app/more/fast-roaming")({ component: FastRoamingScreen });
