import { PanelLeftCloseIcon } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, type MouseEvent, type ReactNode, type Ref, type RefObject } from "react";
import { Button, EmptyPane, Field, IconButton, LIST_CLS, LeadRoom, ListRow, ListSection, countText, type ListRowProps } from "../components";
import { useListToggle } from "../components/list-toggle";
import { Icon, glyphOf, type IconName } from "../shared/icons";
import { registerActions } from "./keymap";
import { createListSelection, heldRows, listKeyOf, type KeyPress, type ListSelection } from "./list-keys";
import { DrawnMenu } from "./menu-items";
import { type MenuEntry } from "./native-menu";
import { useListSources, type ListSources } from "./list-sources";

export interface ContentRow extends Omit<ListRowProps, "onOpen" | "current" | "onMenu" | "rowId" | "tabIndex" | "onKeyDown"> {
  id: string;
  section?: string;
}

export interface ContentListHandle {
  act: (act: (id: string) => void) => void;
  step: (dir: 1 | -1) => void;
}

export interface ContentListProps {
  label: string;
  title: string;
  count?: number | null;
  line?: string;
  rows: readonly ContentRow[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onPrefetch?: (id: string) => void;
  onEnter: (id: string) => void;
  onMenu?: (id: string, e: MouseEvent<HTMLButtonElement>) => void;
  empty: ReactNode;
  newAction?: { label: string; run: () => void; keys?: string };
  extraActions?: ReactNode;
  scope?: ReactNode;
  emptyAction?: boolean;
  query?: string;
  onQuery?: (query: string) => void;
  divided?: boolean;
  ref?: Ref<ContentListHandle>;
}

export function onListKeyDown(
  e: KeyPress & Pick<Event, "preventDefault" | "stopPropagation">,
  ids: readonly string[],
  selection: ListSelection,
  focusRow: (id: string) => void,
): void {
  const key = listKeyOf(e);
  if (key === null) return;
  if ((key === "enter" || key === "tab") && selection.current() === null) return;
  e.preventDefault();
  e.stopPropagation();
  const to = selection.press(ids, key);
  if (to !== null) focusRow(to);
}

function groupsOf(rows: readonly ContentRow[]): Array<{ section?: string; rows: ContentRow[] }> {
  const groups: Array<{ section?: string; rows: ContentRow[] }> = [];
  for (const row of rows) {
    const last = groups.at(-1);
    if (last && last.section === row.section) last.rows.push(row);
    else groups.push({ section: row.section, rows: [row] });
  }
  return groups;
}

export function ContentList({
  label,
  title,
  count = null,
  line,
  rows,
  selectedId,
  onSelect,
  onPrefetch,
  onEnter,
  onMenu,
  empty,
  newAction,
  extraActions,
  scope,
  emptyAction = true,
  query = "",
  onQuery,
  divided = false,
  ref,
}: ContentListProps) {
  const [highlight, setHighlight] = useState<{ id: string; over: string | null } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const latest = useRef({ selectedId, onSelect, onEnter });
  useEffect(() => {
    latest.current = { selectedId, onSelect, onEnter };
  });
  useEffect(() => {
    if (!onQuery) return;
    return registerActions({
      "list.search": () => {
        setSearchOpen(true);
        if (searchRef.current) searchRef.current.focus();
        else requestAnimationFrame(() => searchRef.current?.focus());
      },
    });
  }, [onQuery]);
  const selectionRef = useRef<ListSelection | null>(null);
  const selection = () => {
    const cur = selectionRef.current;
    if (cur) return cur;
    const next = createListSelection({
      committed: () => latest.current.selectedId,
      commit: (id) => latest.current.onSelect(id),
      focusDetail: (id, via) => (via === "tab" ? tabIntoDetail(() => latest.current.onEnter(id)) : latest.current.onEnter(id)),
      onHighlight: (id) => setHighlight(id === null ? null : { id, over: latest.current.selectedId }),
    });
    selectionRef.current = next;
    return next;
  };
  useEffect(() => () => selectionRef.current?.stop(), []);

  const current = highlight?.over === selectedId ? highlight.id : selectedId;
  const searching = query.trim() !== "";
  const showSearch = !!onQuery && (searchOpen || searching);
  const shown = useHeldRows(rows, current, searching);
  const ids = shown.map((r) => r.id);
  const tabStop = current !== null && ids.includes(current) ? current : (ids.at(0) ?? null);
  useImperativeHandle(ref, () => ({ act: (act) => selection().act(act), step: (dir) => selection().step(ids, dir) }));

  const rowsRef = useRef<HTMLDivElement>(null);
  const focusRow = (id: string) => {
    for (const el of rowsRef.current?.querySelectorAll<HTMLElement>(".loki-list-row") ?? []) if (el.dataset.row === id) el.focus();
  };

  const row = (r: ContentRow) => {
    const { id, section: _section, ...look } = r;
    return (
      <ListRow
        key={id}
        {...look}
        rowId={id}
        current={id === current}
        tabIndex={id === tabStop ? 0 : -1}
        onOpen={() => selection().click(id)}
        onPrefetch={onPrefetch ? () => onPrefetch(id) : undefined}
        onKeyDown={(e) => onListKeyDown(e, ids, selection(), focusRow)}
        onMenu={
          onMenu
            ? (e) => {
                selection().click(id);
                onMenu(id, e);
              }
            : undefined
        }
      />
    );
  };

  return (
    <section className="flex min-h-0 flex-1 flex-col" aria-label={label}>
      <ListBar
        title={title}
        count={count}
        line={line}
        newAction={newAction}
        extraActions={extraActions}
        hasScope={!!scope}
        searchAction={
          onQuery
            ? {
                open: showSearch,
                onToggle: () => {
                  if (showSearch) {
                    if (query) onQuery("");
                    setSearchOpen(false);
                  } else {
                    setSearchOpen(true);
                    requestAnimationFrame(() => searchRef.current?.focus());
                  }
                },
              }
            : undefined
        }
      />
      {scope && <div className="flex-none">{scope}</div>}
      {onQuery && (searchOpen || searching) && (
        <ListSearch label={label} query={query} onQuery={onQuery} fieldRef={searchRef} onClose={() => setSearchOpen(false)} />
      )}
      <div ref={rowsRef} className="loki-content-list-rows min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-2 pt-2 pb-2" data-divided={divided || undefined}>
        {shown.length === 0 ? (
          <ListEmpty searching={searching} empty={empty} newAction={emptyAction ? newAction : undefined} />
        ) : (
          groupsOf(shown).map((g) =>
            g.section === undefined ? (
              <ul key={g.rows[0].id} className={LIST_CLS}>
                {g.rows.map(row)}
              </ul>
            ) : (
              <ListSection key={g.rows[0].id} title={g.section}>
                {g.rows.map(row)}
              </ListSection>
            ),
          )
        )}
      </div>
    </section>
  );
}

const TABBABLE = 'button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

export function firstControl(root: ParentNode | null): HTMLElement | null {
  for (const el of root?.querySelectorAll<HTMLElement>(TABBABLE) ?? []) {
    if (el.tabIndex < 0 || el.matches(":disabled") || el.closest('[aria-hidden="true"], [inert], [hidden]')) continue;
    return el;
  }
  return null;
}

export function listStop(root: ParentNode | null): HTMLElement | null {
  return root?.querySelector<HTMLElement>('.loki-list-row[tabindex="0"]') ?? null;
}

const DETAIL_TOOLBARS = ".loki-pane-header, .loki-card-toolbar";

export function toolbarControl(main: ParentNode | null): HTMLElement | null {
  for (const bar of main?.querySelectorAll(DETAIL_TOOLBARS) ?? []) {
    const to = firstControl(bar);
    if (to) return to;
  }
  return null;
}

export function leaveList(list: Pick<Node, "contains"> | null, main: ParentNode | null, active: HTMLElement | null): void {
  if (!list || !active || !list.contains(active)) return;
  const to = toolbarControl(main) ?? firstControl(main);
  if (to) to.focus();
  else active.blur();
}

function tabIntoDetail(fallback: () => void): void {
  requestAnimationFrame(() => {
    const to = toolbarControl(document.querySelector("main"));
    if (to) to.focus();
    else fallback();
  });
}

function useHeldRows(rows: readonly ContentRow[], current: string | null, searching: boolean): readonly ContentRow[] {
  const [held, setHeld] = useState(() => ({ rows, current, searching, shown: rows }));
  if (held.rows === rows && held.current === current && held.searching === searching) return held.shown;
  const shown = heldRows(rows, held.shown, current, searching);
  setHeld({ rows, current, searching, shown });
  return shown;
}

export function sourceMenuEntries(sources: ListSources): MenuEntry[] {
  const entries: MenuEntry[] = sources.items.map((it) => ({
    type: "item",
    id: it.id,
    label: it.title,
    checked: it.id === sources.selected,
    detail: it.count > 0 ? countText(it.count) : undefined,
    icon: it.icon ? glyphOf(it.icon) : undefined,
    run: () => sources.onSelect(it.id),
  }));
  if (sources.action) {
    const { action } = sources;
    entries.push({ type: "separator" });
    entries.push({
      type: "item",
      id: "action",
      label: action.label,
      icon: glyphOf(action.icon ?? "plus"),
      run: action.onRun,
    });
  }
  return entries;
}

function ListSourceSwitch({ sources, heading }: { sources: ListSources; heading: string }) {
  const [open, setOpen] = useState(false);
  const cls =
    "inline-flex min-h-8 min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-md border-0 bg-transparent px-2 py-1 text-left font-sans text-sm font-bold text-loki-fg hover:bg-loki-hover";
  const label = (
    <>
      <span className="min-w-0 truncate">{heading}</span>
      <Icon name="chevron-down" size={12} className="flex-none text-loki-muted" />
    </>
  );
  return (
    <DrawnMenu
      label={sources.label}
      entries={sourceMenuEntries(sources)}
      open={open}
      onOpenChange={setOpen}
      anchor="left"
      width={220}
      trigger={
        <button type="button" className={cls} aria-label={sources.label}>
          {label}
        </button>
      }
    />
  );
}

function ListBar({
  title,
  count,
  line,
  newAction,
  extraActions,
  searchAction,
  hasScope = false,
}: Pick<ContentListProps, "title" | "line" | "newAction" | "extraActions"> & {
  count: number | null;
  hasScope?: boolean;
  searchAction?: { open: boolean; onToggle: () => void };
}) {
  const sources = useListSources();
  const listToggle = useListToggle();
  const hasMenu = sources !== null && (sources.items.length > 1 || sources.action !== undefined);
  const heading = sources?.currentTitle ?? title;
  const subline = sources?.currentTitle ? (line ?? title) : line;
  return (
    <div
      className="flex min-h-11 flex-none items-center gap-2 border-b border-loki-border py-1 pr-2 pl-4 data-[scoped]:border-b-0"
      data-scoped={hasScope || undefined}
      data-drag-region=""
    >
      <LeadRoom />
      <div className="loki-content-list-head mt-0.5 flex min-w-0 flex-1 flex-col self-center" style={{ gap: 1 }}>
        <div className="flex min-w-0 items-baseline gap-2">
          {hasMenu ? (
            <h2 className="m-0 flex min-w-0 text-sm font-bold text-loki-fg">
              <ListSourceSwitch sources={sources} heading={heading} />
            </h2>
          ) : (
            <h2 className="m-0 min-w-0 truncate text-sm font-bold text-loki-fg">{title}</h2>
          )}
          {count !== null && <span className="flex-none text-xs text-loki-muted tabular-nums">{count}</span>}
        </div>
        {subline && <p className="m-0 truncate text-xs text-loki-muted">{subline}</p>}
      </div>
      <div className="ml-auto flex items-center gap-1">
        {extraActions}
        {searchAction && (
          <IconButton size={32} label="Filter List" title={searchAction.open ? "Hide Filter" : "Filter List"} onClick={searchAction.onToggle}>
            <Icon name="search" size={16} />
          </IconButton>
        )}
        {newAction && (
          <IconButton
            size={32}
            label={newAction.label}
            title={newAction.keys ? `${newAction.label} (${newAction.keys})` : newAction.label}
            onClick={newAction.run}
          >
            <Icon name="plus" size={16} />
          </IconButton>
        )}
        {listToggle?.shown && (
          <IconButton size={32} label="Hide List" title={`Hide List (${listToggle.shortcut})`} onClick={listToggle.toggle}>
            <PanelLeftCloseIcon size={16} aria-hidden />
          </IconButton>
        )}
      </div>
    </div>
  );
}

function ListSearch({
  label,
  query,
  onQuery,
  fieldRef,
  onClose,
}: {
  label: string;
  query: string;
  onQuery: (query: string) => void;
  fieldRef: RefObject<HTMLInputElement | null>;
  onClose: () => void;
}) {
  return (
    <div className="flex-none px-2 py-2">
      <Field
        ref={fieldRef}
        size="sm"
        type="search"
        name="list-search"
        autoComplete="off"
        data-1p-ignore
        data-lpignore="true"
        data-bwignore
        data-form-type="other"
        placeholder="Search"
        aria-label={`Search ${label}`}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            if (query) onQuery("");
            else onClose();
          }
        }}
      />
    </div>
  );
}

function ListEmpty({ searching, empty, newAction }: { searching: boolean } & Pick<ContentListProps, "empty" | "newAction">) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-8 text-center text-sm text-loki-muted">
      {searching ? (
        <p className="m-0 font-semibold">No Results</p>
      ) : (
        <>
          <div>{empty}</div>
          {newAction && <Button onClick={newAction.run}>{newAction.label}</Button>}
        </>
      )}
    </div>
  );
}

export function NothingSelected({ noun, icon }: { noun: string; icon?: IconName }) {
  return <EmptyPane dragTop icon={icon} title={`No ${noun} Selected`} style={{ position: "absolute", inset: 0 }} />;
}
