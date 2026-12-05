import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { PanelRightIcon } from "lucide-react";
import { Kbd, LIST_CLS, LIST_ITEM_CLS, ListIcon, Sheet } from "../components";
import { AgentFace } from "../workspace/agent-chip";
import { Icon } from "../shared/icons";
import { cleanQuery } from "../shared/search";
import {
  buildIndex,
  coverageLine,
  defaultDeskHits,
  flatHits,
  recentPlaceHits,
  recentPlaces,
  search,
  type GroupId,
  type SearchHit,
  type SearchSources,
} from "./search-model";
import { formatKeys } from "./keymap";
import { ago } from "../shared/ago";
import { HORIZON_LABEL, STATUS_LABEL } from "../../../core/goals.ts";
import type { CommandScope, SharedMode, SharedModels, SharedModes } from "./command-center";
import {
  ModelRow,
  ModelSwitchFoot,
  ModelSwitchList,
  SEARCH_EMPTY,
  SEARCH_GROUP,
  SEARCH_GROUP_HEAD,
  SEARCH_GROUP_TITLE,
  SEARCH_MISS,
  modelOptionId,
  searchRowClass,
  switcherGroups,
  useModelSwitch,
  type SwitchRow,
  type SwitchSource,
} from "../chat/model-switcher";
import { preferredModelEntry } from "../chat/model-picker";
import { selectionOf, type ReasoningEffort } from "../../../core/models.ts";

const keepFocusInField = (e: PointerEvent) => e.preventDefault();

