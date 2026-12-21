import { startTransition, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Button, EmptyPane, Notices, notify } from "../components";
import { ListToggleContext } from "../components/list-toggle";
import { RestartNotice } from "./restart-notice";
import { UpdateNotice, chatWorking, runUpdateItem } from "./update-notice";
import { conversationDirName, isMainChat, MAIN_CHAT_ID, scopeFor, SHARED_SCOPE } from "../../../core/chat-scope.ts";
import { landing, landingKey } from "./landing";
import { catchUpQueue } from "../../../core/attention/queue.ts";
import { CanvasPane } from "../workspace/canvas-pane";
import { NewChat } from "../workspace/new-chat";
import { useFirstMessage } from "../workspace/use-first-message";
import type { Attachment } from "../../../core/attention/content.ts";
import { useCanvasPane } from "../workspace/use-canvas-pane";
import { chatKeyTarget, stepWorkerChat } from "../workspace/pane";
import { useWorkspace } from "../workspace/use-workspace";
import { avatarUrl, inDesktop } from "../workspace/env";
import { agentSources } from "../agents/agents-column";
import { goalSources } from "../goals/goals-column";
import type { GoalsView } from "../goals/views";
import { learnSources } from "../learn/learn-column";
import { useLearnView } from "../learn/use-learn-view";
import { flowSources } from "../workspace/flow-column";
import { useDaemonStatus, welcomeFor } from "./bootstrap";
import { afterSegmentKey } from "../settings/preferences";
import {
  ColumnToggle,
  SIDEBAR_HEAD,
  SIDEBAR_INSET,
  Places,
  SidebarFooter,
  sidebarToggleLeft,
  sidebarToggleLeftShown,
  sidebarToggleTop,
  TitleStrip,
  paneTop,
  railLeadRoom,
  railTop,
  sidebarLeadRoom,
} from "./sidebar";
import { commandsFor, keyFor, runAction, type Segment } from "./keymap";
import { useModelList } from "./use-model-list";
import { useWindowTitle, useTray, hideCurrentWindow } from "./use-window-chrome";
import { useGoals } from "./use-goals";
import { useLearn } from "./use-learn";
import { TitleMenu } from "./title-menu";
import { updateItemLabel, useLokiUpdate } from "./use-loki-update";
import { useGlobalShortcut } from "./use-global-shortcut";
import { useShellKeys } from "./use-shell-keys";
import { KeysSheet } from "./keys-sheet";
import { useColumn } from "./use-column";
import { ColumnEdge, ListColumn } from "./list-column";
import { LIST_MAX, LIST_MIN, SIDEBAR_RAIL } from "./columns";
import { PlaceSlotsProvider } from "./place-columns";
import { ListSourcesProvider, type ListSources } from "./list-sources";
import { ChatListView } from "./chat-sidebar";
import { leaveList, listStop, type ContentListHandle } from "./content-list";
import {
  ALL_CHATS,
  ARCHIVED_CHATS,
  PINNED_CHATS,
  chatSourcesFrom,
  openIn,
  sidebarModel,
  sourceHolds,
  sourceRows,
  sourceRowsFrom,
  stateRows,
  type ChatState,
} from "./sidebar-model";
import { AgentFace } from "../workspace/agent-chip";
import type { FlowKind } from "../workspace/flow-kinds";
import { AgentsView, FlowView, GoalsPane, SettingsView, WelcomeView, LearnPane } from "./views";
import { SearchSheet } from "./search-sheet";
import { takeCommandCenter, useSharedModels, type CommandScope } from "./command-center";
import { chatPlace, recentPlaces, sectionPlace, type SearchHit } from "./search-model";
import { agentsHasList, agentsSelection, useAgentsSelection } from "../agents/selection";
import { SETTINGS_PAGE_KEY } from "../settings/pages";
import type { Runtime } from "./types";
import { effortLabel, modelName } from "../chat/model-picker";
import { harnessOf, type AppliedModel, type ModelSelection } from "../../../core/models.ts";
import { useShellAttention } from "./use-shell-attention";
import { useLaneFollower } from "../shared/lane-follower";
import { MODELS_CHANGED_KEY, openSettingsWindow, SETTINGS_WINDOW } from "./open-settings";
import { useStorageKey } from "../shared/use-storage-key";
import { OpenChatDocument } from "../chat/document-context";
import { DocumentViewerSheet } from "../chat/document-viewer";
import { useDocumentViewer } from "../chat/use-document-viewer";

const SEGMENT_KEY = "loki.segment";

function savedSegment(): Segment {
  const s = sessionStorage.getItem(SEGMENT_KEY);
  return s === "flow" || s === "goals" || s === "agents" || s === "learn" ? s : "chats";
}

