import {
  forwardRef,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useHeightVar } from "../shared/use-height-var";
import { useFold } from "../shared/use-fold";
import type { PendingApproval, PendingQuestion } from "../../../core/attention/model.ts";
import type { SlashCommand } from "../../../core/attention/commands.ts";
import type { Attachment } from "../../../core/attention/content.ts";
import type { ModelSelection, ReasoningEffort } from "../../../core/models.ts";
import { Title, sentence } from "../components";
import { AgentChip, AgentFace } from "../workspace/agent-chip";
import { avatarUrl } from "../workspace/env";
import { QuestionCard } from "./question-card";
import { LinkCard } from "./link-card";
import { linkAskOf, type LinkSeen } from "../../../core/chat-links.ts";
import type { SubagentView } from "../../../core/subagents.ts";
import { SuggestionChip, type SuggestionsProps } from "./suggestion-card";
import { FindBar } from "./find-bar";
import { SlashPalette } from "./slash-palette";
import type { MessageLayout, TranscriptRow } from "./transcript";
import { threadId } from "./transcript-window";
import { AnnotationOverlay, AnnotationTray, useInlineAnnotations } from "./inline-annotations-ui";
import type { WholeRow } from "../../../core/attention/transcript.ts";
import { ModelPicker, ModelPill, effortEntriesFor, modelName, type ModelEntry } from "./model-picker";
import type { UsualChoice } from "./model-switcher";
import { openCommandCenter, useShareModels, type CommandScope } from "../shell/command-center";
import { MODES, ModeSwitch, selectedMode, titleCase } from "./permission-mode";
import { engineControls } from "./engine-controls";
import type { ChatEngineView } from "../../../core/models.ts";
import { useChatTicks } from "./use-chat-ticks";
import { useDraft, type ControlledDraft } from "./use-draft";
import { useModelAndMode } from "./use-model-and-mode";
import { useSlashPalette } from "./use-slash-palette";
import { Composer } from "../item/composer";
import { ApprovalProposal, QuestionProposal, QuickReplyChips, ReplyProposals, lastReplies, type ReplySource } from "../item/proposal";
import { Timeline } from "../item/timeline";

export type ChatStatus = "idle" | "thinking" | "streaming";

export interface ConversationView {
  rows: TranscriptRow[] | undefined;
  status: ChatStatus;
  error?: string | null;
  model?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  mode?: string | null;
  engine?: ChatEngineView | null;
  approval?: PendingApproval | null;
  question?: PendingQuestion | null;
  older?: (() => void) | null;
  loadFailed?: (() => void) | null;
  loadStep?: (row: number) => Promise<WholeRow | null>;
  home?: string | null;
  links?: LinkSeen[];
  subagents?: SubagentView[];
  blank?: boolean;
}

export interface ConversationActions {
  onSend: (text: string, images?: Attachment[]) => void;
  onAnswer?: (answers: Record<string, string | string[]>) => void;
  onApprove?: (behavior: "allow" | "deny" | "always", optionId?: string) => void;
  commands?: SlashCommand[];
  onCommand?: (id: string, args: string) => void;
  onPickModel?: (selection: ModelSelection) => Promise<void>;
  onPickMode?: (mode: string) => Promise<void>;
  onLoadModels?: () => void;
  onCancelQueued?: (text: string) => void;
  onStop?: () => Promise<string | null>;
  onCloseLink?: (linkId: string) => Promise<string | null>;
  onKeepHere?: () => Promise<string | null>;
}

export interface Gutter {
  left?: string;
  right?: string;
  bottom?: string;
}

const EMPTY: TranscriptRow[] = [];
const NO_GUTTER: Required<Gutter> = { left: "0px", right: "0px", bottom: "0px" };

