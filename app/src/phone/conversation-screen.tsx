import { linksSeenFrom, type ChatLink } from "../../../core/chat-links.ts";
import { LinkHeader } from "../chat/link-header";
import { WorkersHeader } from "../chat/workers-header";
import type { SubagentView } from "../../../core/subagents.ts";
import { useCallback, useContext, useEffect, useEffectEvent, useMemo, useState, type ComponentProps, type ReactNode } from "react";
import type { LabelView } from "../../../core/labels.ts";
import { LabelsSheet } from "./labels-sheet";
import type { Runtime } from "../../../core/attention/protocol.ts";
import { keyOf, type AttentionItem, type PendingApproval, type PendingQuestion } from "../../../core/attention/model.ts";
import type { Attachment } from "../../../core/attention/content.ts";
import type { ChatEngineView, ModelSelection, ReasoningEffort } from "../../../core/models.ts";
import type { ModelEntry } from "../chat/model-picker";
import { OpenWorker, OpenChat } from "../chat/transcript";
import type { WholeRow } from "../../../core/attention/transcript.ts";
import { Conversation, type ChatStatus, type ConversationView } from "../chat/conversation";
import { OpenDocument, OpenChatDocument, type DocumentTarget } from "../chat/document-context";
import type { SuggestionsProps } from "../chat/suggestion-card";
import { useThreadRows, type ChatViews } from "../../../core/attention/use-attention.ts";
import { avatarUrl } from "../workspace/env";
import { Button, Sheet } from "../components";
import { threadNotice } from "./deck";
import { ThreadNotice, replyPlaceholder, useThreadLayout } from "./thread-parts";
import { useMessageActions } from "./use-message-actions";
import { SheetRow } from "./home";
import { RenameSheet } from "./rename-sheet";
import { FolderSheet } from "./folder-sheet";
import { useViewed } from "../shared/use-viewed";
import { doneAction } from "../shell/sidebar-model";
import { Icon } from "./icons";
import { threadLine } from "./model";
import { navigate, openConversation, replace } from "./router";
import { Avatar } from "./rows";
import { draftKey, useDraft } from "../shared/drafts";
import { PHONE_CIRCLE, PHONE_ERROR, PHONE_LIST, PHONE_SHEET, PHONE_SHEET_STYLE, PHONE_TYPE, safeX, useTopClearance } from "./ui";
import { phoneCommand } from "../../../core/attention/commands.ts";

const noop = () => {};

export interface Thread {
  agentId: string;
  conversationId: string;
  title: string | null;
  agentName: string | null;
}

export interface ThreadView {
  status: ChatStatus;
  pending: PendingApproval | null;
  question: PendingQuestion | null;
  error: string | null;
  engine?: ChatEngineView | null;
  mode?: string | null;
  older?: (() => void) | null;
  loadFailed?: (() => void) | null;
  loadStep?: (row: number) => Promise<WholeRow | null>;
  links?: ChatLink[];
  subagents?: SubagentView[];
}

