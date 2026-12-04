import { LinkHeader } from "../chat/link-header";
import { workersTabStatus } from "../chat/workers-header";
import { WorkersPanel } from "./workers-pane";
import type { SubagentView } from "../../../core/subagents.ts";
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type FocusEvent,
  type RefObject,
} from "react";
import { lastInput, prefersReducedMotion } from "../kit/motion";
import { PaneHeader, type Tab } from "../components";
import { Icon } from "../shared/icons";
import { draftKey, useDraft } from "../shared/drafts";
import { dayLabel, unreadBoundary } from "../shared/thread";
import { Conversation } from "../chat/conversation";
import { OpenDocument, OpenChatDocument, type DocumentTarget } from "../chat/document-context";
import { OpenWorker, OpenChat, type MessageLayout, type TranscriptRow } from "../chat/transcript";
import type { ModelEntry } from "../chat/model-picker";
import { keyFor, registerActions } from "../shell/keymap";
import { useThreadRows, type useAttention } from "../../../core/attention/use-attention.ts";
import { AgentFace } from "./agent-chip";
import { avatarUrl } from "./env";
import type { useWorkspace } from "./use-workspace";
import { useWorkspaceChat } from "./use-workspace-chat";
import { readCachedThread, writeCachedThread } from "./boot-cache";
import { deskConversation, saveLabels, type DeskConversationHandlers } from "./workspace-conversation";
import { LabelChips, LabelsDialog } from "../chat/labels";
import { doneAction } from "../shell/sidebar-model";
import { useViewed } from "../shared/use-viewed";
import { keyOf, type AttentionItem } from "../../../core/attention/model.ts";
import { ToolbarGroup, ToolbarTitle } from "../item/toolbar";
import { ArchiveIcon, BotIcon, FileTextIcon, LinkIcon, MailOpenIcon, TagIcon } from "lucide-react";
import { chatItem } from "../item/item-view";
import { EMPTY_ROUTE, agentState, paneView, routeTick, tickFor, type CanvasTab, type PaneView, type TickRoute } from "./pane";
import { isMainChat } from "../../../core/chat-scope.ts";

export const paneTabs = (subagents: readonly SubagentView[] | null | undefined): ReadonlyArray<Tab<CanvasTab>> =>
  subagents && subagents.length > 0
    ? [
        { id: "messages", label: "Messages" },
        { id: "workers", label: "Workers", count: subagents.length, status: workersTabStatus(subagents) },
      ]
    : [];
const panelId = (t: CanvasTab) => `loki-desk-panel-${t}`;
const NO_ROWS: TranscriptRow[] = [];
const NO_SUBAGENTS: SubagentView[] = [];

export interface DeskPaneProps extends DeskConversationHandlers {
  desk: ReturnType<typeof useWorkspace>;
  catchUp: ReturnType<typeof useAttention>;
  active: boolean;
  tab: CanvasTab;
  onTab: (t: CanvasTab) => void;
  selectedWorker?: string | null;
  onSelectWorker?: (chatId: string) => void;
  focusChat: number;
  findChat: number;
  decideChat: { n: number; behavior: "allow" | "deny" };
  modelPickerTick: number;
  modeMenuTick: number;
  suggestionsTick: number;
  chatPrefill: { text: string; tick: number } | null;
  models: ModelEntry[] | null;
  onShowLabel?: (name: string) => void;
  onOpenChat: (agentId: string, conversationId: string) => void;
}

function useRouted(value: number, visible: PaneView | null, chat: string): TickRoute {
  const [route, setRoute] = useState<TickRoute>(() => ({ ...EMPTY_ROUTE, value, chat }));
  const next = routeTick(route, value, visible, chat);
  if (next !== route) setRoute(next);
  return next;
}