export function Conversation({
  view,
  actions,
  models = null,
  usualModels,
  agentName,
  header,
  pageHeader,
  hints,
  inputRef: inputRefProp,
  prefill = null,
  focusTick = 0,
  findTick = 0,
  modelPickerTick = 0,
  modeMenuTick = 0,
  suggestionsTick = 0,
  touch = false,
  gutter,
  dim = true,
  onTyping,
  onEscapeEmpty,
  onSent,
  draft: controlledDraft,
  layout,
  notice,
  placeholder,
  composer = true,
  suggestions = null,
  fold = false,
  describe,
}: {
  fold?: boolean;
  describe?: string;
  view: ConversationView;
  actions: ConversationActions;
  models?: ModelEntry[] | null;
  usualModels?: readonly UsualChoice[];
  agentName?: string | null;
  header?: ReactNode;
  pageHeader?: ReactNode;
  hints?: { approve?: string; deny?: string };
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  prefill?: { text: string; tick: number } | null;
  focusTick?: number;
  findTick?: number;
  modelPickerTick?: number;
  modeMenuTick?: number;
  suggestionsTick?: number;
  touch?: boolean;
  gutter?: Gutter;
  dim?: boolean;
  onTyping?: (typing: boolean) => void;
  onEscapeEmpty?: () => void;
  onSent?: () => void;
  draft?: ControlledDraft;
  layout?: MessageLayout;
  notice?: ReactNode;
  placeholder?: string;
  composer?: boolean;
  suggestions?: (SuggestionsProps & { source: Partial<ReplySource> }) | null;
}) {
  const status = view.status;
  const queuedRows = (view.rows ?? EMPTY).filter((r) => r.queued);
  const approval = view.approval ?? null;
  const question = view.question ?? null;
  const linkAsk = question ? linkAskOf(question.input) : null;
  const model = view.model ?? null;
  const reasoningEffort = view.reasoningEffort ?? null;
  const { mode: currentMode, modes, busy, commands } = engineControls(view, actions.commands);
  const g = { ...NO_GUTTER, ...gutter };

  const ownRef = useRef<HTMLTextAreaElement>(null);
  const inputRef = inputRefProp ?? ownRef;
  const folding = useFold(fold, suggestionsTick);
  const describedBy = useId();
  const threadRef = useRef<ThreadHandle>(null);
  const [threadEl, setThreadEl] = useState<HTMLDivElement | null>(null);
  const [dockEl, setDockEl] = useState<HTMLDivElement | null>(null);
  const dock = useCallback(() => dockEl, [dockEl]);
  useHeightVar(dock, "--loki-dock-height");
  const { draft, setDraft, images, setImages, annotations, setAnnotations, submit, submitWith } = useDraft({
    question,
    onAnswer: actions.onAnswer,
    onSend: actions.onSend,
    commands,
    onCommand: actions.onCommand,
    onSent: () => {
      folding.close();
      onSent?.();
    },
    controlled: controlledDraft,
  });
  const { findOpen, setFindOpen, findRef } = useChatTicks({ focusTick, findTick, inputRef });
  const prefillTick = prefill?.tick ?? 0;
  const takePrefill = useEffectEvent(() => {
    if (prefill) setDraft(prefill.text);
  });
  useEffect(() => {
    if (prefillTick <= 0) return;
    takePrefill();
    const t = setTimeout(() => {
      const el = inputRef.current;
      el?.focus();
      el?.setSelectionRange(el.value.length, el.value.length);
    }, 0);
    return () => clearTimeout(t);
  }, [prefillTick, inputRef]);
  const controls = useModelAndMode({
    onLoadModels: actions.onLoadModels,
    onPickModel: actions.onPickModel,
    onPickMode: actions.onPickMode,
    modelPickerTick,
    modeMenuTick,
  });
  const palette = useSlashPalette({ draft, onDraft: setDraft, commands: commands ?? [], onCommand: actions.onCommand, inputRef });

  const pillRef = useRef<HTMLButtonElement>(null);
  const hasModelPicker = !!actions.onPickModel;
  const effort = effortEntriesFor(models ?? [], model).length > 1 ? reasoningEffort : null;
  const hasModeMenu = !!actions.onPickMode && (!modes || modes.length > 0);
  const onApprove = approval ? actions.onApprove : undefined;
  const hasContent = !!draft.trim() || images.length > 0 || annotations.length > 0;
  const inline = useInlineAnnotations({
    viewport: threadEl,
    threadKey: threadId(view.rows ?? EMPTY),
    annotations,
    onChange: setAnnotations,
    onSendNow: submitWith,
    enabled: composer && !touch,
  });
  const annotationTray = (
    <AnnotationTray
      annotations={annotations}
      onEdit={inline.focusAnnotation}
      onRemove={(id) => setAnnotations(annotations.filter((a) => a.id !== id))}
      onClear={() => setAnnotations([])}
    />
  );
  const running = status !== "idle";
  const [stopping, setStopping] = useState(false);
  if (stopping && !running) setStopping(false);
  const onStop = actions.onStop;
  const stop = onStop
    ? () => {
        setStopping(true);
        void onStop().then((err) => err && setStopping(false));
      }
    : undefined;
  const waiting = !!approval || !!question;
  const replies = status === "idle" && !waiting ? lastReplies(view.rows) : null;
  const sendReply = (text: string) => {
    actions.onSend(text);
    onSent?.();
  };
  const onBoxKey = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => palette.onKeyDown(e);
  const inCommand = !touch && hasModelPicker;
  const modesInCommand = !touch && hasModeMenu;
  const modeList = modes ?? MODES;
  useShareModels(
    composer && (inCommand || modesInCommand)
      ? {
          entries: models,
          current: model,
          currentEffort: reasoningEffort,
          busy,
          usual: usualModels ?? NO_USUAL,
          agentName: agentName ?? null,
          pick: (selection) => void controls.pickModel(selection),
          modes: modesInCommand
            ? {
                current: selectedMode(currentMode, modeList),
                list: modeList.map((m) => ({ id: m.id, label: titleCase(m.label), description: sentence(m.description) })),
                pick: (m) => void controls.pickMode(m),
              }
            : null,
        }
      : null,
  );
  const picker =
    hasModelPicker &&
    (inCommand ? (
      <OpenScope scope="models" open={controls.pickerOpen} onOpened={controls.closePicker} />
    ) : (
      <ModelPicker
        open={controls.pickerOpen}
        touch={touch}
        current={model}
        currentEffort={reasoningEffort}
        entries={models}
        busy={busy}
        loading={!models}
        onPick={(selection) => void controls.pickModel(selection)}
        onClose={controls.closePicker}
        pillRef={pillRef}
      />
    ));

  return (
    <>
      {header}
      <div className="relative flex min-h-0 flex-1 flex-col">
        {findOpen && (
          <FindBar
            fieldRef={findRef}
            onFind={(query) => threadRef.current?.reveal(query)}
            onFound={() => threadRef.current?.unpin()}
            onEscape={() => {
              setFindOpen(false);
              inputRef.current?.focus();
            }}
            onClose={() => setFindOpen(false)}
          />
        )}
        <Thread
          ref={threadRef}
          phone={touch}
          rows={view.rows}
          status={status}
          error={view.error ?? null}
          agentName={agentName}
          waiting={waiting}
          dim={dim}
          onCancelQueued={actions.onCancelQueued}
          onRetry={(text) => actions.onSend(text)}
          onKeepHere={actions.onKeepHere}
          older={view.older ?? null}
          loadFailed={view.loadFailed ?? null}
          loadStep={view.loadStep}
          home={view.home ?? null}
          blank={view.blank}
          layout={layout}
          onViewport={setThreadEl}
          pageHeader={pageHeader}
          tail={composer && replies && <QuickReplyChips options={replies} onPick={sendReply} touch={touch} />}
          style={{ padding: `16px calc(20px + ${g.right}) 16px calc(20px + ${g.left})` }}
        />
      </div>

      {composer && (
        <div
          ref={setDockEl}
          className={touch ? "loki-dock" : "loki-dock px-5"}
          style={touch ? { padding: `8px calc(12px + ${g.right}) calc(12px + ${g.bottom}) calc(12px + ${g.left})` } : undefined}
        >
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 empty:hidden">
            {question &&
              actions.onAnswer &&
              (() => {
                const card = linkAsk ? (
                  <LinkCard requestId={question.requestId} ask={linkAsk} onAnswer={actions.onAnswer} touch={touch} />
                ) : (
                  <QuestionCard
                    question={question}
                    onAnswer={actions.onAnswer}
                    onEscape={() => inputRef.current?.focus()}
                    autoFocus={!touch && !hasContent}
                    touch={touch}
                  />
                );
                return <QuestionProposal where={linkAsk ? "a link to another chat" : `${agentName ?? "the agent"} asks`}>{card}</QuestionProposal>;
              })()}
            {approval && onApprove && <ApprovalProposal approval={approval} onApprove={onApprove} hints={hints} who={agentName ?? undefined} touch={touch} />}
            {suggestions && <ReplyProposals source={suggestions.source} rt={suggestions.rt} blocked={suggestions.blocked ?? null} touch={touch} />}
          </div>
          {notice}

          <div {...folding.props} className="relative">
            {describe && (
              <span id={describedBy} className="sr-only">
                {describe}
              </span>
            )}
            {palette.open && (
              <div className="relative mx-auto w-full max-w-3xl">
                <SlashPalette matches={palette.matches} index={palette.index} listId={palette.listId} onHover={palette.setIndex} onPick={palette.pick} />
              </div>
            )}
            <Composer
              ref={inputRef}
              value={draft}
              onChange={setDraft}
              onSubmit={submit}
              onKeyDown={onBoxKey}
              onEscape={() => {
                inputRef.current?.blur();
                if (!draft.trim()) onEscapeEmpty?.();
              }}
              onFocus={() => onTyping?.(true)}
              onBlur={() => onTyping?.(false)}
              images={images}
              onImages={setImages}
              placeholder={placeholder ?? boxPlaceholder({ status, approval, question }, agentName, touch)}
              touch={touch}
              folded={folding.folded}
              aria-describedby={describe ? describedBy : undefined}
              tools={
                hasModeMenu || suggestions ? (
                  <>
                    {hasModeMenu && <ModeSwitch mode={currentMode} modes={modes} controls={controls} />}
                    {suggestions && <SuggestionChip {...suggestions} touch={touch} tick={suggestionsTick} />}
                  </>
                ) : undefined
              }
              endTools={
                hasModelPicker ? (
                  <ModelPill
                    ref={pillRef}
                    name={modelName(models, model)}
                    effort={effort}
                    busy={controls.switching}
                    open={controls.pickerOpen}
                    onClick={controls.togglePicker}
                  />
                ) : undefined
              }
              canSend={hasContent}
              onStop={running ? stop : undefined}
              stopping={stopping}
              sendLabel={status === "idle" ? "Send" : "Queue: sends when this turn ends"}
              sendTitle={status === "idle" ? undefined : "the agent is mid-turn; this is kept and sent when the turn ends"}
              queued={queuedRows}
              onCancelQueued={actions.onCancelQueued}
              annotations={annotationTray}
              {...palette.aria}
            />
          </div>
          {!touch && (
            <AnnotationOverlay
              pill={inline.selectionPill}
              editor={inline.editor}
              onOpenPill={inline.openFromPill}
              onSave={inline.saveEditor}
              onSend={inline.sendEditor}
              onRemove={inline.removeFromEditor}
              onClose={inline.closeEditor}
            />
          )}
          {picker}
          {modesInCommand && <OpenScope scope="permissions" open={controls.modeOpen} onOpened={controls.closeMode} />}
        </div>
      )}
    </>
  );
}

