import { createFileRoute } from "@tanstack/react-router";
import { SipAlgScreen } from "@/features/lan/SwitchScreens";

export const Route = createFileRoute("/_app/more/sip-alg")({ component: SipAlgScreen });
