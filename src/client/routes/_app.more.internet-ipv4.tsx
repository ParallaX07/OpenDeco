import { createFileRoute } from "@tanstack/react-router";
import { Ipv4Screen } from "@/features/wan/Ipv4Screen";

export const Route = createFileRoute("/_app/more/internet-ipv4")({ component: Ipv4Screen });
