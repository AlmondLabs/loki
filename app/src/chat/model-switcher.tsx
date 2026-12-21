import { useEffect, useMemo, useState } from "react";
import type { SharedModels } from "../shell/command-center";
import { Icon } from "../shared/icons";
import { LIST_CLS, LIST_ITEM_CLS, LIST_ROW_CLS, LIST_ROW_COPY, LIST_ROW_NAME, LIST_ROW_PREVIEW, LIST_ROW_TITLE } from "../components";
import { formatKeys } from "../shell/keymap";
import { REASONING_EFFORTS, harnessOf, harnesses, selectionOf, type Harness, type ModelEntry, type ReasoningEffort } from "../../../core/models.ts";
import { effortEntriesFor, effortTitle, groupModelEntries, modelLists, nameInHarness, preferredModelEntry, type ModelGroup } from "./model-picker";

export interface SwitchRow {
  key: string;
  group: ModelGroup;
  harness: Harness;
  name: string;
  line: string | null;
  off: boolean;
  current: boolean;
  effort?: ReasoningEffort | null;
}

export interface SwitchGroup {
  id: string;
  title: string;
  note?: string;
  rows: SwitchRow[];
  hidden: number;
}

export interface UsualChoice {
  handle: string;
  reasoning_effort: ReasoningEffort | null;
}

const PER_HARNESS = 40;
const PER_ACP_UNFILTERED = 5;

function compactAcpRows(rows: SwitchRow[], limit: number): SwitchRow[] {
  if (rows.length <= limit) return rows;
  const seen = new Set<SwitchRow>();
  const picked: SwitchRow[] = [];
  const add = (row: SwitchRow) => {
    if (seen.has(row) || picked.length >= limit) return;
    seen.add(row);
    picked.push(row);
  };
  for (const r of rows) if (r.group.isDefault || r.group.isFeatured) add(r);
  const recents = rows.filter((r) => r.group.recent !== undefined).sort((a, b) => (a.group.recent ?? 0) - (b.group.recent ?? 0));
  for (const r of recents) add(r);
  for (const r of rows) add(r);
  const current = rows.find((r) => r.current);
  if (current && !seen.has(current)) picked[picked.length - 1] = current;
  return picked;
}

function harnessQueryRank(harness: Harness, rows: SwitchRow[], words: readonly string[], chatHarness: string | null): number {
  if (harness.locked) return 3;
  const joined = words.join(" ");
  const name = harness.name.toLowerCase();
  const id = (harness.id ?? "loki").toLowerCase();
  if (name === joined || id === joined) return 0;
  if (words.every((w) => `${name} ${id}`.includes(w))) return 1;
  if (harness.id === chatHarness && rows.some((r) => r.name.toLowerCase().startsWith(words[0]))) return 1;
  return 2;
}

const providerOf = (handle: string) => {
  const at = handle.indexOf("/");
  const p = at > 0 ? handle.slice(0, at) : null;
  return p?.startsWith("acp:") ? null : p;
};

const BUSY_LOCK_NOTE = "Stop the turn or answer the prompt to switch";

