import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

// Default export: the header (session banner, mode chip) loads it with React.lazy.
export default function NoticePopover(p: {
  open: boolean;
  onToggle: () => void;
  trigger: React.ReactElement;
  align?: "start" | "end";
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <Popover open={p.open} onOpenChange={(o) => o !== p.open && p.onToggle()}>
      <PopoverTrigger render={p.trigger} />
      <PopoverContent
        align={p.align ?? "start"}
        sideOffset={8}
        data-testid={p.testId ?? "session-banner-detail"}
        className="w-[min(32rem,calc(100vw-2rem))] gap-0 p-4"
      >
        {p.children}
      </PopoverContent>
    </Popover>
  );
}
