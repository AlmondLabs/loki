import { useEffect, useState, type ReactNode } from "react";
import { SEGMENTS } from "./shortcuts";
import { LAYER } from "../kit/layers";
import { countText } from "../components";
import { inDesktop, platform, type Platform } from "../workspace/env";
import { currentWindow, invoke } from "./desktop";
import { ariaShortcut, keyFor, type Segment } from "./keymap";
import { TitleMenu } from "./title-menu";
import { PanelLeftIcon } from "lucide-react";
import { Glyph, Icon, type IconName } from "../shared/icons";
import { columnsStore } from "./columns";
import { loadSidebar, saveSidebar, toggleFold, type SidebarPref } from "./sidebar-model";

export function titlebarHeight(shell: boolean = inDesktop, os: Platform = platform): number {
  return !shell ? 0 : os === "macos" ? 28 : 32;
}
export const TITLEBAR_HEIGHT = titlebarHeight();

export const SIDEBAR_INSET = 0;
export const SIDEBAR_HEAD = 44;
/**
 * The Mac window's traffic lights, in px from its top-left corner: the close button's left edge, the zoom button's
 * right edge and the buttons' centre line. AppKit lays them out itself in the window's title bar, the shell's
 * `traffic_lights` command says where, and the page puts its toolbar row on them, read at boot (`adoptTrafficLights`);
 * until then these are where a 52 pt unified title bar has them.
 */
export const TRAFFIC_LIGHTS = { left: 20, right: 74, middle: 26 };
export async function adoptTrafficLights(ask: () => Promise<unknown> = () => invoke("traffic_lights")): Promise<void> {
  const said = await ask().catch(() => null);
  if (typeof said !== "object" || said === null) return;
  const { left, right, middle } = said as Record<string, unknown>;
  if (typeof left === "number" && typeof right === "number" && typeof middle === "number" && right > left && middle > 0) {
    Object.assign(TRAFFIC_LIGHTS, { left: Math.round(left), right: Math.round(right), middle: Math.round(middle) });
  }
}
const LIGHTS_GAP = 18;
export function sidebarToggleLeft(shell: boolean = inDesktop, os: Platform = platform): number {
  return shell && os === "macos" ? TRAFFIC_LIGHTS.right + LIGHTS_GAP : 16;
}
export const PLACES_INSET = 12;
export const PLACE_PADDING = 8;
const TOGGLE = { box: 28, symbolInset: 5 };
export function sidebarToggleLeftShown(sidebarWidth: number, shell: boolean = inDesktop, os: Platform = platform): number {
  if (!(shell && os === "macos")) return sidebarToggleLeft(shell, os);
  return SIDEBAR_INSET + sidebarWidth - (PLACES_INSET + PLACE_PADDING - TOGGLE.symbolInset) - TOGGLE.box;
}
export function sidebarClearance(shell: boolean = inDesktop, os: Platform = platform): number {
  if (shell && os === "macos") return Math.max(0, SIDEBAR_INSET - LIST_BOX_INSET);
  return sidebarToggleLeft(shell, os) + 36 + (shell ? 0 : 32);
}
const LIST_BOX_INSET = 4;
export const LIST_BAR = { padding: 16, gap: 8 };
export function sidebarLeadRoom(shell: boolean = inDesktop, os: Platform = platform): number {
  if (!(shell && os === "macos")) return 0;
  return sidebarToggleLeft(shell, os) + TOGGLE.box + 8 - sidebarClearance(shell, os) - LIST_BAR.padding - LIST_BAR.gap;
}
export function railTop(shell: boolean = inDesktop, os: Platform = platform): number {
  return shell && os === "macos" ? SIDEBAR_INSET + SIDEBAR_HEAD : SIDEBAR_INSET;
}
export function railLeadRoom(railLeft: number, shell: boolean = inDesktop, os: Platform = platform): number {
  if (!(shell && os === "macos")) return 0;
  return Math.max(0, TRAFFIC_LIGHTS.right + LIGHTS_GAP - railLeft - LIST_BAR.padding - LIST_BAR.gap);
}
export function paneTop(shell: boolean = inDesktop, os: Platform = platform): number {
  return shell && os === "macos" ? Math.max(0, TRAFFIC_LIGHTS.middle - 26) : titlebarHeight(shell, os);
}
export function sidebarToggleTop(shell: boolean = inDesktop, os: Platform = platform): number {
  return shell && os === "macos" ? TRAFFIC_LIGHTS.middle - 14 : SIDEBAR_INSET + 8;
}