export function boxPlaceholder(view: Pick<ConversationView, "status" | "approval" | "question">, agentName: string | null | undefined, touch = false): string {
  const who = agentName ?? "the agent";
  if (view.question) return view.question.questions.length > 1 ? `Message ${who}, or answer above` : "Answer in your own words, or pick above";
  if (view.approval) return touch ? "Reply, or approve or deny the step" : "Reply, or allow or deny the step";
  return view.status === "idle" ? `Message ${who}` : `Message ${who} — sends when this turn ends`;
}

export function ConversationHeader({
  title,
  purpose,
  agentName,
  agentId,
  children,
  below,
  right,
}: {
  title: ReactNode;
  purpose?: string | null;
  agentName: string | null | undefined;
  agentId: string | null | undefined;
  children?: ReactNode;
  below?: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div
      className="flex flex-none items-center justify-between gap-3"
      style={{
        padding: "12px 20px",
        borderBottom: "1px solid var(--loki-border)",
      }}
    >
      <div className="min-w-0">
        <Title className="loki-truncate">{title}</Title>
        {purpose && (
          <div className="mt-0.5 truncate text-xs text-loki-muted" title={purpose}>
            {purpose}
          </div>
        )}
        <div className="flex min-w-0 items-center gap-2" style={{ marginTop: 4 }}>
          <AgentFace name={agentName} src={agentId ? avatarUrl(agentId) : null} size={18} />
          <AgentChip name={agentName} />
          {children}
        </div>
        {below && <div style={{ marginTop: 4 }}>{below}</div>}
      </div>
      {right}
    </div>
  );
}

