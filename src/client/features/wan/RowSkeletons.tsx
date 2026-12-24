import { Item } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Card } from "@/features/ipv6/rows";

// Stands in for row groups while the first read loads: one number per group.
export function RowSkeletons({ groups }: { groups: number[] }) {
  return (
    <div className="flex flex-col gap-7" aria-busy="true">
      {groups.map((rows, i) => (
        <Card key={i}>
          {Array.from({ length: rows }, (_, j) => (
            <Item key={j} size="row">
              <Skeleton className="h-4 w-1/2" />
            </Item>
          ))}
        </Card>
      ))}
    </div>
  );
}
