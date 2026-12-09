import { createFileRoute } from "@tanstack/react-router";
import { BeamformingScreen } from "@/features/wifi/ExtrasScreens";

export const Route = createFileRoute("/_app/more/beamforming")({ component: BeamformingScreen });
