import { createFileRoute } from "@tanstack/react-router";
import { IotScreen } from "@/features/wifi/IotScreen";

export const Route = createFileRoute("/_app/more/iot-network")({ component: IotScreen });
