import type { LucideIcon } from "lucide-react";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { cn } from "@/lib/utils";

export interface FilterPill<V extends string> {
  value: V;
  label: string;
  icon: LucideIcon;
}

export function FilterPills<V extends string>({ pills, value, onValue }: { pills: ReadonlyArray<FilterPill<V>>; value: V; onValue: (value: V) => void }) {
  return (
    <ToggleGroup
      aria-label="Show"
      value={[value]}
      onValueChange={(v: unknown[]) => {
        const next = pills.find((p) => p.value === v[0]);
        if (next) onValue(next.value);
      }}
      className="flex w-fit flex-row items-center gap-2 rounded-lg"
    >
      {pills.map(({ value: v, label, icon: Mark }) => {
        const on = v === value;
        return (
          <Toggle
            key={v}
            value={v}
            aria-label={label}
            title={label}
            className={cn(
              "inline-flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-full text-sm font-semibold whitespace-nowrap transition-transform hover:text-foreground",
              on
                ? "bg-primary px-3 text-primary-foreground data-pressed:bg-primary data-pressed:text-primary-foreground"
                : "w-9 bg-loki-hover px-0 text-muted-foreground hover:bg-muted",
            )}
          >
            <Mark aria-hidden className="size-3.5" />
            {on && <span>{label}</span>}
          </Toggle>
        );
      })}
    </ToggleGroup>
  );
}
