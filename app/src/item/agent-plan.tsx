import { Collapsible } from "@base-ui/react/collapsible";
import { CheckCircle2Icon, ChevronRightIcon, CircleDotIcon, CircleIcon, CircleMinusIcon, XCircleIcon } from "lucide-react";
import { useState } from "react";
import type { PlanItem } from "../../../core/attention/transcript.ts";
import { cn } from "@/lib/utils";

const MARK: Record<PlanItem["status"], { Icon: typeof CircleIcon; className: string; word: string }> = {
  completed: { Icon: CheckCircle2Icon, className: "text-loki-positive", word: "done" },
  in_progress: { Icon: CircleDotIcon, className: "text-foreground", word: "under way" },
  pending: { Icon: CircleIcon, className: "text-muted-foreground", word: "not started" },
  skipped: { Icon: CircleMinusIcon, className: "text-muted-foreground", word: "skipped" },
  failed: { Icon: XCircleIcon, className: "text-loki-negative", word: "failed" },
};

export const planProgress = (items: readonly PlanItem[]): string => `${items.filter((i) => i.status === "completed").length} of ${items.length} done`;

export function AgentPlan({ items, defaultOpen = false }: { items: readonly PlanItem[]; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Collapsible.Root
      data-plan
      open={open}
      onOpenChange={setOpen}
      className="flex flex-col gap-2 overflow-hidden rounded-lg border border-loki-border bg-loki-panel py-3 text-sm text-loki-fg"
    >
      <Collapsible.Trigger className="flex w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-4 py-0 text-left">
        <ChevronRightIcon className={`size-3.5 flex-none text-loki-muted transition-transform ${open ? "rotate-90" : "rotate-0"}`} />
        <span className="text-sm leading-snug font-semibold">Plan</span>
        <span className="ml-auto text-xs text-balance text-muted-foreground">{planProgress(items)}</span>
      </Collapsible.Trigger>
      <Collapsible.Panel className="px-4">
        <ol className="m-0 flex list-none flex-col gap-2 p-0 pl-4">
          {items.map((item, i) => {
            const mark = MARK[item.status];
            return (
              <li
                key={i}
                data-status={item.status}
                className={cn(
                  "flex items-start gap-2 text-sm",
                  (item.status === "completed" || item.status === "skipped") && "text-muted-foreground line-through",
                  item.status === "failed" && "text-loki-negative",
                )}
              >
                <mark.Icon aria-label={mark.word} className={cn("mt-0.5 size-4 shrink-0", mark.className)} />
                <span className="min-w-0">{item.content}</span>
              </li>
            );
          })}
        </ol>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
