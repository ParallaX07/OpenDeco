import { Item, ItemGroup, ItemMedia } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";

// Placeholder body for a screen that lands in a later version. Skeleton rows
// are sized like a settings list so the page does not jump when it is built.
export function ComingSoon({ message, rows = 4 }: { message: string; rows?: number }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-ink-muted">{message}</p>
      <ItemGroup variant="bleed" aria-hidden>
        {Array.from({ length: rows }, (_, i) => (
          <Item key={i} size="row">
            <ItemMedia variant="icon">
              <Skeleton className="size-5" />
            </ItemMedia>
            <Skeleton className="h-4 w-1/2" />
          </Item>
        ))}
      </ItemGroup>
    </div>
  );
}