export function TitleStrip({ os = platform, shell = inDesktop, menuLabels = {} }: { os?: Platform; shell?: boolean; menuLabels?: Record<string, string> }) {
  const height = titlebarHeight(shell, os);
  if (!height) return null;
  if (os === "macos")
    return <div data-drag-region="" aria-hidden className="absolute inset-x-0 top-0 bg-transparent select-none" style={{ height, zIndex: LAYER.rail }} />;
  return <OwnTitleStrip os={os} height={height} menuLabels={menuLabels} />;
}

function OwnTitleStrip({ os, height, menuLabels }: { os: Platform; height: number; menuLabels: Record<string, string> }) {
  const maximized = useMaximized();
  return (
    <div data-drag-region="" className="absolute inset-x-0 top-0 flex items-stretch bg-transparent select-none" style={{ height, zIndex: LAYER.strip }}>
      <TitleMenu os={os} labels={menuLabels} />
      <WindowControls maximized={maximized} onAction={windowAction} />
    </div>
  );
}

export type WindowAction = "minimize" | "toggleMaximize" | "close";

function windowAction(action: WindowAction) {
  const win = currentWindow();
  void win[action]().catch((e: unknown) => console.warn(`loki: window ${action}`, e));
}

function useMaximized(): boolean {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    let live = true;
    let off: (() => void) | null = null;
    const win = currentWindow();
    void win
      .isMaximized()
      .then((m) => live && setMaximized(m))
      .then(() => win.onResized((m) => live && setMaximized(m)))
      .then((unlisten) => {
        if (live) off = unlisten;
        else unlisten();
      })
      .catch((e: unknown) => console.warn("loki: window maximised", e));
    return () => {
      live = false;
      off?.();
    };
  }, []);
  return maximized;
}

const glyph = { width: 10, height: 10, viewBox: "0 0 10 10", fill: "none", stroke: "currentColor", strokeWidth: 1 } as const;

const TITLE_BTN_CLS =
  "grid h-full cursor-default place-items-center rounded-none border-0 bg-transparent p-0 text-loki-muted aria-expanded:bg-loki-hover aria-expanded:text-loki-fg hover:bg-loki-hover hover:text-loki-fg focus-visible:outline-2 focus-visible:outline-loki-accent focus-visible:-outline-offset-2";

export function WindowControls({ maximized, onAction }: { maximized: boolean; onAction: (action: WindowAction) => void }) {
  const max = maximized ? "Restore" : "Maximise";
  return (
    <div className="ml-auto flex">
      <button type="button" className={TITLE_BTN_CLS} style={{ width: 46 }} aria-label="Minimise" title="Minimise" onClick={() => onAction("minimize")}>
        <svg {...glyph} aria-hidden>
          <path d="M0 5.5h10" />
        </svg>
      </button>
      <button type="button" className={TITLE_BTN_CLS} style={{ width: 46 }} aria-label={max} title={max} onClick={() => onAction("toggleMaximize")}>
        <svg {...glyph} aria-hidden>
          {maximized ? <path d="M2.5 2.5V.5h7v7h-2M.5 2.5h7v7h-7z" /> : <rect x="0.5" y="0.5" width="9" height="9" />}
        </svg>
      </button>
      <button
        type="button"
        className={`${TITLE_BTN_CLS} hover:bg-loki-negative hover:text-loki-bg`}
        style={{ width: 46 }}
        aria-label="Close"
        title="Close"
        onClick={() => onAction("close")}
      >
        <svg {...glyph} aria-hidden>
          <path d="M.5.5l9 9M9.5.5l-9 9" />
        </svg>
      </button>
    </div>
  );
}

