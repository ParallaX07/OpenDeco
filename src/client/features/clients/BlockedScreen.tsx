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
  ItemGroup,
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
      <div className="flex items-center justify-between px-1">
        <h2 className="text-[13px] font-semibold text-ink-muted">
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
              <ItemMedia variant="circle" className="bg-brand-tonal text-brand-ink">
                <TypeIcon type={c.type} />
              </ItemMedia>
              <ItemContent className="min-w-0 gap-0">
                <ItemTitle className="w-full text-base">{name}</ItemTitle>
                <ItemDescription className="line-clamp-none text-ink-muted tabular-nums break-all">
                  MAC: {showMac(c.mac, reveal)}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  variant="secondary"
                  size="pill"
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
    <div className="max-w-160">
      <SubPageBar title="Block List" />
      <Freshness
        readAt={q.data?.readAt}
        stale={q.data?.stale || q.isError}
        refreshing={q.data?.refreshing && !q.isError}
      />
      {q.isPending ? (
        <ItemGroup
          className="gap-0 divide-y divide-line overflow-hidden rounded-2xl bg-surface"
          aria-busy="true"
        >
          {[0, 1, 2].map((i) => (
            <Item key={i} size="row">
              <Skeleton className="h-4 w-1/2" />
            </Item>
          ))}
        </ItemGroup>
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