export function CanvasPane(props: DeskPaneProps) {
  const { desk, catchUp, active, tab, onTab, models, onSelectWorker } = props;
  const { scope, title, agentName, agentId, conversationId, attention } = desk;
  const visible = paneView(active, tab);
  const onMessages = visible === "messages";
  const onWorkers = visible === "workers";

  const chat = useWorkspaceChat({ agentId, conversationId, showing: active, catchUp });
  const key = agentId && conversationId ? draftKey(agentId, conversationId) : null;
  const [draftValue, setDraft] = useDraft(key);
  const draft = useMemo(() => (key ? { value: draftValue, onChange: setDraft } : undefined), [key, draftValue, setDraft]);

  const focus = useRouted(props.focusChat, visible, scope);
  const find = useRouted(props.findChat, visible, scope);
  const model = useRouted(props.modelPickerTick, visible, scope);
  const mode = useRouted(props.modeMenuTick, visible, scope);
  const suggest = useRouted(props.suggestionsTick, visible, scope);
  const prefill = useRouted(props.chatPrefill?.tick ?? 0, visible, scope);
  const prefillFor = (v: PaneView) => (props.chatPrefill && tickFor(prefill, v) ? props.chatPrefill : null);

  const [labeling, setLabeling] = useState(false);
  const openWorker = useCallback(
    (workerChat?: string) => {
      if (workerChat) onSelectWorker?.(workerChat);
      onTab("workers");
    },
    [onSelectWorker, onTab],
  );
  const row = desk.desks.list.find((d) => d.scope === scope);
  const chatLabels = row?.labels ?? [];
  const purpose = row?.purpose ?? null;
  const runtime = agentId && conversationId ? { agent_id: agentId, conversation_id: conversationId } : null;
  const { view, actions } = deskConversation(desk, catchUp, chat, { ...props, onOpenLabels: runtime ? () => setLabeling(true) : undefined }, undefined);
  const decided = useRef(props.decideChat.n);
  const approve = useEffectEvent((behavior: "allow" | "deny") => {
    if (view.approval) actions.onApprove?.(behavior);
  });
  useEffect(() => {
    if (props.decideChat.n === decided.current) return;
    decided.current = props.decideChat.n;
    if (visible === "messages") approve(props.decideChat.behavior);
  }, [props.decideChat, visible]);
  const item = catchUp.items.find((i) => i.runtime.agent_id === agentId && i.runtime.conversation_id === conversationId) ?? null;
  const people = useMemo(
    () => ({ assistant: { name: agentName ?? "agent", avatar: agentId ? avatarUrl(agentId) : null }, user: { name: "You" } }),
    [agentName, agentId],
  );
  const looking = visible === "messages";
  const heldLook = useViewed(agentId && conversationId ? keyOf(agentId, conversationId) : null, item, looking, attention.markViewed);
  useDoneKey(active, item, catchUp);

  const paneRef = useRef<HTMLDivElement>(null);
  const threadFocus = useRef<HTMLElement | null>(null);
  useTabFocus(visible, paneRef, threadFocus);
  useSwitchFade(paneRef, scope);
  const live = agentState({ status: view.status, approval: view.approval, question: view.question });
  const name = title ?? agentName ?? "Chat";
  const links = view.links?.length ? (
    <span className="loki-chat-strips flex min-w-0 flex-wrap items-center gap-2">
      <LinkHeader links={view.links} onClose={actions.onCloseLink ? (id) => void actions.onCloseLink?.(id) : undefined} />
    </span>
  ) : null;
  const itemView = item ? chatItem({ item, live: null, turns: [] }) : null;
  const toolbar = itemView && item;
  const pageTitle = itemView?.header.title ?? name;
  const breadcrumb = (
    <>
      <span>Chats</span>
      <span>/</span>
      <span>{agentName ?? "Agent"}</span>
      <span>/</span>
    </>
  );
  const itemLine = <ToolbarTitle title={pageTitle} breadcrumb={breadcrumb} facts={[]} titleAs="h1" />;
  const pageHeader = (
    <header className="mb-2 border-b border-loki-border pt-4 pb-5">
      <div className="flex items-center gap-3">
        <AgentFace name={agentName} src={agentId ? avatarUrl(agentId) : null} size={32} />
        <h2 className="m-0 min-w-0 truncate text-2xl font-bold text-loki-fg">{pageTitle}</h2>
      </div>
      <div className="mt-4 grid grid-cols-[112px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 text-xs">
        <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
          <BotIcon className="size-3.5" aria-hidden />
          <span>Agent</span>
        </span>
        <span className="inline-flex min-w-0 items-center gap-2 rounded-sm px-1 py-0.5 text-loki-fg hover:bg-loki-hover">
          <AgentFace name={agentName} src={agentId ? avatarUrl(agentId) : null} size={16} />
          <span className="truncate font-semibold">{agentName ?? "No agent"}</span>
          {live && (
            <span className="inline-flex items-center gap-1 rounded-sm bg-loki-hover px-1 py-0.5 text-xs text-loki-positive">
              <span className="size-1.5 flex-none rounded-full bg-loki-positive" aria-hidden />
              <span>{live}</span>
            </span>
          )}
        </span>
        {runtime && (
          <>
            <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
              <TagIcon className="size-3.5" aria-hidden />
              <span>Labels</span>
            </span>
            <span className="inline-flex min-w-0 flex-wrap items-center gap-2 rounded-sm px-1 py-0.5 hover:bg-loki-hover">
              <LabelChips labels={chatLabels} list={catchUp.labels.list} onPick={props.onShowLabel} />
              <button
                type="button"
                className="cursor-pointer rounded-sm border-0 bg-transparent px-1 py-0.5 text-xs text-loki-muted hover:bg-loki-hover hover:text-loki-fg"
                onClick={() => setLabeling(true)}
                title="Label this chat (/label)"
              >
                {chatLabels.length ? "Edit Labels" : "+ Add label"}
              </button>
            </span>
          </>
        )}
        {purpose && (
          <>
            <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
              <FileTextIcon className="size-3.5" aria-hidden />
              <span>About</span>
            </span>
            <span className="min-w-0 truncate rounded-sm px-1 py-0.5 text-loki-fg hover:bg-loki-hover" title={purpose}>
              {purpose}
            </span>
          </>
        )}
        {links && (
          <>
            <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
              <LinkIcon className="size-3.5" aria-hidden />
              <span>Linked</span>
            </span>
            <span className="min-w-0 rounded-sm px-1 py-0.5">{links}</span>
          </>
        )}
      </div>
    </header>
  );
  const toolbarItems = toolbar ? (
    <ToolbarGroup
      label="Chat actions"
      moves={[
        ...(runtime ? [{ label: "Label", icon: <TagIcon aria-hidden />, title: "Label (/label)", run: () => setLabeling(true) }] : []),
        ...(item.unread
          ? [{ label: "Mark as Read", icon: <MailOpenIcon aria-hidden />, title: `Mark as Read (${keyFor(DONE)})`, run: () => markDone(catchUp, item) }]
          : []),
        {
          label: "Archive",
          icon: <ArchiveIcon aria-hidden />,
          title: isMainChat(item.id) ? "A main chat cannot be archived" : "Archive",
          disabled: isMainChat(item.id),
          run: () => void catchUp.archive(item, "click"),
        },
      ]}
    />
  ) : undefined;

  const subagents = view.subagents ?? NO_SUBAGENTS;
  const openChatDocument = useContext(OpenChatDocument);
  const openDocument = useMemo(
    () => (openChatDocument && agentId && conversationId ? (target: DocumentTarget) => openChatDocument(agentId, conversationId, target) : null),
    [openChatDocument, agentId, conversationId],
  );
  return (
    <OpenWorker.Provider value={openWorker}>
      <div className="absolute inset-0 flex flex-col bg-loki-bg" ref={paneRef}>
        <PaneHeader
          title={name}
          subtitle={purpose}
          lead={<Icon name="desk" size={18} />}
          aside={
            <span className="inline-flex min-w-0 items-center gap-2 whitespace-nowrap">
              <AgentFace name={agentName} src={agentId ? avatarUrl(agentId) : null} size={18} />
              <span>{agentName ?? "no agent"}</span>
              {live && (
                <>
                  <span className="size-2 flex-none rounded-full bg-loki-positive" aria-hidden />
                  <span>{live}</span>
                </>
              )}
              {runtime && (
                <span className="inline-flex min-w-0 items-center gap-2">
                  <LabelChips labels={chatLabels} list={catchUp.labels.list} onPick={props.onShowLabel} />
                  <button
                    type="button"
                    className="cursor-pointer whitespace-nowrap rounded-md border-0 bg-transparent p-0 text-xs text-loki-muted hover:text-loki-fg focus-visible:outline-2 focus-visible:outline-offset-2"
                    onClick={() => setLabeling(true)}
                    title="Label this chat (/label)"
                  >
                    {chatLabels.length ? "Edit Labels" : "Add Label"}
                  </button>
                </span>
              )}
              {links}
            </span>
          }
          line={itemLine}
          trailing={toolbarItems}
          tabs={paneTabs(subagents)}
          tab={tab}
          onTab={onTab}
          tabsLabel={`${name} views`}
          panelId={panelId}
        />
        <OpenChat.Provider value={props.onOpenChat}>
          <div className="relative min-h-0 flex-1">
            <div
              id={panelId("messages")}
              role="tabpanel"
              aria-label="Messages"
              className="loki-canvas-pane-messages absolute inset-0 flex flex-col"
              style={{ visibility: tab === "messages" ? "inherit" : "hidden" }}
              aria-hidden={tab !== "messages"}
              onFocus={(e: FocusEvent) => (threadFocus.current = e.target as HTMLElement)}
            >
              <OpenDocument.Provider value={openDocument}>
                <DeskMessages
                  key={scope}
                  desk={desk}
                  catchUp={catchUp}
                  item={item}
                  heldLook={heldLook}
                  people={people}
                  view={view}
                  actions={actions}
                  models={models}
                  composer={onMessages}
                  draft={draft}
                  dim={false}
                  pageHeader={pageHeader}
                  focusTick={tickFor(focus, "messages")}
                  findTick={tickFor(find, "messages")}
                  modelPickerTick={tickFor(model, "messages")}
                  modeMenuTick={tickFor(mode, "messages")}
                  suggestionsTick={tickFor(suggest, "messages")}
                  prefill={prefillFor("messages")}
                  suggestions={runtime ? { source: catchUp, rt: runtime } : null}
                />
              </OpenDocument.Provider>
            </div>
            {subagents.length > 0 && agentId && (
              <div
                id={panelId("workers")}
                role="tabpanel"
                aria-label="Workers"
                className="absolute inset-0 flex flex-col"
                style={{ visibility: tab === "workers" ? "inherit" : "hidden" }}
                aria-hidden={tab !== "workers"}
              >
                {tab === "workers" && (
                  <WorkersPanel
                    catchUp={catchUp}
                    agentId={agentId}
                    agentName={agentName}
                    subagents={subagents}
                    selectedChat={props.selectedWorker ?? null}
                    onSelectChat={(chatId) => props.onSelectWorker?.(chatId)}
                    desk={desk}
                    models={{
                      entries: models,
                      onLoad: props.onLoadModels,
                      onPick: props.onPickModel,
                    }}
                    focusTick={tickFor(focus, "workers")}
                    findTick={tickFor(find, "workers")}
                    modelPickerTick={tickFor(model, "workers")}
                    composer={onWorkers}
                  />
                )}
              </div>
            )}
          </div>
        </OpenChat.Provider>
        {labeling && runtime && (
          <LabelsDialog
            title={name}
            current={chatLabels}
            list={catchUp.labels.list}
            onChange={(next) => saveLabels(desk, catchUp, runtime, next)}
            onClose={() => setLabeling(false)}
          />
        )}
      </div>
    </OpenWorker.Provider>
  );
}

