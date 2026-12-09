import { createFileRoute } from "@tanstack/react-router";
import { GuestScreen } from "@/features/wifi/GuestScreen";

export const Route = createFileRoute("/_app/more/guest-network")({ component: GuestScreen });