const LIST_ID = "loki-search-results";
const optionId = (key: string) => `loki-search-opt-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

export interface CommandHit {
  id: string;
  label: string;
  keys: string | null;
}

type Row =
  | { kind: "hit"; hit: SearchHit }
  | { kind: "command"; command: CommandHit }
  | { kind: "model"; model: SwitchRow }
  | { kind: "mode"; mode: SharedMode };
const rowKey = (r: Row) =>
  r.kind === "hit" ? r.hit.key : r.kind === "command" ? `command:${r.command.id}` : r.kind === "model" ? `model:${r.model.key}` : `mode:${r.mode.id}`;

const COMMANDS_MAX = 5;
const MODELS_MAX = 3;
const MODELS_PREFIX = /^models?\s$/i;
const PERMISSIONS_PREFIX = /^(permissions?|modes?)\s$/i;

export function matchModes(modes: SharedModes | null | undefined, typed: string, inScope: boolean): SharedMode[] {
  if (!modes) return [];
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return inScope ? [...modes.list] : [];
  const named = modes.list.filter((m) => {
    const said = `${m.label} ${m.description}`.toLowerCase().split(/[^a-z0-9]+/);
    return words.every((w) => said.some((x) => x.startsWith(w)));
  });
  if (named.length > 0 || inScope) return named;
  return words.every((w) => "permission mode".includes(w)) && typed.length >= 3 ? [...modes.list] : [];
}

export function matchCommands(commands: readonly CommandHit[], typed: string): CommandHit[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return commands.filter((c) => words.every((w) => c.label.toLowerCase().includes(w))).slice(0, COMMANDS_MAX);
}

export function matchModels(models: SharedModels | null, typed: string): SwitchRow[] {
  if (!models?.entries || !typed) return [];
  return switcherGroups(models.entries, models.current, models.busy, typed)
    .flatMap((g) => g.rows)
    .filter((r) => !r.off)
    .slice(0, MODELS_MAX);
}

const EMPTY_SOURCE: SwitchSource = { entries: null, current: null, currentEffort: null, busy: false, usual: [], pick: () => {} };

type CategoryFilter = "all" | "desks" | "agents" | "goals" | "commands";

const GROUP_BADGE: Record<GroupId, string> = {
  desks: "Chat",
  agents: "Agent",
  goals: "Goal",
  labels: "Label",
  waiting: "Waiting",
  pages: "Page",
};

export function SearchSheet({
  sources,
  here,
  avatar,
  onOpen,
  onClose,
  scope = "all",
  onScope = () => {},
  models = null,
  commands = [],
  onCommand = () => {},
}: {
  sources: SearchSources;
  here: string | null;
  avatar: (agentId: string) => string | null;
  onOpen: (hit: SearchHit) => void;
  onClose: () => void;
  scope?: CommandScope;
  onScope?: (scope: CommandScope) => void;
  models?: SharedModels | null;
  commands?: readonly CommandHit[];
  onCommand?: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [placeKeys, setPlaceKeys] = useState(() => recentPlaces.read());
  const [filter, setFilter] = useState<CategoryFilter>("all");
  const [showPreview, setShowPreview] = useState(true);
  const modes = models?.modes ?? null;
  const currentModeAt = Math.max(0, modes?.list.findIndex((m) => m.id === modes.current) ?? 0);
  const [active, setActive] = useState(() => (scope === "permissions" ? currentModeAt : 0));
  const scroller = useRef<HTMLDivElement>(null);
  const inModels = scope === "models";
  const inModes = scope === "permissions";
  const scoped = inModels || inModes;

  const typed = cleanQuery(query);
  const index = useMemo(() => buildIndex(sources), [sources]);
  const rawGroups = useMemo(() => search(index, typed), [index, typed]);
  const groups = useMemo(() => {
    if (scoped || filter === "commands") return [];
    if (filter === "all") return rawGroups;
    return rawGroups.filter((g) => g.id === filter);
  }, [rawGroups, scoped, filter]);
  const places = useMemo(
    () =>
      typed || scoped || filter !== "all"
        ? []
        : recentPlaceHits(
            placeKeys.filter((k) => k !== here),
            sources,
          ),
    [typed, scoped, filter, placeKeys, here, sources],
  );
  const fallbackChats = useMemo(() => {
    if (typed || scoped || (filter !== "all" && filter !== "desks")) return [];
    const exclude = new Set<string>([...(here ? [here] : []), ...places.map((p) => p.place)]);
    return defaultDeskHits(sources, exclude, filter === "desks" ? 12 : 5);
  }, [typed, scoped, filter, here, places, sources]);
  const unfilteredHits = useMemo(() => {
    if (typed || scoped) return [];
    if (filter === "agents") {
      return sources.agents.map((a): SearchHit => ({
        key: `agent:${a.id}`,
        place: `agent:${a.id}`,
        group: "agents",
        title: a.name,
        preview: "Agent",
        target: { kind: "agent", agentId: a.id },
        lead: { agent: a },
        dim: false,
      }));
    }
    if (filter === "goals") {
      return (sources.goals ?? [])
        .filter((g) => g.status === "active" || g.status === "suggested")
        .map((g): SearchHit => ({
          key: `goal:${g.id}`,
          place: `goal:${g.id}`,
          group: "goals",
          title: g.title,
          preview: HORIZON_LABEL[g.horizon],
          target: { kind: "goal", goalId: g.id },
          lead: { icon: "target" },
          dim: false,
        }));
    }
    return [];
  }, [typed, scoped, filter, sources]);

  const commandHits = scoped
    ? []
    : filter === "commands" && !typed
      ? [...commands]
      : filter === "commands"
        ? matchCommands(commands, typed)
        : filter === "all" && !typed
          ? commands.slice(0, 4)
          : filter === "all"
            ? matchCommands(commands, typed)
            : [];
  const modelHits = !scoped && filter === "all" ? matchModels(models, typed) : [];
  const modeHits = !scoped && filter === "all" ? matchModes(modes, typed, false) : inModes ? matchModes(modes, typed, true) : [];
  const displayedHits = typed ? flatHits(groups) : filter === "all" ? [...places, ...fallbackChats] : filter === "desks" ? fallbackChats : unfilteredHits;
  const rows: Row[] = inModes
    ? modeHits.map((mode): Row => ({ kind: "mode", mode }))
    : [
        ...displayedHits.map((hit): Row => ({ kind: "hit", hit })),
        ...commandHits.map((command): Row => ({ kind: "command", command })),
        ...modelHits.map((model): Row => ({ kind: "model", model })),
        ...modeHits.map((mode): Row => ({ kind: "mode", mode })),
      ];
  const found = inModes ? modeHits.length : rows.length;
  const at = Math.min(active, rows.length - 1);
  const current = at >= 0 ? rows[at] : null;
  const sw = useModelSwitch(models ?? EMPTY_SOURCE, inModels ? typed : "");

  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [typed, scope, filter]);
  useEffect(() => {
    if (current && !inModels) document.getElementById(optionId(rowKey(current)))?.scrollIntoView({ block: "nearest" });
  }, [current, inModels]);

  const open = (hit: SearchHit) => {
    recentPlaces.add(hit.place);
    onOpen(hit);
  };
  const pickModel = (row: SwitchRow, effort?: ReasoningEffort | null) => {
    if (!models) return;
    sw.pick(row, effort);
    onClose();
  };
  const modelSwitch = { ...sw, pick: pickModel };
  const take = (r: Row) => {
    if (r.kind === "hit") {
      open(r.hit);
    } else if (r.kind === "command") {
      onClose();
      onCommand(r.command.id);
    } else if (r.kind === "mode") {
      modes?.pick(r.mode.id);
      onClose();
    } else if (models) {
      models.pick(selectionOf(preferredModelEntry(r.model.group, models.currentEffort)));
      onClose();
    }
  };
  const enterScope = (to: CommandScope) => {
    onScope(to);
    setFilter("all");
    setQuery("");
    setActive(to === "permissions" ? currentModeAt : 0);
  };
  const enterModels = () => enterScope("models");
  const leaveModels = () => {
    onScope("all");
    setFilter("all");
    setQuery("");
    setActive(0);
  };
  const pickFilter = (next: CategoryFilter) => {
    if (scoped) onScope("all");
    setFilter(next);
    setActive(0);
  };

  const starts = groupStarts(groups);
  const hitRow = (h: SearchHit, i: number) => (
    <HitRow key={h.key} hit={h} selected={current?.kind === "hit" && current.hit === h} avatar={avatar} onPoint={() => setActive(i)} onOpen={() => open(h)} />
  );
  const searchCount = displayedHits.length;
  const activeId = inModels ? (sw.active ? modelOptionId(sw.active.key) : undefined) : current ? optionId(rowKey(current)) : undefined;
  const filterChipCls = (on: boolean) =>
    `inline-flex h-6 cursor-pointer items-center rounded-md border-0 px-2 font-sans text-xs transition-colors ${
      on ? "bg-loki-selection font-semibold text-loki-fg" : "bg-transparent text-loki-muted hover:bg-loki-hover hover:text-loki-fg"
    }`;
  return (
    <Sheet
      label={inModels ? "Switch model" : inModes ? "Change permission mode" : "Search"}
      onClose={onClose}
      width={820}
      top="10vh"
      className="overflow-hidden"
      style={{ height: "min(540px, 78vh)" }}
      cardProps={{ "data-search": "" }}
    >
      <form
        role="search"
        className="m-0 flex flex-none items-center gap-3 border-b border-loki-border px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (inModels) {
            if (sw.active) pickModel(sw.active);
          } else if (current) take(current);
        }}
      >
        <Icon name="search" size={18} className="text-loki-muted" />
        {scoped && (
          <span className="inline-flex flex-none items-center gap-0.5 rounded-sm bg-loki-selection py-0.5 pr-1 pl-2 text-xs font-semibold text-loki-fg">
            {inModels ? "Models" : "Permissions"}
            <button
              type="button"
              className="grid size-4 cursor-default place-items-center rounded-sm border-0 bg-transparent p-0 text-loki-muted"
              aria-label="Search everything"
              tabIndex={-1}
              onPointerDown={(e) => e.preventDefault()}
              onClick={leaveModels}
            >
              <Icon name="close" size={12} />
            </button>
          </span>
        )}
        <input
          className="min-w-0 flex-1 border-0 bg-transparent py-1 font-sans text-base leading-snug text-loki-fg placeholder:text-loki-muted placeholder:opacity-100"
          value={query}
          onChange={(e) => {
            const text = e.target.value.slice(0, 200);
            if (!scoped && models && MODELS_PREFIX.test(text)) return enterModels();
            if (!scoped && modes && PERMISSIONS_PREFIX.test(text)) return enterScope("permissions");
            setQuery(text);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (inModels) {
              if (e.key === "Backspace" && !query) {
                e.preventDefault();
                leaveModels();
              } else if (sw.onKey(e.key)) e.preventDefault();
              return;
            }
            if (inModes && e.key === "Backspace" && !query) {
              e.preventDefault();
              leaveModels();
              return;
            }
            if (e.key === "Tab" && !e.shiftKey && !inModes && (current?.kind === "model" || current?.kind === "mode")) {
              e.preventDefault();
              enterScope(current.kind === "model" ? "models" : "permissions");
              return;
            }
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            if (rows.length) setActive((a) => (Math.min(a, rows.length - 1) + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length);
          }}
          placeholder={
            inModels
              ? models?.agentName
                ? `Switch ${models.agentName}'s model`
                : "Switch model"
              : inModes
                ? "Change this chat's permission mode"
                : "Search chats, agents, goals, or run a command…"
          }
          aria-label={inModels ? "Switch model" : inModes ? "Change permission mode" : "Search"}
          role="combobox"
          aria-expanded={inModels ? sw.groups.length > 0 : rows.length > 0}
          aria-controls={inModels ? "loki-model-switch-list" : LIST_ID}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          aria-describedby={scoped ? undefined : "loki-search-coverage"}
          autoComplete="off"
          spellCheck={false}
          data-1p-ignore
          data-form-type="other"
        />
        {!inModels && (
          <button
            type="button"
            className={`grid size-7 flex-none cursor-pointer place-items-center rounded-md border-0 p-0 transition-colors ${
              showPreview ? "bg-loki-hover text-loki-fg" : "bg-transparent text-loki-muted hover:bg-loki-hover hover:text-loki-fg"
            }`}
            aria-label={showPreview ? "Hide preview" : "Show preview"}
            aria-pressed={showPreview}
            title={showPreview ? "Hide preview pane" : "Show preview pane"}
            tabIndex={-1}
            onPointerDown={keepFocusInField}
            onClick={() => setShowPreview((p) => !p)}
          >
            <PanelRightIcon className="size-4" aria-hidden />
          </button>
        )}
      </form>
      <div className="flex flex-none items-center gap-1 overflow-x-auto border-b border-loki-border px-3 py-1">
        <button type="button" className={filterChipCls(!scoped && filter === "all")} onPointerDown={keepFocusInField} onClick={() => pickFilter("all")}>
          All
        </button>
        <button type="button" className={filterChipCls(!scoped && filter === "desks")} onPointerDown={keepFocusInField} onClick={() => pickFilter("desks")}>
          Chats
        </button>
        <button type="button" className={filterChipCls(!scoped && filter === "agents")} onPointerDown={keepFocusInField} onClick={() => pickFilter("agents")}>
          Agents
        </button>
        <button type="button" className={filterChipCls(!scoped && filter === "goals")} onPointerDown={keepFocusInField} onClick={() => pickFilter("goals")}>
          Goals
        </button>
        {commands.length > 0 && (
          <button
            type="button"
            className={filterChipCls(!scoped && filter === "commands")}
            onPointerDown={keepFocusInField}
            onClick={() => pickFilter("commands")}
          >
            Commands
          </button>
        )}
        {models !== null && (
          <button type="button" className={filterChipCls(inModels)} onPointerDown={keepFocusInField} onClick={enterModels}>
            Models
          </button>
        )}
        {modes !== null && (
          <button type="button" className={filterChipCls(inModes)} onPointerDown={keepFocusInField} onClick={() => enterScope("permissions")}>
            Permissions
          </button>
        )}
      </div>
      <p className="sr-only" aria-live="polite">
        {!inModels && typed ? (found ? `${found} ${found === 1 ? "result" : "results"}` : "No results") : ""}
      </p>
      <div className="flex min-h-0 flex-1">
        <div ref={scroller} className="min-w-0 flex-1 overflow-y-auto p-2">
          {inModels ? (
            models ? (
              <ModelSwitchList sw={modelSwitch} query={typed} />
            ) : (
              <div className={SEARCH_EMPTY}>
                <p className={SEARCH_MISS}>Open a chat to switch its model</p>
              </div>
            )
          ) : inModes ? (
            modes ? (
              <>
                <div id={LIST_ID} role="listbox" aria-label="Permission modes">
                  <ul className={LIST_CLS} role="presentation">
                    {modeHits.map((m, i) => (
                      <ModeRow
                        key={m.id}
                        mode={m}
                        current={m.id === modes.current}
                        selected={current?.kind === "mode" && current.mode.id === m.id}
                        onPoint={() => setActive(i)}
                        onPick={() => take({ kind: "mode", mode: m })}
                      />
                    ))}
                  </ul>
                </div>
                {modeHits.length === 0 && (
                  <div className={SEARCH_EMPTY}>
                    <p className={SEARCH_MISS}>No mode matches “{typed}”</p>
                  </div>
                )}
              </>
            ) : (
              <div className={SEARCH_EMPTY}>
                <p className={SEARCH_MISS}>Open a chat to change its permission mode</p>
              </div>
            )
          ) : (
            <>
              {!typed && filter === "all" && places.length > 0 && (
                <div className={SEARCH_GROUP_HEAD}>
                  <span id="loki-search-recent" className={SEARCH_GROUP_TITLE}>
                    Recent
                  </span>
                  <span className="flex-1" />
                  <button
                    type="button"
                    className="cursor-pointer rounded-md border-0 bg-transparent px-1 py-0 font-sans text-xs text-loki-muted hover:text-loki-fg"
                    onClick={() => (recentPlaces.clear(), setPlaceKeys([]))}
                  >
                    Clear
                  </button>
                </div>
              )}
              <div
                id={LIST_ID}
                role="listbox"
                aria-label={typed ? "Results" : undefined}
                aria-labelledby={typed || places.length === 0 ? undefined : "loki-search-recent"}
              >
                {typed ? (
                  groups.map((g, gi) => (
                    <Group key={g.id} title={g.title} note={g.total > g.hits.length ? `${g.hits.length} of ${g.total}` : null}>
                      {g.hits.map((h, i) => hitRow(h, starts[gi] + i))}
                    </Group>
                  ))
                ) : filter === "all" ? (
                  <>
                    {places.length > 0 && (
                      <ul className={LIST_CLS} role="presentation">
                        {places.map((h, i) => hitRow(h, i))}
                      </ul>
                    )}
                    {fallbackChats.length > 0 && <Group title="Chats">{fallbackChats.map((h, i) => hitRow(h, places.length + i))}</Group>}
                  </>
                ) : (
                  displayedHits.length > 0 && (
                    <ul className={LIST_CLS} role="presentation">
                      {displayedHits.map((h, i) => hitRow(h, i))}
                    </ul>
                  )
                )}
                {commandHits.length > 0 && (
                  <Group title={typed || filter === "commands" ? "Commands" : "Quick actions"}>
                    {commandHits.map((c, i) => (
                      <CommandRow
                        key={c.id}
                        command={c}
                        selected={current?.kind === "command" && current.command.id === c.id}
                        onPoint={() => setActive(searchCount + i)}
                        onRun={() => take({ kind: "command", command: c })}
                      />
                    ))}
                  </Group>
                )}
                {modelHits.length > 0 && (
                  <Group title="Models" note={`Tab for all of ${models?.agentName ?? "this chat"}'s models`}>
                    {modelHits.map((m, i) => (
                      <ModelRow
                        key={m.key}
                        row={m}
                        selected={current?.kind === "model" && current.model.key === m.key}
                        onPoint={() => setActive(searchCount + commandHits.length + i)}
                        onPick={() => take({ kind: "model", model: m })}
                      />
                    ))}
                  </Group>
                )}
                {modeHits.length > 0 && modes && (
                  <Group title="Permissions" note="Applies to this chat">
                    {modeHits.map((m, i) => (
                      <ModeRow
                        key={m.id}
                        mode={m}
                        current={m.id === modes.current}
                        selected={current?.kind === "mode" && current.mode.id === m.id}
                        onPoint={() => setActive(searchCount + commandHits.length + modelHits.length + i)}
                        onPick={() => take({ kind: "mode", mode: m })}
                      />
                    ))}
                  </Group>
                )}
              </div>
              {typed && rows.length === 0 && (
                <div className={SEARCH_EMPTY}>
                  <p className={SEARCH_MISS}>No matches for “{typed}”</p>
                </div>
              )}
              {!typed && rows.length === 0 && (
                <div className={SEARCH_EMPTY}>
                  <p className={SEARCH_MISS}>Search loki</p>
                  <p className="loki-meta loki-meta--wrap m-0">Chats, agents, goals and pages you open show here.</p>
                </div>
              )}
            </>
          )}
        </div>
        {showPreview && !inModels && <SearchPreviewPane current={current} sources={sources} avatar={avatar} onTake={take} />}
      </div>
      {inModels ? (
        models && <ModelSwitchFoot sw={modelSwitch} />
      ) : (
        <div className="flex flex-none items-center gap-4 border-t border-loki-border bg-loki-bg px-4 py-2 text-xs text-loki-muted">
          <span id="loki-search-coverage" className="sr-only">
            {coverageLine({ commands: commands.length > 0, chat: models !== null })}
          </span>
          <span>↑↓ Navigate</span>
          <span>{formatKeys("enter")} Open</span>
          {!inModes && <span>Tab Scope</span>}
          <span className="ml-auto">Esc Close</span>
        </div>
      )}
    </Sheet>
  );
}