function DeskMessages({
  desk,
  catchUp,
  item,
  heldLook,
  people,
  view,
  ...conversation
}: Omit<ComponentProps<typeof Conversation>, "layout" | "agentName"> & {
  desk: ReturnType<typeof useWorkspace>;
  catchUp: ReturnType<typeof useAttention>;
  item: AttentionItem | null;
  heldLook: string | null;
  people: MessageLayout["people"];
}) {
  const { agentId, conversationId, agentName } = desk;
  const liveRows = useThreadRows(catchUp, agentId, conversationId);
  const cachedRows = useMemo(
    () => (liveRows === undefined && agentId && conversationId ? readCachedThread(agentId, conversationId) : null),
    [liveRows, agentId, conversationId],
  );
  const rows = liveRows ?? cachedRows ?? undefined;
  useEffect(() => {
    if (liveRows && liveRows.length > 0 && agentId && conversationId) writeCachedThread(agentId, conversationId, liveRows);
  }, [liveRows, agentId, conversationId]);
  const list = rows ?? NO_ROWS;
  const dividerAt = unreadBoundary(list, item?.unread ?? false, item?.seenAt, heldLook);
  const layout = { people, dividerAt, dividerDay: dayLabel(item?.last_message_at) };
  return (
    <Conversation
      {...conversation}
      view={{ ...view, rows }}
      agentName={agentName}
      layout={layout}
      usualModels={agentId ? desk.models.usual[agentId] : undefined}
    />
  );
}

