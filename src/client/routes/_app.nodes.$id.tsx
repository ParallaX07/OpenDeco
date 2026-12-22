import { createFileRoute } from "@tanstack/react-router";
import { NodeScreen } from "@/features/nodes/NodeScreen";

export const Route = createFileRoute("/_app/nodes/$id")({ component: NodeRoute });

function NodeRoute() {
  const { id } = Route.useParams();
  return <NodeScreen id={id} />;
}