function ModeRow({
  mode,
  current,
  selected,
  onPoint,
  onPick,
}: {
  mode: SharedMode;
  current: boolean;
  selected: boolean;
  onPoint: () => void;
  onPick: () => void;
}) {
  return (
    <li id={optionId(`mode:${mode.id}`)} role="option" aria-selected={selected} className={LIST_ITEM_CLS}>
      <div className={searchRowClass(selected)} onPointerDown={keepFocusInField} onPointerMove={selected ? undefined : onPoint} onClick={onPick}>
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="truncate font-semibold text-loki-fg">{mode.label}</span>
          {mode.description && <span className="min-w-0 flex-1 truncate text-xs text-loki-muted">— {mode.description}</span>}
        </span>
        {current && <Icon name="check" size={16} className="flex-none text-loki-accent" />}
      </div>
    </li>
  );
}

function CommandRow({ command, selected, onPoint, onRun }: { command: CommandHit; selected: boolean; onPoint: () => void; onRun: () => void }) {
  return (
    <li id={optionId(`command:${command.id}`)} role="option" aria-selected={selected} className={LIST_ITEM_CLS}>
      <div className={searchRowClass(selected)} onPointerDown={keepFocusInField} onPointerMove={selected ? undefined : onPoint} onClick={onRun}>
        <span className="relative inline-flex flex-none">
          <ListIcon name="menu" />
        </span>
        <span className="min-w-0 flex-1 truncate font-semibold text-loki-fg">{command.label}</span>
        {command.keys && (
          <span className="loki-meta flex-none" aria-hidden>
            {command.keys}
          </span>
        )}
      </div>
    </li>
  );
}

