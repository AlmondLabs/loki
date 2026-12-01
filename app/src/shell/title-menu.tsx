import { useRef, useState } from "react";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { MENU_ITEM_CLS, MENU_POPUP_CLS, MENU_SHORTCUT_CLS, MenuContent, MenuSeparator } from "./menu-items";
import { cx } from "../components/parts";
import { keyboard, type Platform } from "../workspace/env";
import { lastInput } from "../kit/motion";
import { KEYMAP, formatKeys, keyFor, keysOf, labelOf, menuSpec, runAction, type Binding } from "./keymap";
import { ChevronRightIcon, MenuIcon } from "lucide-react";
import { Glyph } from "../shared/icons";

export interface TitleMenuEntry {
  id: string;
  label: string;
  keys: string | null;
}
export interface TitleMenuGroup {
  title: string;
  items: Array<TitleMenuEntry | { separator: true }>;
}

const HIDE = "window.hide";
const HIDE_BINDING: Binding = (() => {
  const b = KEYMAP.find((x) => x.id === HIDE);
  if (!b) throw new Error(`the keymap has no ${HIDE}`);
  return b;
})();

export function titleMenus(os: Platform = keyboard, map: Binding[] = KEYMAP, labels: Record<string, string> = {}): TitleMenuGroup[] {
  return menuSpec(map, os, labels).map((m) => ({
    title: m.title,
    items: m.items.map((it) => {
      if ("separator" in it) return it;
      const b = map.find((x) => x.id === it.id);
      const k = b && it.accelerator ? keysOf(b, os)[0] : undefined;
      return { id: it.id, label: it.label, keys: k ? formatKeys(k, os) : null };
    }),
  }));
}

export function runMenuItem(id: string): void {
  if (!runAction(id)) console.warn("loki: menu item without an action", id);
}

const keyBefore = (items: TitleMenuGroup["items"], i: number): string => {
  const before = i > 0 ? items[i - 1] : undefined;
  return before && !("separator" in before) ? before.id : "start";
};

export function TitleMenuItems({ groups, onPick, os = keyboard }: { groups: TitleMenuGroup[]; onPick: (id: string) => void; os?: Platform }) {
  return (
    <>
      {groups.map((g) => (
        <MenuPrimitive.SubmenuRoot key={g.title}>
          <MenuPrimitive.SubmenuTrigger
            data-menu={g.title}
            className="flex cursor-default items-center gap-1 rounded-md px-2 py-1 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground data-popup-open:bg-accent data-popup-open:text-accent-foreground data-open:bg-accent data-open:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            {g.title}
            <ChevronRightIcon className="ml-auto" />
          </MenuPrimitive.SubmenuTrigger>
          <MenuPrimitive.Portal>
            <MenuPrimitive.Positioner className="isolate z-toast" align="start" side="right" sideOffset={0}>
              <MenuPrimitive.Popup aria-label={g.title} className={`loki-popover ${MENU_POPUP_CLS} w-auto min-w-24`} style={{ minWidth: 260 }}>
                {g.items.map((it, i) =>
                  "separator" in it ? (
                    <MenuSeparator key={`sep-after-${keyBefore(g.items, i)}`} />
                  ) : (
                    <MenuPrimitive.Item key={it.id} data-menu-id={it.id} className={MENU_ITEM_CLS} onClick={() => onPick(it.id)}>
                      <span>{it.label}</span>
                      {it.keys && <span className={MENU_SHORTCUT_CLS}>{it.keys}</span>}
                    </MenuPrimitive.Item>
                  ),
                )}
              </MenuPrimitive.Popup>
            </MenuPrimitive.Positioner>
          </MenuPrimitive.Portal>
        </MenuPrimitive.SubmenuRoot>
      ))}
      <MenuSeparator />
      <MenuPrimitive.Item data-menu-id={HIDE} className={MENU_ITEM_CLS} onClick={() => onPick(HIDE)}>
        <span>{labelOf(HIDE_BINDING, os)}</span>
        <span className={MENU_SHORTCUT_CLS}>{keyFor(HIDE, os)}</span>
      </MenuPrimitive.Item>
    </>
  );
}

export function TitleMenu({ os = keyboard, labels = {}, className }: { os?: Platform; labels?: Record<string, string>; className?: string }) {
  const [open, setOpen] = useState(false);
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const grows = open && lastInput() === "pointer";
  return (
    <span className={cx("relative flex", className)}>
      <MenuPrimitive.Root open={open} onOpenChange={setOpen}>
        <MenuPrimitive.Trigger
          ref={trigger}
          render={
            <button
              type="button"
              className="grid h-full w-12 cursor-default place-items-center rounded-none border-0 bg-transparent p-0 text-loki-muted aria-expanded:bg-loki-hover aria-expanded:text-loki-fg hover:bg-loki-hover hover:text-loki-fg focus-visible:outline-2 focus-visible:outline-loki-accent focus-visible:-outline-offset-2 [.loki-browser-menu_&]:size-7 [.loki-browser-menu_&]:rounded-lg"
              aria-label="Menu"
              title="Menu"
            >
              <Glyph icon={MenuIcon} size={16} />
            </button>
          }
        />
        <MenuContent
          ref={popup}
          aria-label="loki"
          align="start"
          sideOffset={4}
          finalFocus={() => {
            const a = document.activeElement;
            if (a && a !== document.body && !popup.current?.contains(a)) return false;
            return trigger.current ?? true;
          }}
          className={cx("loki-popover loki-popover--anchored", !grows && "data-open:animate-none")}
          style={{ minWidth: 180 }}
        >
          <TitleMenuItems groups={titleMenus(os, KEYMAP, labels)} os={os} onPick={runMenuItem} />
        </MenuContent>
      </MenuPrimitive.Root>
    </span>
  );
}
