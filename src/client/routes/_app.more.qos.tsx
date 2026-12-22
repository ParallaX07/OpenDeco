import { createFileRoute } from "@tanstack/react-router";
import { QosScreen } from "@/features/qos/QosScreen";

export const Route = createFileRoute("/_app/more/qos")({ component: QosScreen });