function groupStarts(groups: ReadonlyArray<{ hits: readonly unknown[] }>): number[] {
  const out: number[] = [];
  let at = 0;
  for (const g of groups) {
    out.push(at);
    at += g.hits.length;
  }
  return out;
}

function Group({ title, note, children }: { title: string; note?: string | null; children: ReactNode }) {
  const id = `loki-search-group-${title.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <div role="group" aria-labelledby={id} className={SEARCH_GROUP}>
      <div className={SEARCH_GROUP_HEAD}>
        <span id={id} className={SEARCH_GROUP_TITLE}>
          {title}
        </span>
        {note && <span className="loki-meta">{note}</span>}
      </div>
      <ul className={LIST_CLS} role="presentation">
        {children}
      </ul>
    </div>
  );
}

function HitRow({
  hit,
  selected,
  avatar,
  onPoint,
  onOpen,
}: {
  hit: SearchHit;
  selected: boolean;
  avatar: (agentId: string) => string | null;
  onPoint: () => void;
  onOpen: () => void;
}) {
  const lead = "agent" in hit.lead ? <AgentFace name={hit.lead.agent.name} src={avatar(hit.lead.agent.id)} /> : <ListIcon name={hit.lead.icon} />;
  return (
    <li id={optionId(hit.key)} role="option" aria-selected={selected} className={LIST_ITEM_CLS} data-dim={hit.dim || undefined} data-launch={hit.key}>
      <div className={searchRowClass(selected)} onPointerDown={keepFocusInField} onPointerMove={selected ? undefined : onPoint} onClick={onOpen}>
        <span className="relative inline-flex flex-none">{lead}</span>
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="truncate font-semibold text-loki-fg">{hit.title}</span>
          {hit.preview && <span className="min-w-0 flex-1 truncate text-xs text-loki-muted">— {hit.preview}</span>}
        </span>
        {selected && (
          <span className="loki-meta flex-none" aria-hidden>
            {formatKeys("enter")}
          </span>
        )}
      </div>
    </li>
  );
}

function SearchPreviewPane({
  current,
  sources,
  avatar,
  onTake,
}: {
  current: Row | null;
  sources: SearchSources;
  avatar: (agentId: string) => string | null;
  onTake: (r: Row) => void;
}) {
  if (!current) {
    return (
      <aside className="hidden w-72 flex-none flex-col justify-center gap-2 border-l border-loki-border bg-loki-bg p-4 text-xs text-loki-muted sm:flex">
        <p className="m-0 font-semibold text-loki-fg">Quick Find</p>
        <p className="m-0 leading-relaxed">Select a result or press ↑ ↓ to preview details before opening.</p>
      </aside>
    );
  }
  if (current.kind === "command") {
    return (
      <aside className="hidden w-72 flex-none flex-col gap-3 overflow-y-auto border-l border-loki-border bg-loki-bg p-4 sm:flex">
        <span className="w-fit rounded-sm bg-loki-selection px-2 py-0.5 text-xs font-semibold text-loki-muted">Command</span>
        <div className="flex items-center gap-2">
          <ListIcon name="menu" />
          <h3 className="m-0 min-w-0 flex-1 truncate text-base font-bold text-loki-fg">{current.command.label}</h3>
        </div>
        {current.command.keys && (
          <div className="flex items-center gap-2 text-xs text-loki-muted">
            <span>Shortcut</span>
            <Kbd>{current.command.keys}</Kbd>
          </div>
        )}
        <div className="mt-auto border-t border-loki-border pt-3">
          <button
            type="button"
            className="inline-flex h-7 cursor-pointer items-center rounded-md border border-loki-border bg-transparent px-3 font-sans text-xs font-semibold text-loki-fg hover:bg-loki-hover"
            onPointerDown={keepFocusInField}
            onClick={() => onTake(current)}
          >
            Run Command
          </button>
        </div>
      </aside>
    );
  }
  if (current.kind === "mode") {
    return (
      <aside className="hidden w-72 flex-none flex-col gap-3 overflow-y-auto border-l border-loki-border bg-loki-bg p-4 sm:flex">
        <span className="w-fit rounded-sm bg-loki-selection px-2 py-0.5 text-xs font-semibold text-loki-muted">Permission</span>
        <h3 className="m-0 text-base font-bold text-loki-fg">{current.mode.label}</h3>
        {current.mode.description && <p className="m-0 text-xs leading-relaxed text-loki-muted">{current.mode.description}</p>}
        <div className="mt-auto border-t border-loki-border pt-3">
          <button
            type="button"
            className="inline-flex h-7 cursor-pointer items-center rounded-md border border-loki-border bg-transparent px-3 font-sans text-xs font-semibold text-loki-fg hover:bg-loki-hover"
            onPointerDown={keepFocusInField}
            onClick={() => onTake(current)}
          >
            Apply Mode
          </button>
        </div>
      </aside>
    );
  }
  if (current.kind === "model") {
    return (
      <aside className="hidden w-72 flex-none flex-col gap-3 overflow-y-auto border-l border-loki-border bg-loki-bg p-4 sm:flex">
        <span className="w-fit rounded-sm bg-loki-selection px-2 py-0.5 text-xs font-semibold text-loki-muted">Model</span>
        <h3 className="m-0 text-base font-bold text-loki-fg">{current.model.name}</h3>
        {current.model.line && <p className="m-0 text-xs text-loki-muted">{current.model.line}</p>}
        <div className="mt-auto border-t border-loki-border pt-3">
          <button
            type="button"
            className="inline-flex h-7 cursor-pointer items-center rounded-md border border-loki-border bg-transparent px-3 font-sans text-xs font-semibold text-loki-fg hover:bg-loki-hover"
            onPointerDown={keepFocusInField}
            onClick={() => onTake(current)}
          >
            Switch Model
          </button>
        </div>
      </aside>
    );
  }
  const hit = current.hit;
  const target = hit.target;
  const lead = "agent" in hit.lead ? <AgentFace name={hit.lead.agent.name} src={avatar(hit.lead.agent.id)} /> : <ListIcon name={hit.lead.icon} />;
  const desk = target.kind === "desk" ? sources.desks.find((d) => d.agent_id === target.agentId && d.conversation_id === target.conversationId) : null;
  const goal = target.kind === "goal" ? sources.goals?.find((g) => g.id === target.goalId) : null;
  const agentChats = target.kind === "agent" ? sources.desks.filter((d) => d.agent_id === target.agentId && d.status === "live").length : 0;
  return (
    <aside className="hidden w-72 flex-none flex-col gap-3 overflow-y-auto border-l border-loki-border bg-loki-bg p-4 sm:flex">
      <span className="w-fit rounded-sm bg-loki-selection px-2 py-0.5 text-xs font-semibold text-loki-muted">{GROUP_BADGE[hit.group]}</span>
      <div className="flex items-start gap-2">
        <span className="relative mt-0.5 inline-flex flex-none">{lead}</span>
        <h3 className="m-0 min-w-0 flex-1 text-base font-bold leading-snug text-loki-fg wrap-anywhere">{hit.title}</h3>
      </div>
      {hit.preview && <p className="m-0 text-xs text-loki-muted">{hit.preview}</p>}
      {desk && (
        <div className="grid gap-1 border-t border-loki-border pt-3 text-xs text-loki-muted">
          {desk.purpose && <p className="m-0 pb-1 text-loki-fg">{desk.purpose}</p>}
          <div>Status: {desk.active ? "Running" : desk.status}</div>
          {desk.last_active && <div>Updated {ago(desk.last_active)}</div>}
          {desk.cwd && <div className="truncate font-mono">{desk.cwd}</div>}
        </div>
      )}
      {goal && (
        <div className="grid gap-2 border-t border-loki-border pt-3 text-xs">
          <div className="text-loki-muted">
            {HORIZON_LABEL[goal.horizon]} · {STATUS_LABEL[goal.status]}
          </div>
          {goal.why && <p className="m-0 leading-relaxed text-loki-fg">{goal.why}</p>}
          {goal.next_step && <p className="m-0 text-loki-muted">Next: {goal.next_step}</p>}
        </div>
      )}
      {hit.target.kind === "agent" && (
        <div className="border-t border-loki-border pt-3 text-xs text-loki-muted">
          {agentChats} active {agentChats === 1 ? "chat" : "chats"}
        </div>
      )}
      <div className="mt-auto border-t border-loki-border pt-3">
        <button
          type="button"
          className="inline-flex h-7 cursor-pointer items-center rounded-md border border-loki-border bg-transparent px-3 font-sans text-xs font-semibold text-loki-fg hover:bg-loki-hover"
          onPointerDown={keepFocusInField}
          onClick={() => onTake(current)}
        >
          Open
        </button>
      </div>
    </aside>
  );
}