export function ConversationScreen({
  thread,
  view,
  chats,
  model = null,
  reasoningEffort = null,
  models = null,
  onLoadModels,
  onPickModel,
  item = null,
  waiting,
  banner,
  backLabel = "flow",
  prefill = null,
  pinned = null,
  onPin,
  rename = null,
  purpose = null,
  archive = null,
  labels = null,
  folder = null,
  onBack,
  onLoad,
  onDecide,
  onStop,
  onAnswer,
  onSend,
  onCommand,
  onSeen,
  onNotDone,
  onViewed,
  suggestions = null,
  onCloseLink,
  activeWorker = null,
}: {
  thread: Thread;
  view: ThreadView;
  chats: Pick<ChatViews, "watchThreads" | "threadRows" | "watchThread">;
  model?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  models?: ModelEntry[] | null;
  onLoadModels?: () => void;
  onPickModel?: (rt: Runtime, selection: ModelSelection) => Promise<void>;
  item?: AttentionItem | null;
  waiting: boolean;
  banner?: ReactNode;
  backLabel?: string;
  prefill?: { text: string; tick: number } | null;
  pinned?: boolean | null;
  onPin?: (pinned: boolean) => void;
  rename?: {
    name: string;
    onRename: ((name: string) => Promise<string | null>) | null;
    onPurpose?: ((purpose: string) => Promise<string | null>) | null;
  } | null;
  purpose?: string | null;
  archive?: { archived: boolean; onArchive: ((archived: boolean) => Promise<string | null>) | null } | null;
  labels?: { current: string[]; list: LabelView[] | null; onChange: ((labels: string[]) => Promise<string | null>) | null } | null;
  folder?: { load: () => Promise<{ current: string | null; choices: string[] }>; onMove: (folder: string) => Promise<string | null> } | null;
  onBack: () => void;
  onLoad: (rt: Runtime) => void;
  onDecide: (rt: Runtime, requestId: string, behavior: "allow" | "deny" | "always", optionId?: string) => void;
  onStop?: (rt: Runtime) => Promise<string | null>;
  onAnswer: (rt: Runtime, requestId: string, answers: Record<string, string | string[]>) => void;
  onSend: (rt: Runtime, text: string, images: Attachment[], desk: string | null) => void;
  onCommand?: (rt: Runtime, id: string, args: string) => void;
  onSeen: (rt: Runtime) => void;
  onNotDone?: (item: AttentionItem) => void;
  onViewed?: (agentId: string, conversationId: string) => void;
  suggestions?: Omit<SuggestionsProps, "rt"> | null;
  onCloseLink?: (rt: Runtime, linkId: string) => void;
  activeWorker?: string | null;
}) {
  const rt: Runtime = { agent_id: thread.agentId, conversation_id: thread.conversationId };
  const [draft, setDraft] = useDraft(draftKey(thread.agentId, thread.conversationId));
  const [actionsOpen, setActionsOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [labeling, setLabeling] = useState(false);
  const [archiving, setArchiving] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const toggleArchive = async () => {
    if (!archive?.onArchive) return;
    setArchiving({ busy: true, error: null });
    const err = await archive.onArchive(!archive.archived);
    setArchiving({ busy: false, error: err });
    if (err) return;
    setActionsOpen(false);
    if (!archive.archived) onBack();
  };

  const load = useEffectEvent(() => onLoad(rt));
  useEffect(() => load(), [thread.agentId, thread.conversationId]);

  const agentName = thread.agentName ?? "the agent";
  const heldLook = useViewed(keyOf(thread.agentId, thread.conversationId), item, !!onViewed, onViewed ?? noop);
  const message = useMessageActions({ user: "You", assistant: thread.agentName ?? "Agent" });
  const said = threadNotice(item, waiting, view.status, thread.agentName);
  const notice = banner ?? (said && <ThreadNotice text={said} status />);
  const canSee = waiting && !view.pending;
  const asked = view.question;
  const approval = view.pending;
  const canUndo = !!onNotDone && !!item && doneAction(item) === "undone";
  const openWorker = useCallback(
    (workerChat: string) =>
      activeWorker
        ? replace({ kind: "conversation", agentId: thread.agentId, conversationId: workerChat, prefill: null })
        : openConversation(thread.agentId, workerChat),
    [activeWorker, thread.agentId],
  );

  return (
    <OpenWorker.Provider value={openWorker}>
      <ThreadHeader
        thread={thread}
        view={view}
        waiting={waiting}
        purpose={purpose}
        backLabel={backLabel}
        onBack={onBack}
        onActions={() => setActionsOpen(true)}
        links={
          view.links?.length || view.subagents?.length ? (
            <div className="pt-2 loki-chat-strips">
              <WorkersHeader subagents={view.subagents} activeChat={activeWorker} touch />
              {view.links?.length ? (
                <LinkHeader links={linksSeenFrom(view.links, rt)} onClose={onCloseLink ? (id) => onCloseLink(rt, id) : undefined} touch />
              ) : null}
            </div>
          ) : null
        }
      />
      <div className="loki-phone-convo-body relative flex-1 min-h-0 flex flex-col">
        {message.wrap(
          <ScreenThread
            chats={chats}
            thread={thread}
            item={item}
            heldLook={heldLook}
            view={{
              status: view.status,
              error: view.error,
              model,
              reasoningEffort,
              engine: view.engine ?? null,
              mode: view.mode ?? null,
              approval: view.pending,
              question: view.question,
              older: view.older ?? null,
              loadFailed: view.loadFailed ?? null,
              loadStep: view.loadStep,
            }}
            models={models}
            actions={{
              onLoadModels,
              onPickModel: onPickModel ? (selection) => onPickModel(rt, selection) : undefined,
              onSend: (text, images = []) => {
                const command = images.length ? null : phoneCommand(text);
                if (command && onCommand) onCommand(rt, command.id, command.args);
                else onSend(rt, text, images, thread.title);
              },
              onAnswer: asked ? (answers) => onAnswer(rt, asked.requestId, answers) : undefined,
              onApprove: approval ? (behavior, optionId) => onDecide(rt, approval.requestId, behavior, optionId) : undefined,
              onStop: onStop ? () => onStop(rt) : undefined,
            }}
            agentName={agentName}
            prefill={prefill}
            notice={notice || null}
            placeholder={replyPlaceholder(!!view.question, !!view.pending, agentName)}
            draft={{ value: draft, onChange: setDraft }}
            suggestions={suggestions ? { ...suggestions, rt } : null}
          />,
        )}
      </div>
      {message.sheet}
      {actionsOpen && (
        <Sheet
          label={`${thread.title ?? agentName} actions`}
          onClose={() => setActionsOpen(false)}
          placement="bottom"
          className={PHONE_SHEET}
          style={PHONE_SHEET_STYLE}
        >
          <ul className={PHONE_LIST}>
            {canSee && <SheetRow icon="check" label="Mark as read" onClick={() => (onSeen(rt), setActionsOpen(false))} />}
            {canUndo && <SheetRow icon="history" label="Mark as unread" onClick={() => (onNotDone(item), setActionsOpen(false))} />}
            {pinned !== null && onPin && (
              <SheetRow icon="pin" label={pinned ? "Unpin" : "Pin to the top"} onClick={() => (onPin(!pinned), setActionsOpen(false))} />
            )}
            {rename && (
              <SheetRow
                icon="pencil"
                label="Rename"
                aside={rename.onRename ? null : "Not connected"}
                disabled={!rename.onRename}
                onClick={() => (setActionsOpen(false), setRenaming(true))}
              />
            )}
            {labels && (
              <SheetRow
                icon="filter"
                label={labels.current.length ? `Labels · ${labels.current.join(", ")}` : "Labels"}
                aside={labels.onChange ? null : "Not connected"}
                disabled={!labels.onChange}
                onClick={() => (setActionsOpen(false), setLabeling(true))}
              />
            )}
            {folder && <SheetRow icon="folder" label="Change folder" onClick={() => (setActionsOpen(false), setMoving(true))} />}
            {archive && (
              <SheetRow
                icon="archive"
                label={archiving.busy ? (archive.archived ? "Restoring…" : "Archiving…") : archive.archived ? "Restore" : "Archive"}
                aside={archive.onArchive ? null : "Not connected"}
                disabled={!archive.onArchive || archiving.busy}
                onClick={() => void toggleArchive()}
              />
            )}
            <SheetRow
              icon="person"
              label={`${thread.agentName ?? "Agent"}'s profile`}
              onClick={() => (setActionsOpen(false), navigate({ kind: "agent", agentId: thread.agentId }))}
            />
          </ul>
          {archiving.error && (
            <p role="alert" className={PHONE_ERROR} style={PHONE_TYPE.meta}>
              {archiving.error}
            </p>
          )}
          <Button size="touch" tone="paper" block className="justify-center" onClick={() => setActionsOpen(false)}>
            Cancel
          </Button>
        </Sheet>
      )}
      {moving && folder && <FolderSheet load={folder.load} onMove={folder.onMove} onClose={() => setMoving(false)} />}
      {renaming && rename?.onRename && (
        <RenameSheet
          name={rename.name}
          onRename={rename.onRename}
          onClose={() => setRenaming(false)}
          purpose={purpose}
          onPurpose={rename.onPurpose ?? undefined}
        />
      )}
      {labeling && labels?.onChange && (
        <LabelsSheet current={labels.current} list={labels.list} onChange={labels.onChange} onClose={() => setLabeling(false)} />
      )}
    </OpenWorker.Provider>
  );
}

function ScreenThread({
  chats,
  thread,
  item,
  heldLook,
  view,
  ...conversation
}: Omit<ComponentProps<typeof Conversation>, "view" | "layout" | "touch" | "dim" | "gutter"> & {
  chats: Pick<ChatViews, "watchThreads" | "threadRows" | "watchThread">;
  thread: Thread;
  item: AttentionItem | null;
  heldLook: string | null;
  view: Omit<ConversationView, "rows">;
}) {
  const rows = useThreadRows(chats, thread.agentId, thread.conversationId);
  const layout = useThreadLayout(thread, rows, item, heldLook);
  const openChatDocument = useContext(OpenChatDocument);
  const openDocument = useMemo(
    () => (openChatDocument ? (target: DocumentTarget) => openChatDocument(thread.agentId, thread.conversationId, target) : null),
    [openChatDocument, thread.agentId, thread.conversationId],
  );
  return (
    <OpenChat.Provider value={openConversation}>
      <OpenDocument.Provider value={openDocument}>
        <Conversation
          {...conversation}
          touch
          dim={false}
          gutter={{ left: "var(--phone-safe-left)", right: "var(--phone-safe-right)", bottom: "var(--phone-safe-bottom)" }}
          view={{ ...view, rows }}
          layout={layout}
        />
      </OpenDocument.Provider>
    </OpenChat.Provider>
  );
}

function ThreadHeader({
  thread,
  view,
  waiting,
  purpose,
  backLabel,
  onBack,
  onActions,
  links,
}: {
  thread: Thread;
  view: ThreadView;
  waiting: boolean;
  purpose: string | null;
  backLabel: string;
  onBack: () => void;
  onActions: () => void;
  links?: ReactNode;
}) {
  const top = useTopClearance<HTMLElement>();
  const name = thread.agentName ?? "agent";
  const line = threadLine({ status: view.status, approval: view.pending, question: view.question, waiting, desk: thread.title });
  const working = view.status !== "idle";
  return (
    <header
      ref={top}
      className="absolute top-0 inset-x-0 pointer-events-none [&>*]:pointer-events-auto"
      style={{
        zIndex: "var(--phone-layer-bar)",
        ...safeX(),
        paddingTop: "calc(var(--phone-space-1) + var(--phone-safe-top))",
        paddingBottom: "var(--phone-space-1)",
        background: "linear-gradient(var(--loki-bg) 75%, transparent)",
      }}
    >
      <div className="flex items-center gap-2 min-h-13">
        <button type="button" className={PHONE_CIRCLE} onClick={onBack} aria-label={`Back to ${backLabel}`}>
          <Icon name="back" size={22} />
        </button>
        <h1 className="flex-1 min-w-0 m-0 grid justify-items-center" data-phone-heading tabIndex={-1}>
          <button
            type="button"
            className="flex items-center gap-2 max-w-full min-h-11 px-2 border-0 rounded-full bg-transparent text-loki-fg text-left cursor-pointer transition active:scale-95 active:bg-loki-hover"
            onClick={() => navigate({ kind: "agent", agentId: thread.agentId })}
            aria-label={`${name}${line ? `, ${line}` : ""}. Open profile`}
          >
            <Avatar name={thread.agentName} src={avatarUrl(thread.agentId)} size={32} presence={working} />
            <span className="min-w-0 grid">
              <span className="min-w-0 truncate font-bold leading-tight text-loki-fg" style={PHONE_TYPE.emph}>
                {name}
              </span>
              {line && (
                <span className="min-w-0 truncate leading-tight text-loki-muted" style={PHONE_TYPE.meta}>
                  {line}
                </span>
              )}
              {purpose && (
                <span className="min-w-0 truncate leading-tight text-loki-muted" style={PHONE_TYPE.meta}>
                  {purpose}
                </span>
              )}
            </span>
          </button>
        </h1>
        <button type="button" className={PHONE_CIRCLE} onClick={onActions} aria-label="Conversation actions" aria-haspopup="dialog">
          <Icon name="more" size={22} />
        </button>
      </div>
      {links}
    </header>
  );
}