const PLACE_ICON: Record<Segment, IconName> = { chats: "desk", flow: "inbox", goals: "target", agents: "agents", learn: "learn", settings: "settings" };

export interface PlaceSource {
  id: string;
  title: string;
  icon?: IconName;
  face?: ReactNode;
  count: number;
  live?: boolean;
}

export interface PlaceSources {
  items: readonly PlaceSource[];
  selected: string;
  onSelect: (id: string) => void;
  action?: { label: string; icon?: IconName; onRun: () => void };
}

function savedFolds(): SidebarPref {
  const store = columnsStore();
  return store ? loadSidebar(store) : { collapsed: [] };
}

const PLACE_CLS =
  "flex h-7 cursor-default items-center gap-2 rounded-md border-0 bg-transparent px-2 text-left font-sans text-sm font-normal text-loki-muted hover:bg-loki-hover hover:text-loki-fg aria-[current]:bg-loki-selection aria-[current]:font-semibold aria-[current]:text-loki-fg";
const PLACE_ICON_CLS = "relative grid w-5 place-items-center text-inherit [&_svg]:size-4";
const PLACE_TOOL_CLS = "grid size-5 flex-none place-items-center rounded-md border-0 bg-transparent p-0 text-loki-muted hover:bg-loki-hover hover:text-loki-fg";