export function switcherGroups(
  entries: ModelEntry[],
  current: string | null,
  busy: boolean,
  query: string,
  usual: readonly UsualChoice[] = [],
  currentEffort: ReasoningEffort | null = null,
): SwitchGroup[] {
  const chatHarness = harnessOf(current);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const tabs = harnesses(entries, chatHarness, busy);
  const open = tabs.filter((t) => !t.locked);
  const ordered = [...tabs.filter((t) => t.id === chatHarness), ...tabs.filter((t) => t.id !== chatHarness)];
  const all = groupModelEntries(entries);
  const usualRows = words.length
    ? []
    : usual.flatMap((u): SwitchRow[] => {
        const harness = open.find((t) => t.id === harnessOf(u.handle));
        const group = all.find((g) => g.handle === u.handle);
        if (!harness || !group) return [];
        const name = nameInHarness(group, harness);
        const where = [u.reasoning_effort && effortsOf(entries, u.handle).length ? `${effortTitle(u.reasoning_effort)} effort` : null, harness.name]
          .filter(Boolean)
          .join(" · ");
        return [
          {
            key: `usual:${u.handle}:${u.reasoning_effort ?? ""}`,
            group,
            harness,
            name,
            line: where,
            off: !group.available,
            current: group.handle === current && (u.reasoning_effort ?? null) === (effortsOf(entries, u.handle).length ? currentEffort : null),
            effort: u.reasoning_effort,
          },
        ];
      });
  const lead: SwitchGroup[] = usualRows.length ? [{ id: "usual", title: "Usual", rows: usualRows, hidden: 0 }] : [];
  const groups = ordered.flatMap((harness): Array<{ group: SwitchGroup; rank: number }> => {
    const inHarness = entries.filter((e) => harnessOf(e.handle) === harness.id);
    const modelGroups = !words.length && harness.id === null ? modelLists(inHarness, current).short : groupModelEntries(inHarness);
    const rows = modelGroups.map((group): SwitchRow => {
      const name = nameInHarness(group, harness);
      const described = group.entries.find((e) => e.description)?.description ?? null;
      return {
        key: `${harness.id ?? "loki"}:${group.handle}`,
        group,
        harness,
        name,
        line: described ?? providerOf(group.handle),
        off: harness.locked || !group.available,
        current: group.handle === current,
      };
    });
    const hay = (r: SwitchRow) => `${r.name} ${r.group.handle} ${r.harness.name} ${r.line ?? ""}`.toLowerCase();
    const matched = words.length
      ? rows
          .filter((r) => words.every((w) => hay(r).includes(w)))
          .sort((a, b) => Number(!a.name.toLowerCase().startsWith(words[0])) - Number(!b.name.toLowerCase().startsWith(words[0])))
      : rows;
    if (!matched.length) return [];
    const visible = !words.length && harness.id !== null ? compactAcpRows(matched, PER_ACP_UNFILTERED) : matched.slice(0, PER_HARNESS);
    return [
      {
        group: {
          id: harness.id ?? "loki",
          title: harness.name,
          ...(harness.locked ? { note: BUSY_LOCK_NOTE } : {}),
          rows: visible,
          hidden: Math.max(0, matched.length - visible.length),
        },
        rank: words.length ? harnessQueryRank(harness, matched, words, chatHarness) : 0,
      },
    ];
  });
  const sorted = words.length ? [...groups].sort((a, b) => a.rank - b.rank) : groups;
  return [...lead, ...sorted.map((entry) => entry.group)];
}

function effortsOf(entries: ModelEntry[], handle: string): ReasoningEffort[] {
  const list = effortEntriesFor(entries, handle).flatMap((e) => (e.reasoning_effort ? [e.reasoning_effort] : []));
  return list.length > 1 ? list : [];
}

export function stepEffort(offered: ReasoningEffort[], at: ReasoningEffort | null, step: 1 | -1): ReasoningEffort | null {
  if (!offered.length) return at;
  const i = at ? offered.indexOf(at) : -1;
  const from = i < 0 ? offered.indexOf(offered.find((e) => REASONING_EFFORTS.indexOf(e) >= REASONING_EFFORTS.indexOf("medium")) ?? offered[0]) : i;
  return offered[Math.max(0, Math.min(offered.length - 1, from + step))];
}

