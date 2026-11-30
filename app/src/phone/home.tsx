import { useEffect, useEffectEvent, useMemo, useState, type ReactNode } from "react";
import { labelQuery, toggleLabelTerm, type LabelView } from "../../../core/labels.ts";
import { labelColor } from "../chat/labels";
import type { AttentionItem } from "../../../core/attention/model.ts";
import type { Runtime } from "../../../core/attention/protocol.ts";
import { ago } from "../shared/ago";
import { AgentFace } from "../workspace/agent-chip";
import type { Homes } from "../shell/chat-sidebar";
import { HomeMark } from "../shell/home-mark";
import { deskRowState } from "../shell/sidebar-model";
import { avatarUrl } from "../workspace/env";

import { BADGE } from "../workspace/catch-up";
import { agentChips } from "../shell/chat-tree";
import type { SidebarSection } from "../shell/sidebar-model";
import { Button, Chip, Field, Sheet } from "../components";
import { Icon, type IconName } from "./icons";
import { chatTitle, homeLists, shortcutLine, type HomeAttention, type HomeCounts, type LinkState, type Shortcut } from "./model";
import type { Me } from "./pair";
import { navigate, openConversation, type Route } from "./router";
import { PhoneRow, PRESENCE_DOT, RowIcon, RowSection, SkeletonRows } from "./rows";
import {
  PHONE_EMPTY,
  PHONE_ERROR,
  PHONE_ICON_BTN,
  PHONE_LIST,
  PHONE_META,
  PHONE_PAGE,
  PHONE_SHEET,
  PHONE_SHEET_STYLE,
  PHONE_TITLE,
  PHONE_TYPE,
  Scroll,
  safeX,
  useTopClearance,
} from "./ui";
import { RenameSheet } from "./rename-sheet";
import { chosenFolder, folderName, foldersOf, shownFolders } from "./new-chat-folders";
import { canRename } from "../shell/sidebar-model";
import type { ChatSummary } from "../../../core/frame-types.ts";
import { messageOf } from "../../../core/errors.ts";
import { isMainChat } from "../../../core/chat-scope.ts";

export function openChat(d: ChatSummary) {
  if (d.agent_id && d.conversation_id) openConversation(d.agent_id, d.conversation_id);
}

export type ArchiveChat = (d: ChatSummary, archived: boolean) => Promise<string | null>;
export type RenameChatTitle = (d: ChatSummary, name: string) => Promise<string | null>;
export type SetChatPurpose = (d: ChatSummary, purpose: string) => Promise<string | null>;

const LINK_WORD: Record<LinkState, string> = { online: "Mac connected", connecting: "connecting to the Mac", offline: "Mac unreachable" };

