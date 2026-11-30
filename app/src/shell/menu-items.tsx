import { useRef, type ButtonHTMLAttributes, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { Menu as MenuPrimitive, type MenuPositionerProps } from "@base-ui/react/menu";
import { Meta } from "../components";
import { cx } from "../components/parts";
import { lastInput } from "../kit/motion";
import { formatKeys } from "./keymap";
import { tidyEntries, type MenuEntry } from "./native-menu";
import { CheckIcon } from "lucide-react";
import { Glyph } from "../shared/icons";

export const MENU_POPUP_CLS =
  "z-toast max-h-(--available-height) w-(--anchor-width) min-w-32 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-float ring-1 ring-foreground/10 duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:overflow-hidden data-closed:fade-out-0 data-closed:zoom-out-95";
export const MENU_ITEM_CLS =
  "group/dropdown-menu-item relative flex cursor-default items-center justify-between gap-3 rounded-md px-2 py-1 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";
export const MENU_SHORTCUT_CLS = "ml-auto text-xs text-muted-foreground group-focus/dropdown-menu-item:text-accent-foreground";
export const MENU_SEP_CLS = "-mx-1 my-1 h-px bg-border";

export function MenuContent({
  align = "start",
  side = "bottom",
  sideOffset = 4,
  anchor,
  className,
  ...props
}: Omit<MenuPrimitive.Popup.Props, "className"> & Pick<MenuPrimitive.Positioner.Props, "align" | "side" | "sideOffset" | "anchor"> & { className?: string }) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner className="isolate z-toast" align={align} side={side} sideOffset={sideOffset} anchor={anchor}>
        <MenuPrimitive.Popup data-slot="dropdown-menu-content" className={cx(MENU_POPUP_CLS, className)} {...props} />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export function MenuSeparator(props: ComponentProps<typeof MenuPrimitive.Separator>) {
  return <MenuPrimitive.Separator className={MENU_SEP_CLS} {...props} />;
}

export function MenuItems({ entries }: { entries: MenuEntry[] }) {
  const tidy = tidyEntries(entries);
  const icons = tidy.some((e) => e.type === "item" && e.icon);
  let previous = "start";
  return tidy.map((e) => {
    if (e.type === "separator") return <MenuSeparator key={`sep-after-${previous}`} />;
    previous = e.id;
    if (e.type === "submenu")
      return (
        <MenuPrimitive.Group key={e.id} aria-label={e.label}>
          <MenuPrimitive.GroupLabel className="px-2 py-1 text-xs font-semibold text-muted-foreground">{e.label}</MenuPrimitive.GroupLabel>
          <MenuItems entries={e.items} />
        </MenuPrimitive.Group>
      );
    const choice = e.checked !== undefined;
    return (
      <MenuPrimitive.Item
        key={e.id}
        // Outside (Base UI): a role and aria-checked given here win over its own, so a choice in a picker says it is one.
        role={choice ? "menuitemradio" : "menuitem"}
        aria-checked={choice ? e.checked : undefined}
        disabled={e.disabled}
        title={e.hint}
        className={`${MENU_ITEM_CLS} data-disabled:pointer-events-auto`}
        onClick={() => e.run()}
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          {icons && (
            <span className="inline-grid size-4 flex-none place-items-center [&_svg]:size-4 [&_svg]:stroke-[1.75]">{e.icon && <e.icon aria-hidden />}</span>
          )}
          <span>
            {e.label}
            {e.detail && <Meta> {e.detail}</Meta>}
          </span>
        </span>
        {choice && e.checked ? (
          <span aria-hidden className="text-loki-accent">
            <Glyph icon={CheckIcon} />
          </span>
        ) : (
          e.keys && <span className={MENU_SHORTCUT_CLS}>{formatKeys(e.keys)}</span>
        )}
      </MenuPrimitive.Item>
    );
  });
}

export function DrawnMenu({
  label,
  entries,
  open,
  onOpenChange,
  trigger,
  at,
  opener,
  anchor = "right",
  side = "below",
  width = 260,
}: {
  label: string;
  entries: MenuEntry[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: ReactElement<ButtonHTMLAttributes<HTMLButtonElement>>;
  at?: { x: number; y: number };
  opener?: () => HTMLElement | null;
  anchor?: "left" | "right";
  side?: "below" | "above";
  width?: number;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const grows = open && lastInput() === "pointer";
  const point: MenuPositionerProps["anchor"] = at ? { getBoundingClientRect: () => DOMRect.fromRect({ x: at.x, y: at.y, width: 0, height: 0 }) } : undefined;
  const content: ReactNode = (
    <MenuContent
      ref={popup}
      aria-label={label}
      anchor={point}
      side={side === "above" ? "top" : "bottom"}
      align={at || anchor === "left" ? "start" : "end"}
      sideOffset={at ? 0 : 6}
      finalFocus={() => {
        const a = document.activeElement;
        if (a && a !== document.body && !popup.current?.contains(a)) return false;
        return opener?.() ?? triggerRef.current ?? true;
      }}
      className={cx("loki-popover loki-popover--anchored", !grows && "data-open:animate-none")}
      style={{ width }}
    >
      <MenuItems entries={entries} />
    </MenuContent>
  );
  return (
    <MenuPrimitive.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      {trigger && <MenuPrimitive.Trigger ref={triggerRef} render={trigger} />}
      {content}
    </MenuPrimitive.Root>
  );
}
