import { createFileRoute } from "@tanstack/react-router";
import { Ipv6Screen } from "@/features/ipv6/Ipv6Screen";

export const Route = createFileRoute("/_app/more/internet-ipv6")({ component: Ipv6Screen });