export function Home({
  me,
  link,
  desks,
  desksLoaded,
  agents,
  items,
  laneItems = items,
  due,
  hidden = false,
  banner,
  onRefresh,
  onPin,
  onArchive,
  onRename,
  onPurpose = null,
  recentFolders,
  onCreate,
  homes,
  labelList = null,
  onTopCard,
}: {
  me: Me;
  link: LinkState;
  desks: ChatSummary[];
  desksLoaded: boolean;
  agents: Array<{ id: string; name: string }>;
  items: AttentionItem[];
  laneItems?: AttentionItem[];
  due: number;
  hidden?: boolean;
  banner?: ReactNode;
  onRefresh: () => void;
  homes?: Homes;
  labelList?: LabelView[] | null;
  onPin: (agentId: string, conversationId: string, pinned: boolean) => void;
  onArchive: ArchiveChat | null;
  onRename: RenameChatTitle | null;
  onPurpose?: SetChatPurpose | null;
  recentFolders: () => Promise<Partial<Record<string, string[]>>>;
  onCreate: (agentId: string, folder: string, name: string) => Promise<Runtime>;
  onTopCard: (item: AttentionItem) => void;
}) {
  const [query, setQuery] = useState("");
  const [folded, setFolded] = useState<string[]>(loadFolds);
  const toggleFold = (id: string) => {
    const next = folded.includes(id) ? folded.filter((x) => x !== id) : [...folded, id];
    setFolded(next);
    saveFolds(next);
  };
  const [sheet, setSheet] = useState<"menu" | "new" | null>(null);
  const [acting, setActing] = useState<ChatSummary | null>(null);

  const refresh = useEffectEvent(onRefresh);
  useEffect(() => refresh(), []);

  const marks = useMemo(() => {
    const m = new Map<string, AttentionItem>();
    for (const i of items) m.set(`${i.agent_id}/${i.id}`, i);
    return m;
  }, [items]);
  const chips = useMemo(() => agentChips(agents, desks), [agents, desks]);
  const { counts, attention, more, groups } = useMemo(
    () => homeLists({ desks, items, laneItems, query, agents: chips, due }),
    [desks, items, laneItems, query, chips, due],
  );
  const filtered = !!query.trim();

  return (
    <div className={PHONE_PAGE} hidden={hidden}>
      <HomeHeader me={me} link={link} filtered={filtered} onMenu={() => setSheet("menu")} banner={banner} />
      <Scroll memory="home" flush flip={filtered ? undefined : homeOrder(attention, more, groups, folded)}>
        <ShortcutRail counts={counts} />
        <FilterPills query={query} labelList={labelList} onQuery={setQuery} />

        <AttentionSection attention={attention} more={more} waiting={counts.flow} onTopCard={onTopCard} />
        <DeskSections
          groups={groups}
          marks={marks}
          homes={homes}
          folded={folded}
          onToggle={toggleFold}
          empty={desks.length === 0}
          loaded={desksLoaded}
          nothingMatches={desks.length > 0 && filtered && groups.length === 0 && attention.length === 0}
          filtered={filtered}
          onActions={setActing}
          onNew={() => setSheet("new")}
          onClearFilters={() => setQuery("")}
        />
      </Scroll>
      <button
        type="button"
        className="loki-phone-compose absolute grid place-items-center w-14 h-14 p-0 border border-loki-glass-edge rounded-full glass shadow-float text-loki-fg cursor-pointer transition active:scale-95 active:bg-loki-hover"
        style={{
          zIndex: "var(--phone-layer-bar)",
          right: "calc(var(--phone-space-4) + var(--phone-safe-right))",
          bottom: "calc(max(var(--phone-nav-clearance, 0px), var(--phone-safe-bottom)) + var(--phone-space-3))",
        }}
        aria-label="New chat"
        onClick={() => setSheet("new")}
      >
        <Icon name="compose" size={24} />
      </button>

      {sheet === "menu" && (
        <HomeMenu query={query} labelList={labelList} onQuery={setQuery} onRefresh={() => (onRefresh(), setSheet(null))} onClose={() => setSheet(null)} />
      )}
      {sheet === "new" && <NewSheet agents={chips} defaultAgentId={null} recentFolders={recentFolders} onCreate={onCreate} onClose={() => setSheet(null)} />}
      {acting && <ActingDesk desk={acting} onPin={onPin} onArchive={onArchive} onRename={onRename} onPurpose={onPurpose} onClose={() => setActing(null)} />}
    </div>
  );
}

const homeOrder = (attention: HomeAttention[], more: number, groups: SidebarSection[], folded: string[]): string =>
  `${attention.map((a) => `${a.item.agent_id}/${a.item.id}`).join(",")}|${more > 0}|${groups.map((g) => (folded.includes(g.id) ? `${g.id}:-` : `${g.id}:${g.rows.map((r) => r.desk.scope).join(",")}`)).join(";")}`;

