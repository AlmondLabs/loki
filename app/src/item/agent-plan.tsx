import { Collapsible } from "@base-ui/react/collapsible";
import { CheckCircle2Icon, ChevronsUpDownIcon, CircleDotIcon, CircleIcon } from "lucide-react";
import type { PlanItem } from "../../../core/attention/transcript.ts";
import { Button } from "@/ui/button";
import { cn } from "@/lib/utils";

const MARK: Record<PlanItem["status"], { Icon: typeof CircleIcon; className: string; word: string }> = {
  completed: { Icon: CheckCircle2Icon, className: "text-loki-positive", word: "done" },
  in_progress: { Icon: CircleDotIcon, className: "text-foreground", word: "under way" },
  pending: { Icon: CircleIcon, className: "text-muted-foreground", word: "not started" },
};

export const planProgress = (items: readonly PlanItem[]): string => `${items.filter((i) => i.status === "completed").length} of ${items.length} done`;

export function AgentPlan({ items }: { items: readonly PlanItem[] }) {
  return (
    <Collapsible.Root
      data-plan
      defaultOpen={false}
      className="flex flex-col gap-2 overflow-hidden rounded-xl bg-card py-3 text-sm text-card-foreground ring-1 ring-foreground/10"
    >
      <div className="flex items-start justify-between gap-1 px-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="text-sm leading-snug font-semibold">Plan</div>
          <div className="text-xs text-balance text-muted-foreground">{planProgress(items)}</div>
        </div>
        <Collapsible.Trigger className="size-7" render={<Button size="icon" variant="ghost" />}>
          <ChevronsUpDownIcon className="size-4" />
          <span className="sr-only">Toggle plan</span>
        </Collapsible.Trigger>
      </div>
      <Collapsible.Panel className="px-4">
        <ol className="m-0 flex list-none flex-col gap-2 p-0">
          {items.map((item, i) => {
            const mark = MARK[item.status];
            return (
              <li key={i} data-status={item.status} className={cn("flex items-start gap-2 text-sm", item.status === "completed" && "text-muted-foreground")}>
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
