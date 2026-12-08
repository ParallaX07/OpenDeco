import { createFileRoute } from "@tanstack/react-router";
import { ReservationsScreen } from "@/features/clients/ReservationsScreen";

export const Route = createFileRoute("/_app/more/address-reservation")({
  component: ReservationsScreen,
});
