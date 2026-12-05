import {
  BotIcon,
  CalendarIcon,
  CheckIcon,
  ClockIcon,
  LayersIcon,
  MessageSquareIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  TargetIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";
import {
  CADENCE_LABEL,
  HORIZON_LABEL,
  STATUS_LABEL,
  goalAncestors,
  goalHealth,
  goalSubtreeSummary,
  supportingGoalsSummaryLabel,
  weeklyHabitProgress,
  type Goal,
  type GoalDescendant,
} from "../../../core/goals.ts";
import { Button, Chip, Field, Meta, PANE_LINE_CLS, PANE_TRAILING_CLS } from "../components";
import { useNow } from "../components/use-now";
import { ToolbarGroup, ToolbarTitle, type ToolbarMove } from "../item/toolbar";
import { ago } from "../shared/ago";
import { Glyph } from "../shared/icons";
import { goalHealthTone } from "./views";

const TONE_COLOR = {
  positive: "var(--loki-positive)",
  negative: "var(--loki-negative)",
  brass: "var(--loki-accent)",
  muted: "var(--loki-muted)",
} as const;

function goalMoves(
  goal: Goal,
  actions: {
    onWork: () => void;
    onEdit: () => void;
    onToggleStatus: (status: Goal["status"]) => void;
    onAdopt: () => void;
    onDelete: () => void;
  },
): ToolbarMove[] {
  const primaryMove: ToolbarMove =
    goal.status === "suggested"
      ? { label: "Adopt", icon: <Glyph icon={CheckIcon} size={16} />, run: actions.onAdopt, prominent: true }
      : { label: "Work on This", icon: <Glyph icon={MessageSquareIcon} size={16} />, run: actions.onWork, prominent: true };
  const statusMove: ToolbarMove =
    goal.status === "achieved"
      ? { label: "Reopen", icon: <Glyph icon={PlayIcon} size={16} />, run: () => actions.onToggleStatus("active") }
      : goal.status === "paused"
        ? { label: "Resume", icon: <Glyph icon={PlayIcon} size={16} />, run: () => actions.onToggleStatus("active") }
        : { label: "Pause", icon: <Glyph icon={PauseIcon} size={16} />, run: () => actions.onToggleStatus("paused") };

  return [
    primaryMove,
    { label: "Edit", icon: <Glyph icon={PencilIcon} size={16} />, run: actions.onEdit },
    statusMove,
    ...(goal.status !== "achieved" && goal.status !== "suggested"
      ? [{ label: "Mark Achieved", icon: <Glyph icon={CheckIcon} size={16} />, run: () => actions.onToggleStatus("achieved") }]
      : []),
    { label: "Delete", icon: <Glyph icon={Trash2Icon} size={16} />, run: actions.onDelete },
  ];
}

export function GoalDetail({
  goal,
  goals,
  agents,
  timezone,
  onWork,
  onEdit,
  onAddChild,
  onToggleStatus,
  onAdopt,
  onDelete,
  onLogProgress,
  onToggleHabit,
  onSelectGoal,
  onOpenChat,
}: {
  goal: Goal;
  goals: readonly Goal[];
  agents: ReadonlyArray<{ id: string; name: string }>;
  timezone: string | null;
  onWork: () => void;
  onEdit: () => void;
  onAddChild: () => void;
  onToggleStatus: (status: Goal["status"]) => void;
  onAdopt: () => void;
  onDelete: () => void;
  onLogProgress: (note: string) => Promise<boolean>;
  onToggleHabit: (day: string, done: boolean) => void;
  onSelectGoal: (id: string) => void;
  onOpenChat: (agentId: string, conversationId: string) => void;
}) {
  const now = useNow();
  const health = goalHealth(goal, now, goals);
  const tone = goalHealthTone(goal, now, goals);
  const owner = goal.agent_id ? (agents.find((a) => a.id === goal.agent_id)?.name ?? goal.agent_id) : null;
  const ancestors = goalAncestors(goals, goal.id);
  const subtree = goalSubtreeSummary(goal.id, goals);
  const summaryLabel = supportingGoalsSummaryLabel(subtree);
  const showChildrenCard = subtree.descendants.length > 0 || (goal.horizon !== "short" && (goal.status === "active" || goal.status === "paused"));
  const habitWeek = goal.lead_habit ? weeklyHabitProgress(goal.lead_habit, new Date(now), timezone) : null;
  const chatAgentId = goal.agent_id ?? (agents.length > 0 ? agents[0].id : null);

  const breadcrumb = (
    <>
      <span>Goals</span>
      <span>/</span>
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-loki-bg">
      <header className="loki-pane-header">
        <div className={PANE_LINE_CLS} style={{ gridArea: "line" }} data-drag-region="">
          <ToolbarTitle title={goal.title} breadcrumb={breadcrumb} facts={[]} titleAs="h1" />
        </div>
        <div className={PANE_TRAILING_CLS} style={{ gridArea: "tools" }}>
          <ToolbarGroup label="Goal actions" moves={goalMoves(goal, { onWork, onEdit, onToggleStatus, onAdopt, onDelete })} />
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-5 pt-6 pb-12">
        <div className="mx-auto grid w-full max-w-3xl gap-6">
          <header className="border-b border-loki-border pb-5">
            <div className="flex items-center gap-3">
              <span className="grid size-8 flex-none place-items-center rounded-md border border-loki-border bg-loki-panel text-loki-fg">
                <TargetIcon className="size-4" aria-hidden />
              </span>
              <h2 className="m-0 min-w-0 truncate text-2xl font-bold text-loki-fg">{goal.title}</h2>
            </div>
            <div className="mt-4 grid grid-cols-[112px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 text-xs">
              <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
                <CheckIcon className="size-3.5" aria-hidden />
                <span>Status</span>
              </span>
              <span className="inline-flex min-w-0 flex-wrap items-center gap-2 rounded-sm px-1 py-0.5">
                <Chip static tone={TONE_COLOR[tone]}>
                  {health.label}
                </Chip>
                <Meta>{STATUS_LABEL[goal.status]}</Meta>
                {goal.last_touched_at && <Meta>{`Moved ${ago(goal.last_touched_at, now)}`}</Meta>}
              </span>
              <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
                <LayersIcon className="size-3.5" aria-hidden />
                <span>Horizon</span>
              </span>
              <span className="rounded-sm px-1 py-0.5 text-loki-fg">{HORIZON_LABEL[goal.horizon]}</span>
              <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
                <ClockIcon className="size-3.5" aria-hidden />
                <span>Cadence</span>
              </span>
              <span className="rounded-sm px-1 py-0.5 text-loki-fg">{CADENCE_LABEL[goal.cadence]}</span>
              {owner && (
                <>
                  <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
                    <BotIcon className="size-3.5" aria-hidden />
                    <span>Owner</span>
                  </span>
                  <span className="truncate rounded-sm px-1 py-0.5 font-semibold text-loki-fg">{owner}</span>
                </>
              )}
              {goal.target_date && (
                <>
                  <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
                    <CalendarIcon className="size-3.5" aria-hidden />
                    <span>Target</span>
                  </span>
                  <span className="rounded-sm px-1 py-0.5 text-loki-fg">{goal.target_date}</span>
                </>
              )}
              {ancestors.length > 0 && (
                <>
                  <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
                    <TargetIcon className="size-3.5" aria-hidden />
                    <span>Supports</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-1 rounded-sm px-1 py-0.5">
                    {ancestors.map((ancestor, idx) => (
                      <span key={ancestor.id} className="inline-flex items-center gap-1">
                        {idx > 0 && <Meta>›</Meta>}
                        <Button size="sm" bare tone="brass" onClick={() => onSelectGoal(ancestor.id)}>
                          {ancestor.title}
                        </Button>
                      </span>
                    ))}
                  </span>
                </>
              )}
              {goal.chat_id && chatAgentId && (
                <>
                  <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
                    <MessageSquareIcon className="size-3.5" aria-hidden />
                    <span>Chat</span>
                  </span>
                  <span className="rounded-sm px-1 py-0.5">
                    <Button size="sm" bare tone="brass" onClick={() => onOpenChat(chatAgentId, goal.chat_id ?? "")}>
                      Open Chat
                    </Button>
                  </span>
                </>
              )}
            </div>
          </header>

          {goal.status === "suggested" && <GoalSuggestedBanner onDelete={onDelete} onAdopt={onAdopt} />}
          <div className="grid gap-4">
            <GoalNotes goal={goal} showEmpty />
          </div>
          {goal.lead_habit && habitWeek && <GoalHabitCard label={goal.lead_habit.label} week={habitWeek} onToggleHabit={onToggleHabit} />}
          {showChildrenCard && (
            <GoalChildrenCard
              items={subtree.descendants}
              allGoals={goals}
              summaryLabel={summaryLabel}
              now={now}
              onAddChild={onAddChild}
              onSelectGoal={onSelectGoal}
            />
          )}
          <GoalProgressCard entries={goal.entries} now={now} onLogProgress={onLogProgress} onOpenChat={onOpenChat} />
        </div>
      </div>
    </div>
  );
}

const GOAL_CARD = "rounded-lg border border-loki-border bg-loki-panel p-4";
const GOAL_SECTION = "border-t border-loki-border pt-5";
const GOAL_BODY = "m-0 text-sm leading-normal text-loki-fg whitespace-pre-wrap wrap-anywhere";
export const GOAL_SUBROW =
  "flex cursor-pointer items-center justify-between gap-2 rounded-md border border-loki-border bg-loki-well px-3 py-2 text-left text-sm text-loki-fg transition-colors hover:bg-loki-hover";

function GoalSuggestedBanner({ onDelete, onAdopt }: { onDelete: () => void; onAdopt: () => void }) {
  return (
    <div className={`${GOAL_CARD} flex flex-wrap items-center justify-between gap-3`}>
      <div className="grid gap-1 min-w-0 flex-1">
        <div className="loki-label">Suggested from your recent conversations</div>
        <Meta wrap>Adopt this candidate to track it and let loki proactively help, or dismiss it if it is not a priority.</Meta>
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={onDelete}>
          Dismiss
        </Button>
        <Button size="sm" tone="positive" onClick={onAdopt}>
          Adopt Goal
        </Button>
      </div>
    </div>
  );
}

export function GoalNotes({ goal, showEmpty = false }: { goal: Goal; showEmpty?: boolean }) {
  return (
    <>
      {goal.why && (
        <div className="grid gap-1">
          <span className="loki-label">Outcome</span>
          <p className={GOAL_BODY}>{goal.why}</p>
        </div>
      )}

      {goal.next_step && (
        <div className="grid gap-1">
          <span className="loki-label">Next step</span>
          <p className={GOAL_BODY}>{goal.next_step}</p>
        </div>
      )}

      {(goal.obstacle || goal.fallback_plan) && (
        <div className="grid gap-1">
          <span className="loki-label">Obstacle and fallback (WOOP)</span>
          {goal.obstacle && <p className={GOAL_BODY}>{`Obstacle: ${goal.obstacle}`}</p>}
          {goal.fallback_plan && <p className={GOAL_BODY}>{`If-then plan: ${goal.fallback_plan}`}</p>}
        </div>
      )}

      {showEmpty && !goal.why && !goal.next_step && !goal.obstacle && (
        <Meta wrap>Add an outcome, next step, or obstacle so loki can prep concrete moves for you.</Meta>
      )}
    </>
  );
}

export function GoalHabitCard({
  label,
  week,
  onToggleHabit,
  touch = false,
}: {
  label: string;
  week: ReturnType<typeof weeklyHabitProgress>;
  onToggleHabit: (day: string, done: boolean) => void;
  touch?: boolean;
}) {
  return (
    <div className={`${GOAL_CARD} grid gap-3`}>
      <div className="flex items-center justify-between gap-2">
        <div className="grid gap-0.5">
          <span className="loki-label">{label}</span>
          <Meta>{`${week.done} of ${week.target} this week`}</Meta>
        </div>
        <Chip static tone={week.done >= week.target ? "var(--loki-positive)" : undefined}>
          {week.done >= week.target ? "Target met" : `${week.target - week.done} left`}
        </Chip>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {week.days.map((d) => (
          <button
            key={d.day}
            type="button"
            className={`inline-flex ${touch ? "min-h-11 min-w-11" : "size-8"} cursor-pointer items-center justify-center rounded-md border text-xs font-semibold transition-colors ${
              d.done
                ? "border-loki-positive bg-loki-positive text-loki-on-affirm"
                : d.today
                  ? "border-loki-accent bg-loki-well text-loki-muted"
                  : "border-loki-control-border bg-loki-well text-loki-muted"
            }`}
            data-done={d.done || undefined}
            data-today={d.today || undefined}
            aria-pressed={d.done}
            aria-label={`${d.day}: ${d.done ? "done" : "not done"}`}
            onClick={() => onToggleHabit(d.day, !d.done)}
          >
            <span>{d.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function GoalChildrenCard({
  items,
  allGoals,
  summaryLabel,
  now,
  onAddChild,
  onSelectGoal,
  touch = false,
}: {
  items: readonly GoalDescendant[];
  allGoals: readonly Goal[];
  summaryLabel: string | null;
  now: number;
  onAddChild: () => void;
  onSelectGoal: (id: string) => void;
  touch?: boolean;
}) {
  const indent = (depth: number) => (touch ? (depth >= 3 ? "pl-8" : depth === 2 ? "pl-4" : "") : depth >= 3 ? "ml-8" : depth === 2 ? "ml-4" : "");
  return (
    <div className={`${GOAL_SECTION} grid gap-2`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="grid gap-0.5">
          <span className="loki-label">Supporting goals</span>
          <Meta>{summaryLabel ? (touch ? `Supporting goals · ${summaryLabel}` : summaryLabel) : "No supporting goals yet"}</Meta>
        </div>
        <Button size={touch ? "touch" : "sm"} onClick={onAddChild}>
          Add Supporting Goal
        </Button>
      </div>
      {items.length > 0 && (
        <div className="grid gap-1">
          {items.map(({ goal: child, depth }) => (
            <button
              key={child.id}
              type="button"
              className={`${GOAL_SUBROW} ${touch ? "min-h-11" : ""} ${indent(depth)}`}
              data-depth={depth > 1 ? Math.min(depth, 3) : undefined}
              onClick={() => onSelectGoal(child.id)}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Meta>{HORIZON_LABEL[child.horizon]}</Meta>
                <span className="loki-truncate">{child.title}</span>
              </span>
              <Meta>{goalHealth(child, now, allGoals).label}</Meta>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function GoalProgressCard({
  entries,
  now,
  onLogProgress,
  onOpenChat,
  touch = false,
}: {
  entries: Goal["entries"];
  now: number;
  onLogProgress: (note: string) => Promise<boolean>;
  onOpenChat?: (agentId: string, conversationId: string) => void;
  touch?: boolean;
}) {
  const [note, setNote] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  const submitNote = async () => {
    const clean = note.trim();
    if (!clean || savingNote) return;
    setSavingNote(true);
    try {
      const ok = await onLogProgress(clean);
      if (ok) setNote("");
    } finally {
      setSavingNote(false);
    }
  };

  return (
    <div className={`${GOAL_SECTION} grid gap-3`}>
      <span className="loki-label">Progress and evidence</span>
      <div className={touch ? "grid gap-2" : "flex items-center gap-2"}>
        <Field
          size={touch ? "touch" : "sm"}
          className={touch ? undefined : "flex-1"}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Log a milestone, step completed, or blocker"
          onKeyDown={(e) => e.key === "Enter" && void submitNote()}
        />
        <Button size={touch ? "touch" : "sm"} tone="positive" block={touch} onClick={() => void submitNote()} disabled={savingNote || !note.trim()}>
          {savingNote ? "Logging…" : "Log Progress"}
        </Button>
      </div>

      {entries.length === 0 ? (
        <Meta wrap>No evidence logged yet. Reflection and your chats also record progress here automatically.</Meta>
      ) : (
        <ul className="m-0 grid list-none gap-2 p-0">
          {[...entries].reverse().map((entry) => (
            <li key={entry.id} className="grid gap-0.5 border-t border-loki-border py-2 first:border-t-0 first:pt-0">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm leading-snug text-loki-fg wrap-anywhere">{entry.note}</span>
                <Meta>{ago(entry.at, now)}</Meta>
              </div>
              <div className="flex items-center gap-2">
                <Meta>{entrySourceLabel(entry.source)}</Meta>
                {entry.chat_id && entry.agent_id && onOpenChat && (
                  <Button size="sm" bare tone="brass" onClick={() => onOpenChat(entry.agent_id ?? "", entry.chat_id ?? "")}>
                    View Chat
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function entrySourceLabel(source: Goal["entries"][number]["source"]): string {
  switch (source) {
    case "reflection":
      return "Updated by Reflection";
    case "pulse":
      return "Goal check-in";
    case "agent":
      return "Updated in chat";
    case "user":
      return "Logged by you";
  }
}
