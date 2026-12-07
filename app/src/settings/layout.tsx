import { useState } from "react";
import { Select as SelectPrimitive } from "@base-ui/react/select";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { sentence } from "../components";

export function Fact({ label, value, mono = false }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-baseline gap-6" style={{ padding: "12px 0" }}>
      <div className="flex-none" style={{ minWidth: 120, fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--loki-fg)" }}>
        {label}
      </div>
      <div
        className={cn(mono && "loki-mono", "flex-1 min-w-0")}
        style={{
          textAlign: "right",
          color: "var(--loki-fg)",
          fontSize: mono ? "var(--text-xs)" : "var(--text-sm)",
          lineHeight: 1.5,
          overflowWrap: "anywhere",
        }}
      >
        {value}
      </div>
    </div>
  );
}

export const SETTINGS_BLOCK_CLS = "grid gap-1";

export function Block({ title, help, children }: { title?: string; help?: string; children: React.ReactNode }) {
  return (
    <section className="grid">
      {title && <h4 className="m-0 mb-2 border-b border-loki-border pb-2 text-sm font-semibold text-loki-fg">{title}</h4>}
      <div className={SETTINGS_BLOCK_CLS}>{children}</div>
      {help && (
        <div className="loki-meta loki-meta--wrap" style={{ marginTop: 8, lineHeight: 1.45 }}>
          {sentence(help)}
        </div>
      )}
    </section>
  );
}

export function Setting({ label, help, mono = false, children }: { label: string; help?: React.ReactNode; mono?: boolean; children?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-6" style={{ padding: "12px 0", minHeight: 32 }}>
      <div className="flex-1 min-w-0">
        <div
          className={mono ? "loki-mono" : undefined}
          style={
            mono
              ? { fontSize: "var(--text-xs)", color: "var(--loki-fg)", overflowWrap: "anywhere" }
              : { fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--loki-fg)" }
          }
        >
          {label}
        </div>
        {help && (
          <div className="loki-meta loki-meta--wrap" style={{ marginTop: 2, lineHeight: 1.45 }}>
            {help}
          </div>
        )}
      </div>
      {children !== undefined && <div className="flex-none flex items-center gap-2">{children}</div>}
    </div>
  );
}

export function PopUp<T extends string>({
  options,
  value,
  onPick,
  labels = {},
  label,
  fullWidth = false,
}: {
  options: readonly T[];
  value: T;
  onPick: (v: T) => void;
  labels?: Partial<Record<T, string>>;
  label: string;
  fullWidth?: boolean;
}) {
  const items = options.map((o) => ({ value: o, label: labels[o] ?? o }));
  return (
    <SelectPrimitive.Root
      items={items}
      value={value}
      onValueChange={(v) => {
        const picked = options.find((o) => o === v);
        if (picked) onPick(picked);
      }}
    >
      <SelectPrimitive.Trigger
        aria-label={label}
        className={cn(
          "flex h-7 w-fit max-w-full items-center justify-between gap-2 rounded-md border border-loki-border bg-loki-well px-2 text-xs whitespace-nowrap hover:bg-loki-hover select-none disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
          fullWidth ? "w-full min-w-0" : "min-w-24",
        )}
      >
        <SelectPrimitive.Value className="block min-w-0 flex-1 truncate text-left" />
        <SelectPrimitive.Icon render={<ChevronDownIcon className="pointer-events-none size-4 text-muted-foreground" />} />
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Positioner side="bottom" sideOffset={4} align={fullWidth ? "start" : "end"} alignItemWithTrigger={false} className="isolate z-toast">
          <SelectPrimitive.Popup className="relative isolate z-toast max-h-(--available-height) w-(--anchor-width) min-w-36 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg surface border p-1 text-popover-foreground shadow-float">
            <SelectPrimitive.List>
              {items.map((it) => (
                <SelectPrimitive.Item
                  key={it.value}
                  value={it.value}
                  className="relative flex w-full cursor-default items-center gap-2 rounded-md py-1 pr-8 pl-2 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
                >
                  <SelectPrimitive.ItemText className="block min-w-0 flex-1 truncate">{it.label}</SelectPrimitive.ItemText>
                  <SelectPrimitive.ItemIndicator
                    render={<span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center text-loki-accent" />}
                  >
                    <CheckIcon className="pointer-events-none" />
                  </SelectPrimitive.ItemIndicator>
                </SelectPrimitive.Item>
              ))}
            </SelectPrimitive.List>
          </SelectPrimitive.Popup>
        </SelectPrimitive.Positioner>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

export function Fold({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="grid">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-1 border-b border-loki-border pb-2 text-left"
      >
        <ChevronRightIcon aria-hidden className={cn("size-3.5 text-loki-muted transition-transform", open && "rotate-90")} />
        <span className="loki-title flex-1 text-sm">{title}</span>
      </button>
      {open && <div className={SETTINGS_BLOCK_CLS}>{children}</div>}
    </section>
  );
}
