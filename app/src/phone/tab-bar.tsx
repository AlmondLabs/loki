import { useLayoutEffect, useRef, type ReactNode } from "react";
import { countText } from "../components";
import { Icon, type IconName } from "./icons";
import { navigate, type Tab } from "./router";
import { PHONE_TYPE } from "./ui";

const NAV_ITEMS: ReadonlyArray<{ id: Tab | "search"; label: string; icon: IconName }> = [
  { id: "home", label: "Home", icon: "home" },
  { id: "flow", label: "Flow", icon: "inbox" },
  { id: "agents", label: "Agents", icon: "agents" },
  { id: "search", label: "Search", icon: "search" },
  { id: "more", label: "More", icon: "more" },
];

export function TabBar({ active, waiting, children }: { active: Tab | null; waiting: number; children?: ReactNode }) {
  const dock = useNavClearance();
  return (
    <div
      ref={dock}
      className="loki-phone-dock absolute inset-x-0 bottom-0 grid pointer-events-none [&>*]:pointer-events-auto"
      style={{ zIndex: "var(--phone-layer-nav)" }}
    >
      {children}
      <nav
        aria-label="Primary"
        className="grid grid-cols-5 border-t border-loki-border bg-loki-panel"
        style={{
          paddingLeft: "calc(var(--phone-space-1) + var(--phone-safe-left))",
          paddingRight: "calc(var(--phone-space-1) + var(--phone-safe-right))",
          paddingTop: "var(--phone-space-1)",
          paddingBottom: "max(var(--phone-space-1), var(--phone-safe-bottom))",
        }}
      >
        {NAV_ITEMS.map((item) => {
          const isSearch = item.id === "search";
          const n = item.id === "flow" ? waiting : 0;
          const label = isSearch ? "Search" : navLabel(item.id as Tab, n);
          const current = !isSearch && item.id === active;
          return (
            <button
              key={item.id}
              type="button"
              className="relative grid justify-items-center content-center gap-0.5 min-w-11 min-h-12 py-1 px-0 border-0 rounded-md bg-transparent text-loki-muted cursor-pointer transition active:scale-95 active:bg-loki-hover aria-[current=page]:bg-phone-nav-active aria-[current=page]:text-loki-fg"
              onClick={() => (isSearch ? navigate({ kind: "search" }) : navigate({ kind: "tab", tab: item.id as Tab }))}
              aria-label={label}
              aria-current={current ? "page" : undefined}
            >
              <span className="relative grid place-items-center w-7 h-6">
                <Icon name={item.icon} size={22} />
                {n > 0 && (
                  <span
                    key={n}
                    aria-hidden
                    className="loki-phone-nav-badge absolute -top-1 left-4 min-w-4 h-4 px-1 rounded-full bg-phone-unread text-phone-on-unread ring-2 ring-loki-panel font-bold leading-4 text-center tabular-nums"
                    style={PHONE_TYPE.tab}
                  >
                    {countText(n)}
                  </span>
                )}
              </span>
              <span aria-hidden className="max-w-full truncate font-bold leading-tight" style={PHONE_TYPE.tab}>
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}

export const TAB_LABEL: Record<Tab, string> = { home: "Home", flow: "Flow", agents: "Agents", more: "More" };

export const navLabel = (t: Tab, n: number): string => (n > 0 ? `${TAB_LABEL[t]}, ${countText(n)} waiting` : TAB_LABEL[t]);

function useNavClearance() {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const shell = el?.closest<HTMLElement>(".loki-phone-shell");
    if (!el || !shell) return;
    const measure = () =>
      shell.style.setProperty("--phone-nav-clearance", `${Math.max(0, Math.ceil(shell.getBoundingClientRect().bottom - el.getBoundingClientRect().top))}px`);
    measure();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    ro?.observe(shell);
    return () => {
      ro?.disconnect();
      shell.style.removeProperty("--phone-nav-clearance");
    };
  }, []);
  return ref;
}