const TAB_OF: Record<PaneView, CanvasTab> = { messages: "messages", workers: "workers" };

function useTabFocus(visible: PaneView | null, root: RefObject<HTMLDivElement | null>, last: RefObject<HTMLElement | null>) {
  const prev = useRef(visible);
  useEffect(() => {
    const was = prev.current;
    prev.current = visible;
    const el = root.current;
    if (!el || was === visible) return;
    const active = document.activeElement as HTMLElement | null;
    if (!was || !visible) return;
    const left = TAB_OF[was];
    const focusLeftWith =
      !active ||
      active === document.body ||
      !!document.getElementById(panelId(left))?.contains(active) ||
      active.getAttribute("aria-controls") === panelId(left);
    if (!focusLeftWith) return;
    if (visible !== "messages") el.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
    else if (last.current?.isConnected) last.current.focus({ preventScroll: true });
  }, [visible, root, last]);
}

const DONE = "chat.done";

function markDone(catchUp: ReturnType<typeof useAttention>, item: AttentionItem | null) {
  if (item && doneAction(item) === "done") catchUp.seen(item);
}

function useDoneKey(active: boolean, item: AttentionItem | null, catchUp: ReturnType<typeof useAttention>) {
  const ref = useRef({ item, catchUp });
  useEffect(() => {
    ref.current = { item, catchUp };
  });
  useEffect(() => {
    if (!active) return;
    return registerActions({ [DONE]: () => markDone(ref.current.catchUp, ref.current.item) });
  }, [active]);
}

function useSwitchFade(paneRef: RefObject<HTMLDivElement | null>, scope: string) {
  const shown = useRef(scope);
  useLayoutEffect(() => {
    if (shown.current === scope) return;
    shown.current = scope;
    const el = paneRef.current;
    if (!el || typeof el.animate !== "function" || lastInput() === "key" || prefersReducedMotion()) return;
    el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
  }, [paneRef, scope]);
}