const FOLDS_KEY = "loki.phone.home.folded.v1";
function loadFolds(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(FOLDS_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function saveFolds(folded: string[]): void {
  try {
    localStorage.setItem(FOLDS_KEY, JSON.stringify(folded));
  } catch {}
}

function FilterPills({ query, labelList, onQuery }: { query: string; labelList: LabelView[] | null; onQuery: (q: string) => void }) {
  const { labels, text } = labelQuery(query);
  if (!labels.length && !text) return null;
  return (
    <div className="flex flex-wrap gap-x-2 gap-y-0 pt-1" style={safeX()} role="group" aria-label="Filters on">
      {labels.map((l) => (
        <FilterPill key={l} label={l} tone={labelColor(l, labelList)} onClear={() => onQuery(toggleLabelTerm(query, l))} />
      ))}
      {text && <FilterPill label={`\u201c${text}\u201d`} onClear={() => onQuery(labels.map((l) => `label:${l}`).join(" "))} />}
    </div>
  );
}

function ActingDesk({
  desk,
  onPin,
  onArchive,
  onRename,
  onPurpose,
  onClose,
}: {
  desk: ChatSummary;
  onPin: (agentId: string, conversationId: string, pinned: boolean) => void;
  onArchive: ArchiveChat | null;
  onRename: RenameChatTitle | null;
  onPurpose: SetChatPurpose | null;
  onClose: () => void;
}) {
  const { agent_id: agentId, conversation_id: conversationId } = desk;
  const pin = agentId && conversationId && desk.status === "live" ? (p: boolean) => onPin(agentId, conversationId, p) : null;
  return (
    <DeskActions
      desk={desk}
      onClose={onClose}
      onPin={pin}
      onArchive={onArchive ? (archived) => onArchive(desk, archived) : null}
      onRename={onRename ? (name) => onRename(desk, name) : null}
      onPurpose={onPurpose ? (purpose) => onPurpose(desk, purpose) : null}
    />
  );
}

function AttentionSection({
  attention,
  more,
  waiting,
  onTopCard,
}: {
  attention: HomeAttention[];
  more: number;
  waiting: number;
  onTopCard: (item: AttentionItem) => void;
}) {
  if (attention.length === 0) return null;
  return (
    <RowSection
      icon="inbox"
      title="Needs your attention"
      count={waiting}
      onTitle={() => navigate({ kind: "tab", tab: "flow" })}
      titleLabel={`Needs your attention, ${waiting} waiting. Open Flow`}
    >
      <ul className={PHONE_LIST} aria-label="Needs your attention">
        {attention.map((a) => (
          <AttentionRow key={`${a.item.agent_id}/${a.item.id}`} entry={a} onTopCard={onTopCard} />
        ))}
        {more > 0 && (
          <li data-flip="inbox-more">
            <button
              type="button"
              className="loki-phone-row flex-1 min-w-0 flex items-center gap-3 min-h-13 w-full py-2 border-0 bg-transparent text-loki-muted text-left cursor-pointer select-none active:bg-loki-hover"
              style={safeX()}
              data-launch="home:inbox-more"
              onClick={() => navigate({ kind: "tab", tab: "flow" })}
            >
              <span className="flex-1 min-w-0 grid gap-0.5 text-phone-link">{more} more in Flow</span>
            </button>
          </li>
        )}
      </ul>
    </RowSection>
  );
}

function DeskSections({
  groups,
  marks,
  homes,
  folded,
  onToggle,
  empty,
  loaded,
  nothingMatches,
  filtered,
  onActions,
  onNew,
  onClearFilters,
}: {
  groups: SidebarSection[];
  marks: Map<string, AttentionItem>;
  homes?: Homes;
  folded: string[];
  onToggle: (id: string) => void;
  empty: boolean;
  loaded: boolean;
  nothingMatches: boolean;
  filtered: boolean;
  onActions: (d: ChatSummary) => void;
  onNew: () => void;
  onClearFilters: () => void;
}) {
  return (
    <>
      {groups.map((g) => {
        const pinned = g.id === "pinned";
        return (
          <RowSection
            key={g.id}
            icon={pinned ? "pin" : "desk"}
            lead={pinned ? undefined : <AgentFace name={g.title} src={g.agentId ? avatarUrl(g.agentId) : null} size={20} />}
            title={g.title}
            aside={g.agentId ? homes?.of(g.agentId)?.name : undefined}
            count={g.waiting}
            open={filtered || !folded.includes(g.id)}
            onToggle={filtered ? undefined : () => onToggle(g.id)}
          >
            <ul className={PHONE_LIST} aria-label={pinned ? "Pinned chats" : `${g.title}'s chats`}>
              {g.rows.map((r) => (
                <DeskRow
                  key={r.desk.scope}
                  desk={r.desk}
                  mark={marks.get(`${r.desk.agent_id}/${r.desk.conversation_id}`)}
                  onActions={() => onActions(r.desk)}
                  homes={homes}
                  inPinned={pinned}
                />
              ))}
            </ul>
          </RowSection>
        );
      })}
      {!filtered && (
        <ul className={PHONE_LIST} aria-label="New chat">
          <li data-flip="new-workspace">
            <button
              type="button"
              className="loki-phone-row group flex-1 min-w-0 flex items-center gap-3 min-h-13 w-full py-2 border-0 bg-transparent text-loki-muted text-left cursor-pointer select-none active:bg-loki-hover"
              style={safeX()}
              data-quiet=""
              onClick={onNew}
            >
              <RowIcon name="plus" />
              <span className="flex-1 min-w-0 grid gap-0.5">New chat</span>
            </button>
          </li>
        </ul>
      )}
      {empty &&
        (loaded ? (
          <p className={`${PHONE_EMPTY} py-6`} style={{ ...safeX(), ...PHONE_TYPE.body }}>
            No chats yet. New chat starts one: an agent in a folder.
          </p>
        ) : (
          <SkeletonRows label="Reading the chats…" />
        ))}
      {nothingMatches && (
        <div className={`${PHONE_EMPTY} py-6`} style={{ ...safeX(), ...PHONE_TYPE.body }}>
          <p className="m-0">No chats match.</p>
          <Button size="touch" tone="paper" onClick={onClearFilters}>
            Clear Filter
          </Button>
        </div>
      )}
    </>
  );
}

function HomeHeader({ me, link, filtered, onMenu, banner }: { me: Me; link: LinkState; filtered: boolean; onMenu: () => void; banner?: ReactNode }) {
  const top = useTopClearance<HTMLElement>();
  return (
    <header
      ref={top}
      className="absolute top-0 inset-x-0 pointer-events-none [&>*]:pointer-events-auto"
      style={{ zIndex: "var(--phone-layer-bar)", paddingTop: "var(--phone-safe-top)", background: "linear-gradient(var(--loki-bg) 75%, transparent)" }}
    >
      <div className="flex items-center gap-3 min-h-16 pt-2 pb-3" style={safeX()}>
        <img src="/mark.png" alt="" aria-hidden className="block flex-none w-11 h-11 rounded-xl bg-loki-bg" width={44} height={44} />
        <h1 className={`${PHONE_TITLE} m-0 flex-1 min-w-0 truncate`} style={PHONE_TYPE.large} data-phone-heading tabIndex={-1}>
          loki
        </h1>
        <div className="flex items-center flex-none pr-1 rounded-full glass">
          <button
            type="button"
            className={`${PHONE_ICON_BTN} data-[on]:text-phone-link`}
            aria-label={filtered ? "Home menu, filters on" : "Home menu"}
            aria-haspopup="dialog"
            data-on={filtered || undefined}
            onClick={onMenu}
          >
            <Icon name="menu" size={22} />
          </button>
          <button
            type="button"
            className="relative grid place-items-center flex-none w-11 h-11 p-0 border-0 rounded-full bg-transparent cursor-pointer"
            aria-label={`More, ${me.name}, ${LINK_WORD[link]}`}
            data-launch="home:profile"
            onClick={() => navigate({ kind: "tab", tab: "more" })}
          >
            <span aria-hidden className="grid place-items-center w-9 h-9 rounded-full bg-phone-affirm text-phone-on-affirm font-bold" style={PHONE_TYPE.body}>
              {(me.name || "?").slice(0, 1).toUpperCase()}
            </span>
            <span
              aria-hidden
              className={`${PRESENCE_DOT} !right-0.5 !bottom-0.5 data-[link=offline]:border-loki-negative`}
              data-link={link}
              data-on={link === "online"}
            />
          </button>
        </div>
      </div>
      {banner}
    </header>
  );
}

const SHORTCUTS: Array<{ kind: Shortcut; label: string; icon: IconName; to: Route }> = [
  { kind: "flow", label: "Flow", icon: "inbox", to: { kind: "tab", tab: "flow" } },
  { kind: "learn", label: "Learn", icon: "learn", to: { kind: "learn" } },
  { kind: "agents", label: "Agents", icon: "agents", to: { kind: "tab", tab: "agents" } },
  { kind: "archive", label: "Archive", icon: "archive", to: { kind: "archive" } },
];

function ShortcutRail({ counts }: { counts: HomeCounts }) {
  return (
    <nav className="loki-phone-rail flex gap-2 overflow-x-auto overscroll-x-contain py-4 border-b border-loki-border" style={safeX()} aria-label="Shortcuts">
      {SHORTCUTS.map((s) => {
        const line = shortcutLine(s.kind, counts);
        const lit = (s.kind === "flow" && counts.flow > 0) || (s.kind === "learn" && counts.learn > 0);
        return (
          <button
            key={s.kind}
            type="button"
            className="flex-none w-28 min-h-23 flex flex-col items-start gap-0.5 p-3 box-border border border-loki-border rounded-xl bg-loki-panel text-loki-fg text-left cursor-pointer transition active:scale-95 data-[lit]:bg-loki-selection active:bg-loki-hover"
            data-lit={lit || undefined}
            data-launch={`home:${s.kind}`}
            aria-label={`${s.label}, ${line}`}
            onClick={() => navigate(s.to)}
          >
            <span className="relative mb-1">
              <Icon name={s.icon} size={22} />
              {lit && <span aria-hidden className="absolute -top-0.5 -right-1.5 w-2 h-2 rounded-full bg-phone-unread" />}
            </span>
            <span className="font-bold leading-tight" style={PHONE_TYPE.emph}>
              {s.label}
            </span>
            <span className="max-w-full truncate leading-tight text-loki-muted tabular-nums" style={PHONE_TYPE.meta}>
              {line}
            </span>
          </button>
        );
      })}
    </nav>
  );
}

function FilterPill({ label, tone, onClear }: { label: string; tone?: string; onClear: () => void }) {
  return (
    <button
      type="button"
      className="flex items-center min-h-11 max-w-full p-0 border-0 bg-transparent text-loki-fg cursor-pointer"
      aria-label={`Clear Filter ${label}`}
      onClick={onClear}
    >
      <span className="inline-flex items-center gap-1 min-w-0 h-8 px-3 box-border rounded-full bg-loki-accent-soft font-bold" style={PHONE_TYPE.meta}>
        {tone && <span aria-hidden className="size-2 flex-none rounded-full" style={{ background: tone }} />}
        <span className="min-w-0 truncate">{label}</span>
        <Icon name="close" size={14} />
      </span>
    </button>
  );
}

function AttentionRow({ entry: { item, desk, opens }, onTopCard }: { entry: HomeAttention; onTopCard: (item: AttentionItem) => void }) {
  const title = desk?.title ?? item.title ?? "New chat";
  const word = BADGE[item.status].label;
  const row = deskRowState(item, desk ?? { status: "live" });
  return (
    <PhoneRow
      title={title}
      flags={<span className="flex-none font-normal text-loki-muted">· {item.agent_name ?? "agent"}</span>}
      time={ago(item.last_message_at)}
      badge={row.badge}
      live={row.live}
      unread={row.unread}
      label={`${title}, ${item.agent_name ?? "agent"}, ${word}`}
      launch={`attention:${item.agent_id}/${item.id}`}
      flip={`conv:${item.agent_id}/${item.id}`}
      onOpen={() => {
        if (opens === "chat") openConversation(item.agent_id, item.id);
        else {
          onTopCard(item);
          navigate({ kind: "tab", tab: "flow" });
        }
      }}
    />
  );
}

export function DeskRow({
  desk: d,
  mark,
  onActions,
  homes,
  inPinned = false,
}: {
  desk: ChatSummary;
  mark: AttentionItem | undefined;
  onActions: (() => void) | null;
  homes?: Homes;
  inPinned?: boolean;
}) {
  const row = deskRowState(mark, d);
  const name = chatTitle(d);
  const agentHome = d.agent_id ? homes?.of(d.agent_id)?.mac : null;
  return (
    <PhoneRow
      title={name}
      flags={
        <>
          {d.pinned && !inPinned && <Icon name="pin" size={14} title="Pinned" className="text-loki-muted" />}
          <HomeMark row={d} agentHome={agentHome} here={homes?.here} />
        </>
      }
      time={ago(d.last_active)}
      badge={row.badge}
      live={row.live}
      unread={row.unread}
      dim={d.status !== "live" || d.reachable === false}
      label={`${name}, ${d.agent_name ?? "agent"}${d.pinned ? ", pinned" : ""}${row.badgeNoun ? `, ${row.badgeNoun}` : row.note ? `, ${row.note}` : ""}`}
      launch={`desk:${d.scope}`}
      flip={d.conversation_id ? `conv:${d.agent_id}/${d.conversation_id}` : undefined}
      onOpen={() => openChat(d)}
      onActions={onActions}
      actionsLabel={`Actions for ${name}`}
    />
  );
}

const canArchive = (d: ChatSummary) => !!d.conversation_id && !isMainChat(d.conversation_id) && d.status !== "deleted";

export function DeskActions({
  desk: d,
  onClose,
  onPin,
  onArchive,
  onRename,
  onPurpose = null,
}: {
  desk: ChatSummary;
  onClose: () => void;
  onPin: ((pinned: boolean) => void) | null;
  onArchive: ((archived: boolean) => Promise<string | null>) | null;
  onRename: ((name: string) => Promise<string | null>) | null;
  onPurpose?: ((purpose: string) => Promise<string | null>) | null;
}) {
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const archived = d.status === "archived";
  const archive = async () => {
    if (!onArchive) return;
    setBusy(true);
    setError(null);
    let err: string | null;
    try {
      err = await onArchive(!archived);
    } catch (e) {
      err = messageOf(e);
    }
    // Outside (React Compiler): it cannot compile a finally; the catch cannot throw, so this runs after either branch.
    setBusy(false);
    if (err) setError(err);
    else onClose();
  };
  if (renaming && onRename)
    return <RenameSheet name={d.title ?? ""} onRename={onRename} onClose={onClose} purpose={d.purpose} onPurpose={onPurpose ?? undefined} />;
  return (
    <Sheet label={`${chatTitle(d)} actions`} onClose={onClose} placement="bottom" className={PHONE_SHEET} style={PHONE_SHEET_STYLE}>
      <div className="flex items-center gap-3 min-w-0">
        <AgentFace name={d.agent_name} src={d.agent_id ? avatarUrl(d.agent_id) : null} size={36} />
        <div className="flex-1 min-w-0 grid gap-0.5">
          <div className={`${PHONE_TITLE} truncate`} style={PHONE_TYPE.emph}>
            {chatTitle(d)}
          </div>
          <div className={`${PHONE_META} truncate`} style={PHONE_TYPE.meta}>
            {d.agent_name ?? "agent"}
            {d.status !== "live" ? ` · ${d.status}` : ""}
          </div>
        </div>
      </div>
      <ul className={PHONE_LIST}>
        <SheetRow icon="chevron-right" label="Open chat" onClick={() => (onClose(), openChat(d))} />
        {onPin && <SheetRow icon="pin" label={d.pinned ? "Unpin" : "Pin to the top"} onClick={() => (onPin(!d.pinned), onClose())} />}
        {canRename(d) && (
          <SheetRow icon="pencil" label="Rename" aside={onRename ? null : "Not connected"} disabled={!onRename} onClick={() => setRenaming(true)} />
        )}
        {canArchive(d) && (
          <SheetRow
            icon="archive"
            label={busy ? (archived ? "Restoring…" : "Archiving…") : archived ? "Restore to Chats" : "Archive"}
            aside={onArchive ? null : "Not connected"}
            disabled={!onArchive || busy}
            onClick={() => void archive()}
          />
        )}
      </ul>
      {error && (
        <p role="alert" className={PHONE_ERROR} style={PHONE_TYPE.meta}>
          {error}
        </p>
      )}
      <Button size="touch" tone="paper" block className="justify-center" onClick={onClose}>
        Cancel
      </Button>
    </Sheet>
  );
}

export function SheetRow({
  icon,
  label,
  aside = null,
  disabled = false,
  onClick,
}: {
  icon: IconName;
  label: string;
  aside?: string | null;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        className="flex items-center gap-3 w-full min-h-13 px-1 border-0 border-b border-loki-border bg-transparent text-loki-fg text-left cursor-pointer active:bg-loki-hover disabled:text-loki-muted disabled:cursor-default"
        style={PHONE_TYPE.emph}
        disabled={disabled}
        onClick={onClick}
      >
        <Icon name={icon} size={22} />
        <span className="flex-1 min-w-0 truncate">{label}</span>
        {aside && (
          <span className="text-loki-muted" style={PHONE_TYPE.body}>
            {aside}
          </span>
        )}
      </button>
    </li>
  );
}

function HomeMenu({
  query,
  labelList,
  onQuery,
  onRefresh,
  onClose,
}: {
  query: string;
  labelList: LabelView[] | null;
  onQuery: (q: string) => void;
  onRefresh: () => void;
  onClose: () => void;
}) {
  const on = labelQuery(query).labels;
  return (
    <Sheet label="Home menu" onClose={onClose} placement="bottom" className={PHONE_SHEET} style={PHONE_SHEET_STYLE}>
      <Field
        type="search"
        size="touch"
        className="w-full box-border"
        name="desk-filter"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        placeholder="Filter chats"
        aria-label="Filter chats"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint="done"
        onKeyDown={(e) => e.key === "Enter" && onClose()}
        data-1p-ignore
        data-form-type="other"
      />
      {!!labelList?.length && (
        <div className="flex flex-wrap gap-x-2 gap-y-0 p-0" role="group" aria-label="Labels">
          {labelList.map((l) => (
            <button
              key={l.name}
              type="button"
              className="group/pill flex items-center min-h-11 max-w-full p-0 border-0 bg-transparent text-loki-fg cursor-pointer"
              aria-pressed={on.includes(l.name)}
              onClick={() => onQuery(toggleLabelTerm(query, l.name))}
            >
              <span
                className="inline-flex items-center gap-1 min-w-0 h-8 px-3 box-border rounded-full bg-loki-accent-soft font-bold group-aria-[pressed=false]/pill:bg-transparent group-aria-[pressed=false]/pill:ring-1 group-aria-[pressed=false]/pill:ring-inset group-aria-[pressed=false]/pill:ring-loki-border group-aria-[pressed=false]/pill:font-normal"
                style={PHONE_TYPE.meta}
              >
                <span aria-hidden className="size-2 flex-none rounded-full" style={{ background: labelColor(l.name, labelList) }} />
                <span className="min-w-0 truncate">{l.name}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      <ul className={PHONE_LIST}>
        <SheetRow icon="refresh" label="Refresh chats" onClick={onRefresh} />
        <SheetRow icon="archive" label="Archived chats" onClick={() => (onClose(), navigate({ kind: "archive" }))} />
      </ul>
      <Button size="touch" tone="paper" block onClick={onClose}>
        Done
      </Button>
    </Sheet>
  );
}

function useRecentFolders(recentFolders: () => Promise<Partial<Record<string, string[]>>>) {
  const [recent, setRecent] = useState<Partial<Record<string, string[]>> | null>(null);
  useEffect(() => {
    let live = true;
    void recentFolders().then((r) => live && setRecent(r));
    return () => {
      live = false;
    };
  }, [recentFolders]);
  return recent;
}

function useNewDesk(
  agents: Array<{ id: string; name: string | null }>,
  defaultAgentId: string | null,
  recentFolders: () => Promise<Partial<Record<string, string[]>>>,
  onCreate: (agentId: string, folder: string, name: string) => Promise<Runtime>,
  onClose: () => void,
) {
  const [agentId, setAgentId] = useState<string | null>(defaultAgentId ?? agents.at(0)?.id ?? null);
  const [name, setName] = useState("");
  const recent = useRecentFolders(recentFolders);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agentName = agents.find((a) => a.id === agentId)?.name ?? null;
  const [picked, setPicked] = useState<string | null>(null);
  const folders = foldersOf(recent, agentId);
  const folder = chosenFolder(folders, picked);
  const canStart = !!agentId && !!folder && !busy;
  const start = async () => {
    if (!canStart || !agentId || !folder) return;
    setBusy(true);
    setError(null);
    try {
      const rt = await onCreate(agentId, folder, name.trim());
      onClose();
      openConversation(rt.agent_id, rt.conversation_id);
    } catch (err) {
      setError(messageOf(err));
    }
    setBusy(false);
  };
  return { agentId, setAgentId, name, setName, recent, agentName, folders, folder, setFolder: setPicked, busy, error, canStart, start };
}

function NewSheet({
  agents,
  defaultAgentId,
  recentFolders,
  onCreate,
  onClose,
}: {
  agents: Array<{ id: string; name: string | null }>;
  defaultAgentId: string | null;
  recentFolders: () => Promise<Partial<Record<string, string[]>>>;
  onCreate: (agentId: string, folder: string, name: string) => Promise<Runtime>;
  onClose: () => void;
}) {
  const { agentId, setAgentId, name, setName, recent, agentName, folders, folder, setFolder, busy, error, canStart, start } = useNewDesk(
    agents,
    defaultAgentId,
    recentFolders,
    onCreate,
    onClose,
  );
  return (
    <Sheet label="New chat" onClose={onClose} placement="bottom" className={PHONE_SHEET} style={PHONE_SHEET_STYLE}>
      <div className="flex-1 min-w-0 grid gap-0.5">
        <div className={PHONE_META} style={PHONE_TYPE.meta}>
          New chat
        </div>
        <div className={PHONE_TITLE} style={PHONE_TYPE.emph}>
          {agentName ? `With ${agentName}` : "With an agent"}
        </div>
      </div>
      <AgentPicker agents={agents} agentId={agentId} onPick={setAgentId} />
      <Field
        size="touch"
        className="w-full box-border"
        name="conversation-name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Name (optional)"
        aria-label="Chat name"
        autoComplete="off"
        data-1p-ignore
        data-form-type="other"
        enterKeyHint="go"
        onKeyDown={(e) => e.key === "Enter" && void start()}
      />
      <FolderPicker folders={folders} folder={folder} onPick={setFolder} />
      <FolderLine recent={recent} folder={folder} agentName={agentName} />
      {error && (
        <p role="alert" className={PHONE_ERROR} style={PHONE_TYPE.meta}>
          {error}
        </p>
      )}
      <div className="grid grid-cols-[1fr_2fr] gap-2">
        <Button size="touch" tone="paper" className="justify-center" onClick={onClose}>
          Cancel
        </Button>
        <Button size="touch" tone="brass" className="justify-center" onClick={() => void start()} disabled={!canStart}>
          {busy ? "Starting…" : "Start"}
        </Button>
      </div>
    </Sheet>
  );
}

function AgentPicker({
  agents,
  agentId,
  onPick,
}: {
  agents: Array<{ id: string; name: string | null }>;
  agentId: string | null;
  onPick: (id: string) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Agent" className="loki-phone-chips flex flex-wrap gap-2">
      {agents.map((a) => (
        <Chip key={a.id} touch role="radio" active={a.id === agentId} aria-checked={a.id === agentId} onClick={() => onPick(a.id)}>
          <AgentFace name={a.name} src={avatarUrl(a.id)} size={18} />
          {a.name ?? "agent"}
        </Chip>
      ))}
      {agents.length === 0 && (
        <span className={PHONE_META} style={PHONE_TYPE.meta}>
          No agents yet. Is loki running on the Mac?
        </span>
      )}
    </div>
  );
}

function FolderPicker({ folders, folder, onPick }: { folders: string[]; folder: string | null; onPick: (folder: string) => void }) {
  const [all, setAll] = useState(false);
  if (folders.length < 2) return null;
  const shown = shownFolders(folders, folder, all);
  const home = /^\/Users\/[^/]+/;
  return (
    <div role="radiogroup" aria-label="Folder" className="loki-phone-chips flex flex-wrap gap-2">
      {shown.map((f) => (
        <Chip key={f} touch role="radio" active={f === folder} aria-checked={f === folder} aria-label={f.replace(home, "~")} onClick={() => onPick(f)}>
          {folderName(f)}
        </Chip>
      ))}
      {!all && folders.length > shown.length && (
        <Chip touch onClick={() => setAll(true)}>
          {`More (${folders.length - shown.length})`}
        </Chip>
      )}
    </div>
  );
}

function FolderLine({ recent, folder, agentName }: { recent: Partial<Record<string, string[]>> | null; folder: string | null; agentName: string | null }) {
  const short = folder ? folder.replace(/^\/Users\/[^/]+/, "~") : null;
  return (
    <p className={folder || recent === null ? `${PHONE_META} m-0` : PHONE_ERROR} style={PHONE_TYPE.meta}>
      {recent === null
        ? "Asking the Mac for folders…"
        : folder
          ? `In ${short}`
          : `${agentName ?? "This agent"} has no recent folder on the Mac; start its first chat there.`}
    </p>
  );
}
