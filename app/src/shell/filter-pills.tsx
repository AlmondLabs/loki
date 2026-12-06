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
      className="flex w-full flex-row items-center gap-0.5 overflow-x-auto overflow-y-hidden no-scrollbar border-b border-loki-border px-2"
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
              "inline-flex h-8 shrink-0 cursor-default items-center justify-center gap-1 border-0 border-b-2 px-2 py-1 text-xs font-semibold whitespace-nowrap transition-colors",
              on ? "border-loki-fg bg-transparent text-loki-fg" : "border-transparent bg-transparent text-loki-muted hover:bg-loki-hover hover:text-loki-fg",
            )}
          >
            {on && <Mark aria-hidden className="size-3.5" />}
            <span>{label}</span>
          </Toggle>
        );
      })}
    </ToggleGroup>
  );
}