const LIST_ID = "loki-model-switch-list";
const optionId = (key: string) => `loki-model-switch-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

export type SwitchSource = Pick<SharedModels, "entries" | "current" | "currentEffort" | "busy" | "usual" | "pick">;

export function useModelSwitch(src: SwitchSource, query: string) {
  const { entries, current, currentEffort, busy, usual } = src;
  const groups = useMemo(
    () => switcherGroups(entries ?? [], current, busy, query, usual, currentEffort),
    [entries, current, busy, query, usual, currentEffort],
  );
  const live = groups.flatMap((g) => g.rows).filter((r) => !r.off);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const first = live.at(0) ?? null;
  const active = live.find((r) => r.key === activeKey) ?? (query ? first : (live.find((r) => r.current) ?? first));
  const offered = active ? effortsOf(entries ?? [], active.group.handle) : [];
  const [effortPick, setEffortPick] = useState<{ handle: string; effort: ReasoningEffort } | null>(null);
  const effort =
    active && effortPick?.handle === active.group.handle
      ? effortPick.effort
      : active?.effort !== undefined
        ? active.effort
        : active?.current
          ? currentEffort
          : null;
  const shownEffort =
    !active || !offered.length
      ? null
      : effort && offered.includes(effort)
        ? effort
        : (preferredModelEntry(active.group, currentEffort).reasoning_effort ?? null);

  useEffect(() => {
    if (active) document.getElementById(optionId(active.key))?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const pick = (row: SwitchRow, at?: ReasoningEffort | null) => {
    if (row.off) return;
    const pickedEffort = at === undefined ? (row === active ? shownEffort : (row.effort ?? null)) : at;
    const entry =
      (pickedEffort ? row.group.entries.find((e) => e.reasoning_effort === pickedEffort) : undefined) ?? preferredModelEntry(row.group, currentEffort);
    src.pick(selectionOf(entry));
  };
  const onKey = (key: string): boolean => {
    if ((key === "ArrowDown" || key === "ArrowUp") && live.length) {
      const i = active ? live.indexOf(active) : -1;
      setActiveKey(live[(i + (key === "ArrowDown" ? 1 : -1) + live.length) % live.length].key);
      return true;
    }
    if ((key === "ArrowLeft" || key === "ArrowRight") && !query && active && offered.length) {
      const to = stepEffort(offered, shownEffort, key === "ArrowRight" ? 1 : -1);
      if (to) setEffortPick({ handle: active.group.handle, effort: to });
      return true;
    }
    return false;
  };
  return { groups, active, offered, shownEffort, pick, onKey, point: setActiveKey, loaded: entries !== null };
}

export type ModelSwitch = ReturnType<typeof useModelSwitch>;

export const modelOptionId = optionId;

export const SEARCH_EMPTY = "flex flex-col items-start gap-1 px-4 py-8";
export const SEARCH_MISS = "m-0 text-sm font-semibold text-loki-fg";
export const SEARCH_GROUP = "py-1";
export const SEARCH_GROUP_HEAD = "flex min-h-6 items-baseline gap-2 px-3 pt-1 pb-0.5";
export const SEARCH_GROUP_TITLE = "text-xs font-semibold text-loki-muted";
export const searchRowClass = (selected: boolean) => `${LIST_ROW_CLS} min-h-8${selected ? " bg-loki-selection text-loki-fg" : ""}`;

export function ModelSwitchList({ sw, query }: { sw: ModelSwitch; query: string }) {
  if (!sw.loaded)
    return (
      <div className={SEARCH_EMPTY}>
        <p className={SEARCH_MISS}>Loading models…</p>
      </div>
    );
  if (!sw.groups.length)
    return (
      <div className={SEARCH_EMPTY}>
        <p className={SEARCH_MISS}>{query ? `No model matches “${query}”` : "No models from the harness"}</p>
      </div>
    );
  return (
    <div id={LIST_ID} role="listbox" aria-label="Models">
      {sw.groups.map((g) => (
        <div key={g.id} role="group" aria-label={g.title} className={SEARCH_GROUP}>
          <div className={SEARCH_GROUP_HEAD}>
            <span className={SEARCH_GROUP_TITLE}>{g.title}</span>
            {g.note && <span className="loki-meta">{g.note}</span>}
            {g.hidden > 0 && <span className="loki-meta">{`${g.hidden} more: ${query ? "type more letters" : "type to search"}`}</span>}
          </div>
          <ul className={LIST_CLS} role="presentation">
            {g.rows.map((r) => (
              <ModelRow key={r.key} row={r} selected={r === sw.active} onPoint={() => sw.point(r.key)} onPick={() => sw.pick(r)} />
            ))}
          </ul>
        </div>
      ))}
      {!query && <p className="loki-meta m-0 px-3 py-1">Type to search every model</p>}
    </div>
  );
}

export function ModelRow({ row: r, selected, onPoint, onPick }: { row: SwitchRow; selected: boolean; onPoint: () => void; onPick: () => void }) {
  return (
    <li id={optionId(r.key)} role="option" aria-selected={selected} aria-disabled={r.off || undefined} className={LIST_ITEM_CLS} data-dim={r.off || undefined}>
      <div
        className={searchRowClass(selected)}
        onPointerDown={(e) => e.preventDefault()}
        onPointerMove={r.off || selected ? undefined : onPoint}
        onClick={onPick}
      >
        <span className={LIST_ROW_COPY}>
          <span className={LIST_ROW_TITLE}>
            <span className={LIST_ROW_NAME}>{r.name}</span>
          </span>
          {r.line && <span className={LIST_ROW_PREVIEW}>{r.line}</span>}
        </span>
        {r.current && <Icon name="check" size={16} className="flex-none text-loki-accent" />}
      </div>
    </li>
  );
}

export function ModelSwitchFoot({ sw }: { sw: ModelSwitch }) {
  const { active, offered, shownEffort } = sw;
  return (
    <div className="flex flex-none items-center justify-between gap-3 border-t border-loki-border py-2 pl-4 pr-3">
      {offered.length > 0 && active ? (
        <div role="radiogroup" aria-label={`Effort for ${active.name}`} className="flex items-center gap-1">
          <span className="loki-meta mr-1">Effort</span>
          {offered.map((e) => (
            <button
              key={e}
              type="button"
              role="radio"
              aria-checked={e === shownEffort}
              tabIndex={-1}
              className={`cursor-default rounded-md border-0 px-2 py-0.5 font-sans text-xs ${
                e === shownEffort ? "bg-loki-selection font-semibold text-loki-fg" : "bg-transparent text-loki-muted"
              }`}
              onPointerDown={(ev) => ev.preventDefault()}
              onClick={() => sw.pick(active, e)}
            >
              {effortTitle(e)}
            </button>
          ))}
        </div>
      ) : (
        <span />
      )}
      <span className="loki-meta">{`↑↓ ${offered.length ? "· ←→ effort " : ""}· ${formatKeys("enter")} switch · ${formatKeys("escape")}`}</span>
    </div>
  );
}
