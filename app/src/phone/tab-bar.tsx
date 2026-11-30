import { useLayoutEffect, useRef, type ReactNode } from "react";
import { countText } from "../components";
import { Icon, type IconName } from "./icons";
import { TABS, navigate, type Tab } from "./router";
import { PHONE_TYPE } from "./ui";

export function TabBar({ active, waiting, children }: { active: Tab | null; waiting: number; children?: ReactNode }) {
  const dock = useNavClearance();
  return (
    <div
      ref={dock}
      className="loki-phone-dock absolute inset-x-0 bottom-0 grid gap-2 pointer-events-none [&>*]:pointer-events-auto"
      style={{
        zIndex: "var(--phone-layer-nav)",
        padding:
          "0 calc(var(--phone-space-3) + var(--phone-safe-right)) max(var(--phone-space-3), var(--phone-safe-bottom)) calc(var(--phone-space-3) + var(--phone-safe-left))",
      }}
    >
      {children}
      <div className="flex items-stretch gap-2">
        <nav aria-label="Primary" className="flex-1 min-w-0 grid grid-cols-4 p-1 border border-loki-glass-edge rounded-full glass shadow-float">
          {TABS.map((t) => {
            const n = t === "flow" ? waiting : 0;
            return (
              <button
                key={t}
                type="button"
                className="relative grid justify-items-center content-center gap-0.5 min-w-11 min-h-13 py-1 px-0 border-0 rounded-full bg-transparent text-loki-muted cursor-pointer transition active:scale-95 active:bg-loki-hover aria-[current=page]:bg-phone-nav-active aria-[current=page]:text-loki-fg"
                onClick={() => navigate({ kind: "tab", tab: t })}
                aria-label={navLabel(t, n)}
                aria-current={t === active ? "page" : undefined}
              >
                <span className="relative grid place-items-center w-7 h-6">
                  <Icon name={TAB_ICON[t]} size={24} />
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
                  {TAB_LABEL[t]}
                </span>
              </button>
            );
          })}
        </nav>
        <button
          type="button"
          className="flex-none grid place-items-center w-15 min-h-11 p-0 border border-loki-glass-edge rounded-full glass shadow-float text-loki-fg cursor-pointer transition active:scale-95 active:bg-loki-hover"
          aria-label="Search"
          onClick={() => navigate({ kind: "search" })}
        >
          <Icon name="search" size={24} />
        </button>
      </div>
    </div>
  );
}

export const TAB_LABEL: Record<Tab, string> = { home: "Home", flow: "Flow", agents: "Agents", more: "More" };
const TAB_ICON: Record<Tab, IconName> = { home: "home", flow: "inbox", agents: "agents", more: "more" };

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