export function Shell() {
  const desk = useWorkspace();
  const catchUp = useShellAttention(desk);
  const laneUntil = useLaneFollower("desktop", catchUp.flow);
  const notice = (m: string) => void notify(m);
  const archivedKey = desk.desks.list
    .filter((d) => d.status === "archived")
    .map((d) => d.scope)
    .sort()
    .join("\n");
  const reloadInbox = catchUp.reload;
  useEffect(() => {
    reloadInbox();
  }, [archivedKey, reloadInbox]);

  const [segment, setSegmentRaw] = useState<Segment>(savedSegment);
  const setSegment = useCallback((s: Segment) => {
    setSegmentRaw(s);
    sessionStorage.setItem(SEGMENT_KEY, s);
  }, []);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchScope, setSearchScope] = useState<CommandScope>("all");
  const sharedModels = useSharedModels();
  const [sidebarQuery, setSidebarQuery] = useState("");
  const [chatSource, setChatSource] = useState(ALL_CHATS);
  const [chatState, setChatState] = useState<ChatState>("all");
  const [flowKind, setFlowKind] = useState<FlowKind>("all");
  const [unselected, setUnselected] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [newChat, setNewChat] = useState<{ agentId: string | null; n: number } | null>(null);
  const chatSubagents = desk.agentId && desk.conversationId ? (catchUp.conversation(desk.agentId, desk.conversationId).subagents ?? []) : [];
  const hasWorkers = chatSubagents.length > 0;
  const pane = useCanvasPane(desk.scope, hasWorkers);
  const [focusChat, setFocusChat] = useState(0);
  const [findChat, setFindChat] = useState(0);
  const [decideChat, setDecideChat] = useState<{ n: number; behavior: "allow" | "deny" }>({ n: 0, behavior: "allow" });
  const {
    list: modelList,
    load: loadModels,
    forget: forgetModels,
  } = useModelList({
    open: catchUp.status === "open",
    version: `${catchUp.server?.version ?? ""}:${desk.models.version}`,
    listModels: catchUp.listModels,
    recent: desk.models.recent,
  });
  useStorageKey(MODELS_CHANGED_KEY, () => forgetModels());
  const daemon = useDaemonStatus();
  const welcome = welcomeFor(daemon.status, catchUp);
  const noProviders = catchUp.providers === null;
  const loadProviders = useEffectEvent(() => {
    if (catchUp.status === "open" && catchUp.agentsLoaded && catchUp.agents.length === 0 && catchUp.providers === null) void catchUp.loadProviders();
  });
  useEffect(() => loadProviders(), [catchUp.status, catchUp.agentsLoaded, catchUp.agents.length, noProviders]);
  useEffect(() => {
    if (welcome === "agent") loadModels();
  }, [welcome, loadModels]);
  const pickModel = async (scope: string, rt: Runtime, selection: ModelSelection) => {
    const { applied, error } = await catchUp.updateModel(rt, selection);
    if (error || !applied) return notice(`model: ${error ?? "the daemon did not return the applied model"}`);
    desk.setDeskModel(scope, applied.handle, applied.reasoning_effort);
    desk.models.used(applied.handle);
    const effort = applied.reasoning_effort ? ` · effort ${effortLabel(applied.reasoning_effort)}` : "";
    notice(
      `${isMainChat(rt.conversation_id) && harnessOf(applied.handle) === null ? "the agent now runs on" : "this conversation now runs on"} ${modelName(modelList ?? null, applied.handle)}${effort}`,
    );
  };
  const [modelPickerTick, setModelPickerTick] = useState(0);
  const [modeMenuTick, setModeMenuTick] = useState(0);
  const [suggestionsTick, setSuggestionsTick] = useState(0);
  const pickMode = async (scope: string, rt: Runtime, mode: string) => {
    const err = await catchUp.setMode(rt, mode);
    if (err) return notice(`permissions: ${err}`);
    desk.setDeskMode(scope, mode);
    const label =
      catchUp
        .conversation(rt.agent_id, rt.conversation_id)
        .engine?.modes.find((m) => m.id === mode)
        ?.name.toLowerCase() ?? (mode === "acceptEdits" ? "accept edits" : mode);
    notice(`permissions for this conversation: ${label}`);
  };
  const [chatPrefill, setChatPrefill] = useState<{ text: string; tick: number } | null>(null);

  const desksRef = useRef(desk.desks);
  useEffect(() => {
    desksRef.current = desk.desks;
  });
  const openSearch = useCallback((scope: CommandScope = "all") => {
    desksRef.current.request();
    setSearchScope(scope);
    setSearchOpen(true);
  }, []);
  useEffect(() => takeCommandCenter(openSearch), [openSearch]);
  const switchTo = desk.desks.switchTo;
  const paneOpen = pane.open;
  const deskList = desk.desks.list;
  const agentList = catchUp.agents;
  const openChat = useCallback(
    (agentId: string, conversationId: string, _opts: { chat?: boolean } = {}) => {
      const scope = scopeFor(conversationId, agentId);
      const to = openIn({ scope, agent_id: agentId }, { source: chatSource, query: sidebarQuery }, deskList, agentList);
      setChatSource(to.source);
      setSidebarQuery(to.query);
      const rows = sourceRows(deskList, catchUp.items, { source: to.source, query: to.query, agents: agentList });
      if (!stateRows(rows, chatState).some((r) => r.desk.scope === scope)) setChatState("all");
      setUnselected(false);
      switchTo(scope);
      paneOpen(scope);
      setSegment("chats");
      setNewChat(null);
      setFocusChat((n) => n + 1);
    },
    [setSegment, paneOpen, switchTo, chatSource, chatState, sidebarQuery, deskList, agentList, catchUp.items],
  );
  const openWorker = (agentId: string, conversationId: string, workerChat?: string) => {
    openChat(agentId, conversationId);
    pane.showWorkers(scopeFor(conversationId, agentId), workerChat);
  };
  const beginLesson = (agentId: string, conversationId: string, brief: string, title: string) => {
    openChat(agentId, conversationId, { chat: true });
    catchUp.send({ agent_id: agentId, conversation_id: conversationId }, brief, [], { desk: title, origin: "lesson" });
  };

  const recall = useLearn(desk, segment, notice);
  const goals = useGoals(desk, segment, notice);
  const [goalsView, setGoalsView] = useState<GoalsView>("active");
  const [selectedGoalId, setSelectedGoalId] = useState<string | null>(null);
  const [newGoalOpen, setNewGoalOpen] = useState(false);
  const update = useLokiUpdate();
  const shortcut = useGlobalShortcut();
  const [keysOpen, setKeysOpen] = useState(false);
  const docViewer = useDocumentViewer();
  const docState = docViewer.state;
  const openDocItem = docState
    ? (catchUp.items.find((i) => i.runtime.agent_id === docState.agentId && i.runtime.conversation_id === docState.conversationId) ?? null)
    : null;
  const docRefreshSignal = openDocItem ? `${openDocItem.status}:${openDocItem.last_message_at ?? ""}` : "";

  const startNewChat = (agentId: string | null) => {
    setNewChat((was) => ({ agentId, n: (was?.n ?? 0) + 1 }));
    setPrefsOpen(false);
    setSegment("chats");
  };
  const startNewAgent = () => {
    column.dismiss();
    setPrefsOpen(false);
    setSegment("agents");
    agentsSelection.setCreating(true);
  };
  const defaultModelFor = (agentId: string): AppliedModel | null => {
    const top = desk.models.usual[agentId]?.at(0);
    if (top) return { handle: top.handle, reasoning_effort: top.reasoning_effort };
    const mainScope = scopeFor(MAIN_CHAT_ID, agentId);
    const handle = desk.modelOf(mainScope);
    return handle ? { handle, reasoning_effort: desk.reasoningEffortOf(mainScope) } : null;
  };
  const queueFirst = useFirstMessage(desk.scope, desk.connection, (m) =>
    catchUp.send(m.runtime, m.text, m.images, { desk: null, labels: null, origin: "chats" }),
  );
  const startChat = async ({
    agentId,
    folder,
    home,
    text,
    images,
    model,
  }: {
    agentId: string;
    folder: string;
    home?: string;
    text: string;
    images: Attachment[];
    model?: ModelSelection | null;
  }) => {
    const rt = await catchUp.createDesk(agentId, folder, "", home);
    const scope = scopeFor(rt.conversation_id, rt.agent_id);
    if (model) {
      const { applied, error } = await catchUp.updateModel(rt, model);
      if (error || !applied) notice(`model: ${error ?? "the daemon did not return the applied model"}`);
      else {
        desk.setDeskModel(scope, applied.handle, applied.reasoning_effort);
        desk.models.used(applied.handle);
      }
    }
    queueFirst({ scope, runtime: rt, text, images });
    openChat(rt.agent_id, rt.conversation_id, { chat: true });
  };

  const waiting = catchUpQueue(catchUp.flow.laneItems).length;
  const toggleFlow = useCallback(() => setSegmentRaw((s) => (s === "flow" ? "chats" : "flow")), []);
  useTray(waiting, toggleFlow);
  useEffect(() => {
    sessionStorage.setItem(SEGMENT_KEY, segment);
  }, [segment]);
  useWindowTitle(desk, prefsOpen ? "settings" : segment, waiting, recall.due, catchUp.flow.lane?.name ?? null, laneUntil);

  const linkUp = useEffectEvent(() => {
    desk.desks.request();
    desk.phone.refresh();
  });
  useEffect(() => {
    if (desk.connection === "open") linkUp();
  }, [desk.connection]);
  const [landed, setLanded] = useState(false);
  const where = landed
    ? null
    : landing({
        scope: desk.scope,
        onChats: segment === "chats" && newChat === null,
        ready: desk.desks.loaded && catchUp.status === "open" && catchUp.agentsLoaded,
        desks: desk.desks.list,
        waiting,
      });
  const whereKey = where ? landingKey(where) : null;
  const land = useEffectEvent(() => {
    if (!where) return;
    setLanded(true);
    if (where.kind === "flow") setSegment("flow");
    else if (where.kind === "chat") {
      setChatSource(where.source);
      setUnselected(false);
      desk.desks.switchTo(where.scope);
      pane.open(where.scope);
    }
  });
  useEffect(() => {
    if (!whereKey) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) land();
    });
    return () => {
      cancelled = true;
    };
  }, [whereKey]);
  useEffect(() => {
    if (segment === "chats") {
      if (desk.scope !== "shared") recentPlaces.add(chatPlace(desk.scope));
    } else if (segment !== "settings") recentPlaces.add(sectionPlace(segment));
  }, [segment, desk.scope]);
  const settingsWindow = SETTINGS_WINDOW;
  const showPreferences = (page?: string | null) => {
    if (settingsWindow) return openSettingsWindow(page);
    if (page) sessionStorage.setItem(SETTINGS_PAGE_KEY, page);
    setPrefsOpen(true);
  };
  let placeOwner: ReactNode;
  switch (segment) {
    case "flow":
      placeOwner = (
        <FlowView
          desk={desk}
          catchUp={catchUp}
          notice={notice}
          models={modelList}
          onLoadModels={loadModels}
          onPickModel={pickModel}
          onPickMode={pickMode}
          onOpenChat={openChat}
          onOpenWorker={openWorker}
          onClose={() => setSegment("chats")}
          kind={flowKind}
          onKind={setFlowKind}
        />
      );
      break;
    case "agents":
      placeOwner = (
        <AgentsView
          desk={desk}
          catchUp={catchUp}
          models={modelList}
          onLoadModels={loadModels}
          onNewChat={startNewChat}
          onOpenChat={openChat}
          onAskToUpdate={(agentId, text) => {
            openChat(agentId, MAIN_CHAT_ID, { chat: true });
            setChatPrefill({ text, tick: Date.now() });
          }}
          onOpenPreferences={showPreferences}
          onNotice={notice}
        />
      );
      break;
    case "goals":
      placeOwner = (
        <GoalsPane
          goals={goals}
          view={goalsView}
          onView={setGoalsView}
          selectedId={selectedGoalId}
          onSelect={setSelectedGoalId}
          agents={agentList}
          editingNew={newGoalOpen}
          onCloseNew={() => setNewGoalOpen(false)}
          onOpenNew={() => setNewGoalOpen(true)}
          onOpenChat={(agentId, conversationId, brief) => {
            openChat(agentId, conversationId, { chat: true });
            if (brief) catchUp.send({ agent_id: agentId, conversation_id: conversationId }, brief, [], { origin: "goals" });
          }}
        />
      );
      break;
    case "learn":
      placeOwner = <LearnPane recall={recall} active={!searchOpen} onOpenChat={openChat} onBegin={beginLesson} />;
      break;
  }
  const agentsState = useAgentsSelection();
  const hasList = segment === "chats" || (segment === "agents" ? agentsHasList(agentsState, agentList.length) : placeOwner !== undefined);
  const [listSlot, setListSlot] = useState<HTMLElement | null>(null);
  const [detailSlot, setDetailSlot] = useState<HTMLElement | null>(null);
  const column = useColumn(segment, hasList);
  const { layout } = column;
  const baseModel = useMemo(() => sidebarModel(deskList, catchUp.items, { agents: agentList }), [deskList, catchUp.items, agentList]);
  const sources = useMemo(() => chatSourcesFrom(baseModel, agentList), [baseModel, agentList]);
  const allWaiting = sources.reduce((n, x) => (x.agentId ? n + x.waiting : n), 0);
  const source = useMemo(
    () =>
      chatSource === ALL_CHATS
        ? { id: ALL_CHATS, title: "All Chats", agentId: null, waiting: allWaiting }
        : (sources.find((x) => x.id === chatSource) ?? { id: ALL_CHATS, title: "All Chats", agentId: null, waiting: allWaiting }),
    [chatSource, sources, allWaiting],
  );
  const filtering = chatSource !== ARCHIVED_CHATS;
  const shownState: ChatState = filtering ? chatState : "all";
  const chatRows = useMemo(
    () =>
      stateRows(
        sidebarQuery
          ? sourceRows(deskList, catchUp.items, { source: source.id, query: sidebarQuery, agents: agentList })
          : sourceRowsFrom(baseModel, source.id),
        shownState,
      ),
    [baseModel, deskList, catchUp.items, source.id, sidebarQuery, agentList, shownState],
  );
  const chooseSource = (id: string) => {
    column.dismiss();
    setChatSource(id);
    setPrefsOpen(false);
    setSegment("chats");
    const open = deskList.find((d) => d.scope === desk.scope);
    setUnselected(!open || !sourceHolds(id, open));
  };
  const { items: catchUpItems, flow } = catchUp;
  const { lane, lanes: rawLanes, setLaneId } = flow;
  const lanes = useMemo(() => flowSources(catchUpItems, lane, rawLanes, (l) => setLaneId(l?.id ?? "")), [catchUpItems, lane, rawLanes, setLaneId]);
  const chooseLane = (id: string) => {
    column.dismiss();
    setPrefsOpen(false);
    setSegment("flow");
    lanes.onSelect(id);
  };
  const agentPlaces = agentSources({
    agents: agentList,
    desks: deskList,
    items: catchUp.items,
    initialAgentId: desk.agentId,
    state: agentsState,
    face: (agentId, name) => <AgentFace name={name} src={avatarUrl(agentId)} size={16} />,
    onNewAgent: startNewAgent,
  });
  const chooseAgent = (id: string) => {
    column.dismiss();
    setPrefsOpen(false);
    setSegment("agents");
    agentPlaces.onSelect(id);
  };
  const [learnView, setLearnView] = useLearnView();
  const learnPlaces = learnSources({ snap: recall.snap, due: recall.due, view: learnView, onView: setLearnView });
  const chooseView = (id: string) => {
    column.dismiss();
    setPrefsOpen(false);
    setSegment("learn");
    learnPlaces.onSelect(id);
  };
  const goalPlaces = goalSources({
    goals: goals.snap?.goals ?? [],
    view: goalsView,
    onView: setGoalsView,
    onNewGoal: () => {
      column.dismiss();
      setPrefsOpen(false);
      setSegment("goals");
      setNewGoalOpen(true);
    },
  });
  const chooseGoalView = (id: string) => {
    column.dismiss();
    setPrefsOpen(false);
    setSegment("goals");
    goalPlaces.onSelect(id);
  };
  const chooseChatState = (state: ChatState) => {
    setChatState(state);
    const rows = stateRows(sourceRows(deskList, catchUp.items, { source: source.id, query: sidebarQuery, agents: agentList }), state);
    setUnselected(!rows.some((r) => r.desk.scope === desk.scope));
  };
  const showLabel = (name: string) => {
    chooseSource(ALL_CHATS);
    setSidebarQuery(`label:${name}`);
  };
  const drafting = newChat !== null && segment === "chats";
  const onChat = segment === "chats" && !drafting;
  const noChat = desk.scope === SHARED_SCOPE || unselected;
  const listSelected = noChat ? null : desk.scope;
  const sidebarShown = layout.sidebarShown;
  const sidebarMode = layout.sidebarMode;
  const compactRail = sidebarMode === "rail";
  const leadRoom = !sidebarShown || layout.sidebarOver ? sidebarLeadRoom() : compactRail ? railLeadRoom(layout.listLeft) : 0;
  const lead = (on: boolean) => (on && leadRoom ? { "data-lead": "", style: { "--loki-lead": `${leadRoom}px` } as CSSProperties } : { style: {} });
  const listLead = lead(layout.listShown);
  const detailLead = lead(!layout.listShown);
  const sidebarLayer = layout.sidebarOver ? 1 : undefined;
  const placeSources = {
    chats: {
      items: [
        { id: ALL_CHATS, title: "All Chats", icon: "desk" as const, count: allWaiting },
        ...sources
          .filter((x) => x.id === PINNED_CHATS || x.id === ARCHIVED_CHATS)
          .map((x) => ({ id: x.id, title: x.title, icon: x.id === PINNED_CHATS ? ("pin" as const) : ("archive" as const), count: x.waiting })),
      ],
      selected: source.id,
      onSelect: chooseSource,
    },
    flow: { ...lanes, onSelect: chooseLane },
    goals: { ...goalPlaces, onSelect: chooseGoalView },
    agents: { ...agentPlaces, onSelect: chooseAgent },
    learn: { ...learnPlaces, onSelect: chooseView },
  };
  const chatListSources: ListSources = { label: "Chat views", ...placeSources.chats };
  const activeListSources: ListSources | null =
    segment === "flow"
      ? { label: "Flow lanes", ...placeSources.flow }
      : segment === "goals"
        ? { label: "Goal views", ...placeSources.goals }
        : segment === "agents"
          ? {
              label: "Agents",
              currentTitle: agentPlaces.items.find((a) => a.id === agentPlaces.selected)?.title,
              ...placeSources.agents,
            }
          : segment === "learn"
            ? { label: "Learn views", ...placeSources.learn }
            : null;
  const working = chatWorking(catchUp.items);
  const updateLabel = updateItemLabel(update.status);
  const chatKey = (id: string, run: () => void) => {
    if (chatKeyTarget(id, pane.tab)) run();
  };

  const selectChat = (scope: string) => {
    startTransition(() => {
      desk.desks.switchTo(scope);
      pane.open(scope);
      setSegment("chats");
      setNewChat(null);
      setUnselected(false);
    });
  };
  const prefetchScope = (scope: string) => {
    if (catchUp.status !== "open") return;
    const d = desk.desks.list.find((x) => x.scope === scope);
    if (d?.agent_id && d.conversation_id) void catchUp.prefetchThread({ agent_id: d.agent_id, conversation_id: d.conversation_id });
  };
  const topThreeKey = chatRows
    .slice(0, 3)
    .map((r) => `${r.desk.agent_id ?? ""}/${r.desk.conversation_id ?? ""}`)
    .join("\0");
  const prefetchTop = useEffectEvent(() => {
    if (catchUp.status !== "open") return;
    for (const r of chatRows.slice(0, 3)) {
      if (r.desk.agent_id && r.desk.conversation_id) {
        void catchUp.prefetchThread({ agent_id: r.desk.agent_id, conversation_id: r.desk.conversation_id });
      }
    }
  });
  useEffect(() => {
    if (catchUp.status === "open" && topThreeKey) prefetchTop();
  }, [catchUp.status, topThreeKey]);
  const enterChat = () => setFocusChat((n) => n + 1);
  const chatList = useRef<ContentListHandle>(null);
  const chatSlot = useRef<HTMLDivElement>(null);
  const listColumn = useRef<HTMLDivElement>(null);
  const toList = () => {
    if (!layout.listShown) return;
    listStop(segment === "chats" ? chatSlot.current : listSlot)?.focus();
  };
  const toggleListColumn = () => {
    if (layout.listShown)
      leaveList(listColumn.current, document.querySelector("main"), document.activeElement instanceof HTMLElement ? document.activeElement : null);
    column.toggleList();
  };
  const listToggle = hasList ? { shown: layout.listShown, toggle: toggleListColumn, shortcut: keyFor("list.toggle") } : null;

  const segmentKey = (id: string) => {
    if (settingsWindow && id === "segment.settings") return openSettingsWindow();
    const next = afterSegmentKey(id, { segment, preferences: prefsOpen });
    setPrefsOpen(next.preferences);
    setSegment(next.segment);
  };
  useShellKeys(
    { segment },
    {
      "segment.chats": () => segmentKey("segment.chats"),
      "segment.flow": () => segmentKey("segment.flow"),
      "segment.goals": () => segmentKey("segment.goals"),
      "segment.learn": () => segmentKey("segment.learn"),
      "segment.agents": () => segmentKey("segment.agents"),
      "segment.settings": () => segmentKey("segment.settings"),
      "search.open": () => (searchOpen ? setSearchOpen(false) : openSearch()),
      "chat.new": () => startNewChat(source.agentId),
      "keys.sheet": () => setKeysOpen((v) => !v),
      "chat.prev": () => chatList.current?.step(-1),
      "chat.next": () => chatList.current?.step(1),
      "column.toggle": () => {
        if (column.has) column.toggle();
      },
      "list.toggle": toggleListColumn,
      "window.hide": () => {
        if (inDesktop) hideCurrentWindow();
      },
      "chat.focus": () => chatKey("chat.focus", () => setFocusChat((n) => n + 1)),
      "chat.find": () => chatKey("chat.find", () => setFindChat((n) => n + 1)),
      "chat.allow": () => setDecideChat((d) => ({ n: d.n + 1, behavior: "allow" })),
      "chat.deny": () => setDecideChat((d) => ({ n: d.n + 1, behavior: "deny" })),
      "chat.model": () => {
        if (drafting) {
          if (catchUp.agents.length > 0) {
            loadModels();
            openSearch("models");
          }
          return;
        }
        chatKey("chat.model", () => setModelPickerTick((n) => n + 1));
      },
      "chat.mode": () => chatKey("chat.mode", () => setModeMenuTick((n) => n + 1)),
      "chat.suggestions": () => chatKey("chat.suggestions", () => setSuggestionsTick((n) => n + 1)),
      "worker.toggle": () => {
        if (onChat && !noChat && hasWorkers) pane.setTab(pane.tab === "workers" ? "messages" : "workers");
      },
      "worker.prev": () => {
        if (!onChat || noChat || !hasWorkers) return;
        if (pane.tab !== "workers") return pane.setTab("workers");
        const next = stepWorkerChat(chatSubagents, pane.selectedWorker, -1);
        if (next) pane.selectWorker(next);
      },
      "worker.next": () => {
        if (!onChat || noChat || !hasWorkers) return;
        if (pane.tab !== "workers") return pane.setTab("workers");
        const next = stepWorkerChat(chatSubagents, pane.selectedWorker, 1);
        if (next) pane.selectWorker(next);
      },
      "app.update": () => runUpdateItem(update, working, () => showPreferences("loki")),
    },
    { toList, toMessages: pane.escape, closePreferences: () => setPrefsOpen(false) },
    { "app.update": updateLabel },
  );

  const searchSources = useMemo(
    () => ({ desks: desk.desks.list, agents: catchUp.agents, items: catchUp.items, labels: catchUp.labels.list, goals: goals.snap?.goals ?? null }),
    [desk.desks.list, catchUp.agents, catchUp.items, catchUp.labels.list, goals.snap?.goals],
  );
  const openHit = ({ target: t }: SearchHit) => {
    setSearchOpen(false);
    if (t.kind === "preferences") return showPreferences(t.page);
    setPrefsOpen(false);
    if (t.kind === "label") return showLabel(t.name);
    if (t.kind === "desk") return openChat(t.agentId, t.conversationId);
    if (t.kind === "goal") {
      setGoalsView("active");
      setSelectedGoalId(t.goalId);
      return setSegment("goals");
    }
    if (t.kind === "agent") {
      agentsSelection.pickAgent(t.agentId);
      return setSegment("agents");
    }
    setSegment(t.segment);
  };
  const placeSlots = useMemo(() => ({ list: listSlot, detail: detailSlot }), [listSlot, detailSlot]);

  return (
    <OpenChatDocument.Provider value={docViewer.openDocument}>
      <div className="bg-loki-bg" style={{ position: "relative", height: "100%", overflow: "hidden" }}>
        <div style={{ position: "absolute", inset: 0 }}>
          <div
            aria-hidden
            className="loki-shell-sidebar border-r border-loki-border bg-loki-panel"
            data-empty={!sidebarShown ? "" : undefined}
            data-over={layout.sidebarOver ? "" : undefined}
            style={{
              position: "absolute",
              zIndex: sidebarLayer,
              left: SIDEBAR_INSET,
              top: compactRail ? railTop() : SIDEBAR_INSET,
              bottom: SIDEBAR_INSET,
              width: sidebarShown ? column.sidebar : 0,
              borderRadius: 0,
              borderTop: compactRail && railTop() > 0 ? "1px solid var(--loki-border)" : undefined,
            }}
          />
          <TitleStrip menuLabels={{ "app.update": updateLabel }} />
          {column.has && (sidebarMode !== "rail" || !inDesktop) && (
            <span
              style={{
                position: "absolute",
                top: sidebarToggleTop(),
                left:
                  sidebarMode === "rail"
                    ? SIDEBAR_INSET + Math.round((SIDEBAR_RAIL - 28) / 2)
                    : sidebarShown
                      ? sidebarToggleLeftShown(column.sidebar)
                      : sidebarToggleLeft(),
                zIndex: 2,
              }}
              className="flex gap-1"
            >
              {sidebarMode !== "rail" && <ColumnToggle open={column.expanded} onToggle={column.toggle} />}
              {!inDesktop && <TitleMenu className="loki-browser-menu" labels={{ "app.update": updateLabel }} />}
            </span>
          )}

          <ListColumn
            shown={sidebarShown}
            width={column.sidebar}
            onWidth={column.setSidebar}
            resizable={sidebarMode === "full"}
            layer={sidebarLayer}
            left={SIDEBAR_INSET}
            top={SIDEBAR_INSET + SIDEBAR_HEAD}
            head={
              <Places
                segment={segment}
                compact={compactRail}
                onSelect={(s) => {
                  column.dismiss();
                  setSegment(s);
                }}
                onSearch={() => (column.dismiss(), openSearch())}
                onNewChat={() => (column.dismiss(), startNewChat(source.agentId))}
                waiting={waiting}
                dueCards={recall.due}
                goalsAttention={goals.attentionCount}
                sources={placeSources}
              />
            }
            foot={
              <SidebarFooter
                compact={compactRail}
                onSettings={() => (column.dismiss(), segmentKey("segment.settings"))}
                columnToggle={compactRail && column.has ? <ColumnToggle open={false} onToggle={column.toggle} /> : undefined}
              />
            }
          />

          <ListToggleContext.Provider value={listToggle}>
            <div
              ref={listColumn}
              className="loki-list-column"
              aria-hidden={!layout.listShown}
              data-lead={listLead["data-lead"]}
              style={{
                ...listLead.style,
                position: "absolute",
                top: paneTop(),
                left: layout.listLeft,
                width: Math.max(layout.list, LIST_MIN),
                bottom: 0,
                visibility: layout.listShown ? "visible" : "hidden",
              }}
            >
              <div
                ref={chatSlot}
                className="flex min-h-0 flex-1 flex-col"
                style={{ position: "absolute", inset: 0, visibility: segment === "chats" ? undefined : "hidden" }}
              >
                <ListSourcesProvider sources={chatListSources}>
                  <ChatListView
                    ref={chatList}
                    desk={desk}
                    catchUp={catchUp}
                    notice={notice}
                    rows={chatRows}
                    stateFilter={filtering ? { state: chatState, onState: chooseChatState } : undefined}
                    source={source}
                    selected={listSelected}
                    shown={segment === "chats"}
                    onSelect={selectChat}
                    onPrefetch={prefetchScope}
                    onEnter={enterChat}
                    onNew={startNewChat}
                    query={sidebarQuery}
                    onQuery={setSidebarQuery}
                    drafting={drafting}
                  />
                </ListSourcesProvider>
              </div>
              <div
                ref={setListSlot}
                className="flex min-h-0 flex-1 flex-col"
                style={{ position: "absolute", inset: 0, pointerEvents: placeOwner ? undefined : "none" }}
              />
              {layout.listShown && <ColumnEdge label="Resize list" min={LIST_MIN} max={LIST_MAX} width={layout.list} onWidth={column.setList} />}
            </div>

            <main
              data-lead={detailLead["data-lead"]}
              style={{ ...detailLead.style, position: "absolute", top: paneTop(), left: layout.detailLeft, right: 0, bottom: 0 }}
            >
              {(hasList || placeOwner !== undefined) && <div ref={setDetailSlot} style={{ position: "absolute", inset: 0 }} />}
              <ListSourcesProvider sources={activeListSources}>
                <PlaceSlotsProvider slots={placeSlots}>{placeOwner}</PlaceSlotsProvider>
              </ListSourcesProvider>
              <div style={{ position: "absolute", inset: 0, visibility: onChat && !noChat ? "visible" : "hidden" }} aria-hidden={!onChat || noChat}>
                <CanvasPane
                  desk={desk}
                  onOpenChat={openChat}
                  catchUp={catchUp}
                  active={onChat && !noChat}
                  tab={pane.tab}
                  onTab={pane.setTab}
                  selectedWorker={pane.selectedWorker}
                  onSelectWorker={pane.selectWorker}
                  focusChat={focusChat}
                  findChat={findChat}
                  decideChat={decideChat}
                  chatPrefill={chatPrefill}
                  models={modelList}
                  onLoadModels={loadModels}
                  onPickModel={pickModel}
                  modelPickerTick={modelPickerTick}
                  onPickMode={pickMode}
                  modeMenuTick={modeMenuTick}
                  suggestionsTick={suggestionsTick}
                  onShowLabel={showLabel}
                />
              </div>

              {onChat && noChat && (
                <EmptyPane icon="desk" title="No Chat Selected" style={{ position: "absolute", inset: 0 }}>
                  <p className="loki-meta">Choose a chat in the list, or start one.</p>
                  <div>
                    <Button tone="positive" onClick={() => startNewChat(null)}>
                      New Chat
                    </Button>
                  </div>
                </EmptyPane>
              )}

              {drafting && (
                <div style={{ position: "absolute", inset: 0 }}>
                  <NewChat
                    key={newChat.n}
                    agents={catchUp.agents}
                    avatar={avatarUrl}
                    defaultAgentId={newChat.agentId ?? desk.agentId}
                    currentAgentId={desk.agentId}
                    currentConversationKey={desk.conversationId ? conversationDirName(desk.conversationId, desk.agentId) : null}
                    folders={desk.attention.folders}
                    macs={desk.macs.view}
                    requirements={desk.attention.requirements}
                    models={modelList}
                    onLoadModels={loadModels}
                    usualModels={desk.models.usual}
                    defaultModel={defaultModelFor}
                    onStart={startChat}
                    onClose={() => setNewChat(null)}
                    focusTick={newChat.n + focusChat}
                  />
                </div>
              )}

              {welcome && !prefsOpen && (
                <WelcomeView
                  step={welcome}
                  catchUp={catchUp}
                  daemon={daemon.status}
                  onRetryDaemon={daemon.retry}
                  onInstallTools={daemon.installTools}
                  onInstallNode={daemon.installNode}
                  models={modelList}
                  onLoadModels={loadModels}
                  onModelsChanged={forgetModels}
                  onDone={(agentId) => openChat(agentId, MAIN_CHAT_ID, { chat: true })}
                />
              )}
            </main>
          </ListToggleContext.Provider>
        </div>

        {searchOpen && (
          <SearchSheet
            sources={searchSources}
            here={segment === "chats" ? chatPlace(desk.scope) : segment === "settings" ? null : sectionPlace(segment)}
            avatar={avatarUrl}
            onOpen={openHit}
            onClose={() => setSearchOpen(false)}
            scope={searchScope}
            onScope={setSearchScope}
            models={sharedModels}
            commands={commandsFor(segment)}
            onCommand={(id) => void runAction(id)}
          />
        )}
        {keysOpen && <KeysSheet segment={segment} onClose={() => setKeysOpen(false)} onSettings={() => (setKeysOpen(false), showPreferences("keys"))} />}
        {prefsOpen && (
          <SettingsView
            onClose={() => setPrefsOpen(false)}
            update={update}
            shortcut={shortcut}
            goals={goals}
            recall={recall}
            desk={desk}
            catchUp={catchUp}
            daemon={daemon.status}
            onModelsChanged={forgetModels}
          />
        )}
        {docViewer.state && docViewer.current && (
          <DocumentViewerSheet
            agentId={docViewer.state.agentId}
            conversationId={docViewer.state.conversationId}
            target={docViewer.current}
            canBack={docViewer.canBack}
            canForward={docViewer.canForward}
            onBack={docViewer.back}
            onForward={docViewer.forward}
            onNavigate={docViewer.navigate}
            onClose={docViewer.close}
            readFile={desk.readChatFile}
            refreshSignal={docRefreshSignal}
          />
        )}
        <Notices />
        <RestartNotice due={desk.daemon.restartDue} restart={desk.daemon.restart} />
        <UpdateNotice update={update} working={working} />
      </div>
    </OpenChatDocument.Provider>
  );
}
