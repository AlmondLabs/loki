export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 320;
export const SIDEBAR_DEFAULT = 240;
export const SIDEBAR_RAIL = 48;
export const LIST_MIN = 260;
export const LIST_MAX = 420;
export const LIST_DEFAULT = 280;
export const DETAIL_MIN = 480;
export const COLUMNS_KEY = "loki.desktop.column";

export type SidebarMode = "full" | "rail" | "hidden";

export interface ColumnsPref {
  sidebar: number;
  list: number;
  rail: boolean;
  listHidden: boolean;
}

export interface ColumnsFrame {
  windowWidth: number;
  inset: number;
  clearance: number;
  hasList: boolean;
  peek: boolean;
  hasSidebar?: boolean;
}

export interface ColumnsLayout {
  sidebarShown: boolean;
  sidebarMode: SidebarMode;
  sidebarWidth: number;
  sidebarOver: boolean;
  listShown: boolean;
  listLeft: number;
  list: number;
  detailLeft: number;
}

const DEFAULTS: ColumnsPref = { sidebar: SIDEBAR_DEFAULT, list: LIST_DEFAULT, rail: false, listHidden: false };

const clampTo = (min: number, max: number, fallback: number, w: unknown): number =>
  typeof w === "number" && Number.isFinite(w) ? Math.min(max, Math.max(min, Math.round(w))) : fallback;

export function clampSidebar(w: unknown): number {
  return clampTo(SIDEBAR_MIN, SIDEBAR_MAX, SIDEBAR_DEFAULT, w);
}

export function clampList(w: unknown): number {
  return clampTo(LIST_MIN, LIST_MAX, LIST_DEFAULT, w);
}

type Store = Pick<Storage, "getItem" | "setItem">;

/** localStorage when the page may use it; a blocked site throws on the global itself, and reads as none. */
export function columnsStore(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadColumns(store: Store | null): ColumnsPref {
  try {
    const raw = store?.getItem(COLUMNS_KEY);
    if (!raw) return DEFAULTS;
    const v: unknown = JSON.parse(raw);
    if (typeof v !== "object" || v === null) return DEFAULTS;
    const saved = v as Record<string, unknown>;
    return {
      sidebar: clampSidebar(saved.width),
      list: clampList(saved.list),
      rail: typeof saved.rail === "boolean" ? saved.rail : false,
      listHidden: saved.list_hidden === true,
    };
  } catch {
    return DEFAULTS;
  }
}

export function saveColumns(store: Store | null, pref: ColumnsPref): void {
  try {
    store?.setItem(
      COLUMNS_KEY,
      JSON.stringify({ width: clampSidebar(pref.sidebar), rail: pref.rail, list: clampList(pref.list), list_hidden: pref.listHidden }),
    );
  } catch {}
}

export function sidebarFits(pref: ColumnsPref, frame: Pick<ColumnsFrame, "windowWidth" | "inset" | "hasList">): boolean {
  const list = frame.hasList && !pref.listHidden ? pref.list : 0;
  return frame.windowWidth >= frame.inset * 2 + pref.sidebar + list + DETAIL_MIN;
}

export function railFits(pref: Pick<ColumnsPref, "listHidden">, frame: Pick<ColumnsFrame, "windowWidth" | "inset" | "hasList">): boolean {
  const list = frame.hasList && !pref.listHidden ? LIST_MIN : 0;
  return frame.windowWidth >= frame.inset * 2 + SIDEBAR_RAIL + list + DETAIL_MIN;
}

export function columnsLayout(pref: ColumnsPref, frame: ColumnsFrame): ColumnsLayout {
  const hasSidebar = frame.hasSidebar !== false;
  const fitsFull = hasSidebar && sidebarFits(pref, frame);
  const fitsRail = hasSidebar && railFits(pref, frame);
  let sidebarMode: SidebarMode;
  let sidebarWidth: number;
  let sidebarOver = false;
  let listLeft: number;
  if (!hasSidebar) {
    sidebarMode = "hidden";
    sidebarWidth = 0;
    listLeft = frame.clearance;
  } else if (fitsFull && !pref.rail) {
    sidebarMode = "full";
    sidebarWidth = pref.sidebar;
    listLeft = frame.inset * 2 + pref.sidebar;
  } else if (!fitsFull && frame.peek) {
    sidebarMode = "full";
    sidebarWidth = pref.sidebar;
    sidebarOver = true;
    listLeft = fitsRail ? frame.inset * 2 + SIDEBAR_RAIL : frame.clearance;
  } else if (fitsRail) {
    sidebarMode = "rail";
    sidebarWidth = SIDEBAR_RAIL;
    listLeft = frame.inset * 2 + SIDEBAR_RAIL;
  } else {
    sidebarMode = "hidden";
    sidebarWidth = 0;
    listLeft = frame.clearance;
  }
  const sidebarShown = sidebarMode !== "hidden";
  const listShown = frame.hasList && !pref.listHidden;
  const list = listShown ? Math.max(LIST_MIN, Math.min(pref.list, frame.windowWidth - listLeft - DETAIL_MIN)) : 0;
  return { sidebarShown, sidebarMode, sidebarWidth, sidebarOver, listShown, listLeft, list, detailLeft: listLeft + list };
}

export function toggleList(pref: ColumnsPref): ColumnsPref {
  return { ...pref, listHidden: !pref.listHidden };
}

export function toggleSidebar(pref: ColumnsPref, fits: boolean, peek: boolean): { pref: ColumnsPref; peek: boolean } {
  if (!fits) return { pref, peek: !peek };
  return { pref: { ...pref, rail: !pref.rail }, peek: false };
}

export function keptPeek(peek: boolean, fits: boolean): boolean {
  return peek && !fits;
}
