import type { BlockedView } from "@shared/schemas/clients";
import { Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import { Freshness } from "@/components/Freshness";
import { SubPageBar } from "@/components/PageHeader";
import { Unavailable } from "@/components/shell/Unavailable";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { WritesOffNote } from "@/components/WritesOffNote";
import { useWritesOn } from "@/hooks/useWritesOn";
import { Card } from "@/features/ipv6/rows";
import { showMac, TypeIcon } from "./clientUi";
import { useBlocked, useUnblock } from "./useClientActions";

export function BlockedList(p: {
  view: BlockedView;
  writesOn: boolean;
  pending: boolean;
  onUnblock: (mac: string) => void;
}) {
  const [reveal, setReveal] = useState(false);
  return (
    <section aria-label="Blocked clients" className="flex flex-col gap-2">
      <div className="flex items-center justify-between border-b border-line pb-2">
        <h2 className="text-sm font-medium text-ink-muted">
          Blocked devices ({p.view.clients.length}
          {p.view.maxCount !== null ? ` of ${p.view.maxCount}` : ""})
        </h2>
        <Button
          variant="ghost"
          size="icon-touch"
          onClick={() => setReveal((v) => !v)}
          aria-label={reveal ? "Hide MACs" : "Show MACs"}
          aria-pressed={reveal}
        >
          {reveal ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
        </Button>
      </div>
      <WritesOffNote area="clients" show={!p.writesOn} />
      <Card>
        {p.view.clients.length === 0 && (
          <Empty>
            <EmptyDescription>No blocked devices.</EmptyDescription>
          </Empty>
        )}
        {p.view.clients.map((c) => {
          const name = c.meta?.alias || c.name || "Unknown device";
          return (
            <Item key={c.mac} size="row">
              <ItemMedia variant="icon">
                <TypeIcon type={c.type} />
              </ItemMedia>
              <ItemContent className="min-w-0 gap-0">
                <ItemTitle className="w-full">
                  <span className="truncate" title={name}>
                    {name}
                  </span>
                </ItemTitle>
                <ItemDescription className="line-clamp-none break-all tabular-nums">
                  MAC: {showMac(c.mac, reveal)}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  variant="secondary"
                  className="h-11"
                  disabled={!p.writesOn || p.pending}
                  aria-label={`Unblock ${name}`}
                  onClick={() => p.onUnblock(c.mac)}
                >
                  Unblock
                </Button>
              </ItemActions>
            </Item>
          );
        })}
      </Card>
    </section>
  );
}

export function BlockedScreen() {
  const q = useBlocked();
  const writesOn = useWritesOn("clients");
  const unblock = useUnblock();
  return (
    <div>
      <SubPageBar title="Block List" />
      <Freshness
        readAt={q.data?.readAt}
        stale={q.data?.stale || q.isError}
        refreshing={q.data?.refreshing && !q.isError}
      />
      {q.isPending ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <div className="flex h-13 items-center border-b border-line">
            <Skeleton className="h-4 w-32" />
          </div>
          <Card>
            {[0, 1, 2].map((i) => (
              <Item key={i} size="row" className="h-[3.625rem]">
                <Skeleton className="h-4 w-1/2" />
              </Item>
            ))}
          </Card>
        </div>
      ) : q.data ? (
        <BlockedList
          view={q.data}
          writesOn={writesOn}
          pending={unblock.isPending}
          onUnblock={(mac) => unblock.mutate({ mac })}
        />
      ) : (
        <Unavailable error={q.error} />
      )}
    </div>
  );
}
