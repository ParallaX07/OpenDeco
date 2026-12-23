import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { NoticeTrigger } from "./NoticeTrigger";

// Default export: SessionBannerView loads it with React.lazy.
export default function NoticePopover(p: {
  open: boolean;
  onToggle: () => void;
  title: string;
  extra: number;
  children: React.ReactNode;
}) {
  return (
    <Popover open={p.open} onOpenChange={(o) => o !== p.open && p.onToggle()}>
      <PopoverTrigger render={<NoticeTrigger title={p.title} extra={p.extra} />} />
      <PopoverContent
        align="start"
        sideOffset={8}
        data-testid="session-banner-detail"
        className="w-[min(40rem,calc(100vw-2rem))] gap-0 rounded-2xl border border-line bg-surface p-3 shadow-lg"
      >
        {p.children}
      </PopoverContent>
    </Popover>
  );
}