export function Places({
  segment,
  onSelect,
  waiting,
  dueCards = 0,
  goalsAttention = 0,
  sources = {},
  compact = false,
  onSearch,
  onNewChat,
}: {
  segment: Segment;
  onSelect: (s: Segment) => void;
  waiting: number;
  dueCards?: number;
  goalsAttention?: number;
  sources?: Partial<Record<Segment, PlaceSources>>;
  compact?: boolean;
  onSearch?: () => void;
  onNewChat?: () => void;
}) {
  const [folds, setFolds] = useState(savedFolds);
  const fold = (id: string) => {
    const next = toggleFold(folds, id);
    setFolds(next);
    const store = columnsStore();
    if (store) saveSidebar(store, next);
  };
  if (compact) {
    const anyLive = sources.agents?.items.some((it) => it.live) ?? false;
    return (
      <div className="flex min-h-0 flex-1 shrink flex-col items-center gap-1 overflow-y-auto overflow-x-hidden no-scrollbar px-1 py-2">
        {onSearch && (
          <button
            type="button"
            className="flex h-9 w-full cursor-default items-center justify-center rounded-md border-0 bg-transparent p-0 text-loki-muted hover:bg-loki-hover hover:text-loki-fg"
            aria-label="Search"
            title={`Search (${keyFor("search.open")})`}
            aria-keyshortcuts={ariaShortcut(keyFor("search.open"))}
            onClick={onSearch}
          >
            <Icon name="search" size={18} />
          </button>
        )}
        {SEGMENTS.filter((s) => s.id !== "settings").map((s) => {
          const count = s.id === "flow" ? waiting : s.id === "learn" ? dueCards : s.id === "goals" ? goalsAttention : 0;
          const said = s.id === "flow" ? `${count} waiting` : s.id === "goals" ? `${count} needing focus` : `${count} due`;
          const live = s.id === "agents" && anyLive;
          const here = segment === s.id;
          return (
            <button
              key={s.id}
              type="button"
              className="flex min-h-9 w-full cursor-default flex-col items-center justify-center gap-0.5 rounded-md border-0 bg-transparent px-1 py-1 font-sans text-xs font-normal text-loki-muted hover:bg-loki-hover hover:text-loki-fg aria-[current]:bg-loki-selection aria-[current]:font-semibold aria-[current]:text-loki-fg"
              aria-current={here ? "page" : undefined}
              aria-label={[s.label, live && "working", count > 0 && said].filter(Boolean).join(", ")}
              title={`${s.label} (${s.key})`}
              aria-keyshortcuts={ariaShortcut(s.key)}
              onClick={() => onSelect(s.id)}
            >
              <span className="relative grid size-5 flex-none place-items-center text-inherit [&_svg]:size-4">
                <Icon name={PLACE_ICON[s.id]} size={16} />
                {live && <span aria-hidden className="loki-list-row-live absolute right-0 bottom-0" />}
              </span>
              {count > 0 && (
                <span aria-hidden className="text-xs leading-none text-loki-muted tabular-nums">
                  {countText(count)}
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 shrink flex-col gap-px overflow-y-auto overflow-x-hidden px-2 pb-3">
      {(onNewChat ?? onSearch) && (
        <div className="mb-2 flex flex-col gap-1">
          {onSearch && (
            <button
              type="button"
              className="flex h-8 w-full cursor-default items-center gap-2 rounded-md border border-loki-border bg-loki-well px-2 text-left font-sans text-sm font-normal text-loki-muted hover:bg-loki-hover hover:text-loki-fg"
              title={`Search (${keyFor("search.open")})`}
              aria-keyshortcuts={ariaShortcut(keyFor("search.open"))}
              onClick={onSearch}
            >
              <span className={PLACE_ICON_CLS}>
                <Icon name="search" size={16} />
              </span>
              <span className="flex-1 truncate">Search</span>
              <span className="rounded-sm bg-loki-hover px-1 font-mono text-xs text-loki-muted">{keyFor("search.open")}</span>
            </button>
          )}
          {onNewChat && (
            <button
              type="button"
              className={PLACE_CLS}
              aria-label="New Chat"
              title={`New Chat (${keyFor("chat.new")})`}
              aria-keyshortcuts={ariaShortcut(keyFor("chat.new"))}
              onClick={onNewChat}
            >
              <span className={PLACE_ICON_CLS}>
                <Icon name="compose" size={16} />
              </span>
              <span className="min-w-0 flex-1 truncate">New Chat</span>
            </button>
          )}
        </div>
      )}
      {SEGMENTS.filter((s) => s.id !== "settings").map((s, groupIndex) => {
        const count = s.id === "flow" ? waiting : s.id === "learn" ? dueCards : s.id === "goals" ? goalsAttention : 0;
        const said = s.id === "flow" ? `${count} waiting` : s.id === "goals" ? `${count} needing focus` : `${count} due`;
        const own = sources[s.id];
        const here = segment === s.id;
        if (!own)
          return (
            <button
              key={s.id}
              type="button"
              className={PLACE_CLS}
              aria-current={here ? "page" : undefined}
              aria-label={count > 0 ? `${s.label}, ${said}` : s.label}
              title={`${s.label} (${s.key})`}
              aria-keyshortcuts={ariaShortcut(s.key)}
              onClick={() => onSelect(s.id)}
            >
              <span className={PLACE_ICON_CLS}>
                <Icon name={PLACE_ICON[s.id]} size={18} />
              </span>
              <span className="min-w-0 flex-1 truncate">{s.label}</span>
              {count > 0 && (
                <span aria-hidden className="text-xs text-loki-muted tabular-nums">
                  {countText(count)}
                </span>
              )}
            </button>
          );
        const folded = folds.collapsed.includes(s.id);
        const headingId = `loki-place-heading-${s.id}`;
        return (
          <div key={s.id} className="flex flex-col gap-px">
            <div className={`group/place-head relative flex h-7 items-center gap-0.5 pr-1 pl-2 ${groupIndex > 0 ? "mt-2" : ""}`}>
              <button
                type="button"
                className="flex min-w-0 flex-1 cursor-default items-center gap-1 border-0 bg-transparent p-0 text-left"
                aria-expanded={!folded}
                aria-label={`${s.label} sources`}
                title={folded ? "Show" : "Hide"}
                onClick={() => fold(s.id)}
              >
                <Icon name="chevron-right" size={12} className={`flex-none text-loki-muted transition-transform ${folded ? "rotate-0" : "rotate-90"}`} />
                <span id={headingId} className="min-w-0 flex-1 truncate text-xs font-semibold text-loki-muted">
                  {s.label}
                </span>
              </button>
              {own.action && (
                <button
                  type="button"
                  className={`${PLACE_TOOL_CLS} cursor-pointer`}
                  aria-label={own.action.label}
                  title={own.action.label}
                  onClick={own.action.onRun}
                >
                  <Icon name={own.action.icon ?? "plus"} size={12} />
                </button>
              )}
            </div>
            {!folded && (
              <ul className="m-0 flex list-none flex-col gap-px p-0 [&_button]:w-full" aria-labelledby={headingId}>
                {own.items.map((it, i) => (
                  <li key={it.id}>
                    <button
                      type="button"
                      className={PLACE_CLS}
                      aria-current={here && own.selected === it.id ? "page" : undefined}
                      aria-label={[it.title, it.live && "working", it.count > 0 && `${it.count} waiting`].filter(Boolean).join(", ")}
                      title={i === 0 ? `${s.label} (${s.key})` : undefined}
                      onClick={() => own.onSelect(it.id)}
                    >
                      <span className={PLACE_ICON_CLS}>
                        {it.face ?? (it.icon && <Icon name={it.icon} size={16} />)}
                        {it.live && <span aria-hidden className="loki-list-row-live absolute right-0 -bottom-0.5" />}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{it.title}</span>
                      {it.count > 0 && (
                        <span aria-hidden className="text-xs text-loki-muted tabular-nums">
                          {countText(it.count)}
                        </span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function SidebarFooter({ compact, onSettings, columnToggle }: { compact: boolean; onSettings: () => void; columnToggle?: ReactNode }) {
  if (compact) {
    return (
      <div className="flex flex-col items-center gap-1 border-t border-loki-border px-1 py-2">
        <button
          type="button"
          className="flex h-8 w-full cursor-default items-center justify-center rounded-md border-0 bg-transparent p-0 text-loki-muted hover:bg-loki-hover hover:text-loki-fg"
          aria-label="Settings"
          title={`Settings (${keyFor("segment.settings")})`}
          aria-keyshortcuts={ariaShortcut(keyFor("segment.settings"))}
          onClick={onSettings}
        >
          <Icon name="settings" size={16} />
        </button>
        {columnToggle}
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      <div className="px-2 py-2">
        <button
          type="button"
          className="flex h-7 w-full cursor-default items-center gap-2 rounded-md border-0 bg-transparent px-2 text-left font-sans text-sm font-normal text-loki-muted hover:bg-loki-hover hover:text-loki-fg"
          title={`Settings (${keyFor("segment.settings")})`}
          aria-keyshortcuts={ariaShortcut(keyFor("segment.settings"))}
          onClick={onSettings}
        >
          <span className={PLACE_ICON_CLS}>
            <Icon name="settings" size={16} />
          </span>
          <span className="flex-1 truncate">Settings</span>
          <span className="font-mono text-xs text-loki-muted">{keyFor("segment.settings")}</span>
        </button>
      </div>
      <div className="flex items-center gap-2 border-t border-loki-border px-3 py-2">
        <span aria-hidden className="grid size-5 flex-none place-items-center rounded-sm bg-loki-fg font-sans text-xs font-bold text-loki-bg">
          L
        </span>
        <span className="min-w-0 flex-1 truncate font-sans text-xs font-semibold text-loki-fg">loki</span>
      </div>
    </div>
  );
}

export function ColumnToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      onClick={onToggle}
      aria-label={open ? "Collapse sidebar" : "Expand sidebar"}
      aria-pressed={open}
      title={`${open ? "Collapse" : "Expand"} sidebar (${keyFor("column.toggle")})`}
      aria-keyshortcuts={ariaShortcut(keyFor("column.toggle"))}
      className="loki-rail loki-sidebar-toggle grid place-items-center aria-[pressed]:bg-transparent"
      style={{
        marginTop: 0,
        width: 28,
        height: 28,
        border: "1px solid transparent",
        borderRadius: "var(--radius-md)",
        background: "transparent",
        color: "var(--loki-muted)",
        cursor: "pointer",
        padding: 0,
      }}
    >
      <Glyph icon={PanelLeftIcon} size={18} />
    </button>
  );
}
