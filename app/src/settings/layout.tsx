import { useState } from "react";
import { Select as SelectPrimitive } from "@base-ui/react/select";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button, sentence } from "../components";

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

export const SETTINGS_BLOCK_CLS = "rounded-xl border border-loki-border bg-loki-bg px-3 divide-y divide-loki-border";

export function Block({ title, help, children }: { title?: string; help?: string; children: React.ReactNode }) {
  return (
    <section className="grid">
      {title && (
        <h4 className="loki-title" style={{ margin: "0 0 8px", fontSize: "var(--text-sm)" }}>
          {title}
        </h4>
      )}
      <div className={SETTINGS_BLOCK_CLS}>{children}</div>
      {help && (
        <div className="loki-meta loki-meta--wrap" style={{ marginTop: 8, paddingInline: 12, lineHeight: 1.45 }}>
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

export function Segmented<T extends string>({
  options,
  value,
  onPick,
  labels = {},
  label,
}: {
  options: readonly T[];
  value: T;
  onPick: (v: T) => void;
  labels?: Partial<Record<T, string>>;
  label: string;
}) {
  return (
    <span role="group" aria-label={label} className="inline-flex gap-0.5 rounded-lg border-0 bg-loki-hover p-0.5">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          aria-pressed={value === o}
          onClick={() => onPick(o)}
          className="cursor-pointer rounded-md border border-transparent bg-transparent px-3 font-sans text-xs font-normal whitespace-nowrap text-loki-muted transition-colors [&:hover:not([aria-pressed=true])]:text-loki-fg aria-[pressed=true]:bg-loki-segment aria-[pressed=true]:font-semibold aria-[pressed=true]:text-loki-fg aria-[pressed=true]:shadow-low"
          style={{ minHeight: 26 }}
        >
          {labels[o] ?? o}
        </button>
      ))}
    </span>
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
          "flex h-7 w-fit max-w-full items-center justify-between gap-2 rounded-sm border border-transparent bg-loki-segment py-2 pr-2 pl-2 text-sm whitespace-nowrap shadow-low ring-1 ring-loki-glass-edge select-none disabled:cursor-not-allowed disabled:opacity-50 dark:bg-loki-segment [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
          fullWidth ? "w-full min-w-0" : "min-w-24",
        )}
      >
        <SelectPrimitive.Value className="block min-w-0 flex-1 truncate text-left" />
        <SelectPrimitive.Icon render={<ChevronDownIcon className="pointer-events-none size-4 text-muted-foreground" />} />
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Positioner side="bottom" sideOffset={4} align="center" alignItemWithTrigger className="isolate z-toast">
          <SelectPrimitive.Popup className="relative isolate z-toast max-h-(--available-height) w-(--anchor-width) min-w-36 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover text-popover-foreground shadow-float ring-1 ring-foreground/10">
            <SelectPrimitive.List>
              {items.map((it) => (
                <SelectPrimitive.Item
                  key={it.value}
                  value={it.value}
                  className="relative flex w-full cursor-default items-center gap-2 rounded-md py-1 pr-8 pl-2 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
                >
                  <SelectPrimitive.ItemText className="block min-w-0 flex-1 truncate">{it.label}</SelectPrimitive.ItemText>
                  <SelectPrimitive.ItemIndicator render={<span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center" />}>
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
      <div className="flex items-center gap-2">
        <h4 className="loki-title flex-1" style={{ margin: 0, fontSize: "var(--text-sm)" }}>
          {title}
        </h4>
        <Button size="sm" bare onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Hide" : "Show"}
        </Button>
      </div>
      {open && <div className={SETTINGS_BLOCK_CLS}>{children}</div>}
    </section>
  );
}
