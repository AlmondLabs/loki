import { useCallback, useEffect, useState } from "react";
import {
  clampList,
  clampSidebar,
  columnsLayout,
  columnsStore,
  keptPeek,
  loadColumns,
  saveColumns,
  sidebarFits,
  toggleList,
  toggleSidebar,
  type ColumnsPref,
} from "./columns";
import { SIDEBAR_INSET, sidebarClearance } from "./sidebar";
import type { Segment } from "./keymap";

export function useColumn(segment: Segment, hasList: boolean) {
  const [pref, setPref] = useState<ColumnsPref>(() => loadColumns(columnsStore()));
  const [peek, setPeek] = useState(false);
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const fits = sidebarFits(pref, { windowWidth, inset: SIDEBAR_INSET, hasList });
  if (keptPeek(peek, fits) !== peek) setPeek(false);
  const dismiss = useCallback(() => setPeek(false), []);
  const toggle = useCallback(() => {
    const next = toggleSidebar(pref, fits, peek);
    setPeek(next.peek);
    if (next.pref !== pref) {
      setPref(next.pref);
      saveColumns(columnsStore(), next.pref);
    }
  }, [pref, fits, peek]);
  const setSidebar = useCallback(
    (w: number, commit: boolean) => {
      const sidebar = clampSidebar(w);
      setPref((p) => ({ ...p, sidebar }));
      // Outside (React): an updater may run twice, so the width is saved outside it.
      if (commit) saveColumns(columnsStore(), { ...pref, sidebar });
    },
    [pref],
  );
  const hideList = useCallback(() => {
    const next = toggleList(pref);
    setPref(next);
    saveColumns(columnsStore(), next);
  }, [pref]);
  const setList = useCallback(
    (w: number, commit: boolean) => {
      const list = clampList(w);
      setPref((p) => ({ ...p, list }));
      if (commit) saveColumns(columnsStore(), { ...pref, list });
    },
    [pref],
  );
  const has = segment !== "settings";
  const frame = { windowWidth, inset: SIDEBAR_INSET, clearance: sidebarClearance(), hasList, peek: has && peek, hasSidebar: has };
  const layout = columnsLayout(pref, frame);
  const over = layout.sidebarOver;
  useEffect(() => {
    if (!over) return;
    const onPress = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest(".loki-column, .loki-shell-sidebar, .loki-sidebar-toggle")) return;
      setPeek(false);
    };
    window.addEventListener("pointerdown", onPress, true);
    return () => window.removeEventListener("pointerdown", onPress, true);
  }, [over]);
  return {
    sidebar: layout.sidebarWidth,
    mode: layout.sidebarMode,
    expanded: layout.sidebarMode === "full",
    layout,
    open: layout.sidebarShown,
    has,
    toggle,
    toggleList: hideList,
    dismiss,
    setSidebar,
    setList,
  };
}