export interface ThreadHandle {
  unpin: () => void;
  reveal: (query: string) => void;
}

export interface ThreadProps {
  rows: TranscriptRow[] | undefined;
  status?: ChatStatus;
  error?: string | null;
  agentName?: string | null;
  waiting?: boolean;
  dim?: boolean;
  onCancelQueued?: (text: string) => void;
  onRetry?: (text: string) => void;
  onKeepHere?: () => Promise<string | null>;
  older?: (() => void) | null;
  loadFailed?: (() => void) | null;
  loadStep?: (row: number) => Promise<WholeRow | null>;
  home?: string | null;
  blank?: boolean;
  layout?: MessageLayout;
  tail?: ReactNode;
  pageHeader?: ReactNode;
  style?: CSSProperties;
  phone?: boolean;
  onViewport?: (el: HTMLDivElement | null) => void;
}

export const Thread = forwardRef<ThreadHandle, ThreadProps>(function Thread({ phone: _phone, ...props }, ref) {
  return <Timeline ref={ref} {...props} />;
});

const NO_USUAL: readonly UsualChoice[] = [];

function OpenScope({ scope, open, onOpened }: { scope: CommandScope; open: boolean; onOpened: () => void }) {
  const opened = useRef(onOpened);
  useEffect(() => {
    opened.current = onOpened;
  });
  useEffect(() => {
    if (!open) return;
    openCommandCenter(scope);
    opened.current();
  }, [open, scope]);
  return null;
}
