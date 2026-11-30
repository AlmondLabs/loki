import { useState, type ReactNode } from "react";
import {
  GOAL_HORIZONS,
  HORIZON_LABEL,
  HORIZON_RANK,
  childHorizonFor,
  goalAncestors,
  goalHealth,
  goalSubtreeSummary,
  supportingGoalsSummaryLabel,
  weeklyHabitProgress,
  type Goal,
  type GoalHorizon,
} from "../../../core/goals.ts";
import { goalRowPreview, resolveDiscoverAgentId } from "../goals/views";
import { Button, Chip, Field, Sheet, TextArea } from "../components";
import { useNow } from "../components/use-now";
import type { GoalsModel } from "../shell/use-goals";
import { ago } from "../shared/ago";
import { Icon } from "./icons";
import { RowGroup, SkeletonRows } from "./rows";
import {
  BackButton,
  PHONE_EMPTY,
  PHONE_ICON_BTN,
  PHONE_LIST,
  PHONE_META,
  PHONE_PAGE,
  PHONE_SHEET,
  PHONE_SHEET_STYLE,
  PHONE_TITLE,
  PHONE_TYPE,
  Scroll,
  TopBar,
  safeX,
} from "./ui";

export function PhoneGoals({
  goals,
  agents,
  banner,
  backLabel = "more",
  onBack,
  onOpenChat,
}: {
  goals: GoalsModel;
  agents: ReadonlyArray<{ id: string; name: string }>;
  banner: ReactNode;
  backLabel?: string;
  onBack: () => void;
  onOpenChat: (agentId: string, conversationId: string, brief?: string | null) => void;
}) {
  const now = useNow();
  const snap = goals.snap;
  const allGoals = snap?.goals ?? [];
  const active = allGoals.filter((g) => g.status === "active");
  const suggested = allGoals.filter((g) => g.status === "suggested");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ horizon: GoalHorizon; parentId: string } | null>(null);
  const [discovering, setDiscovering] = useState(false);

  const selected = allGoals.find((g) => g.id === selectedId) ?? null;
  const back = <BackButton onClick={selected ? () => setSelectedId(null) : onBack} label={selected ? "Goals" : backLabel} />;
  const defaultAgentId = resolveDiscoverAgentId(agents, null, snap?.settings.partner_agent_id);

  const handleDiscover = async (agentId: string | null) => {
    const started = await goals.startDiscover(agentId);
    if (started) onOpenChat(started.agent_id, started.conversation_id, started.brief);
  };

  const requestDiscover = () => {
    if (agents.length > 1) setDiscovering(true);
    else void handleDiscover(defaultAgentId);
  };

  const handleWork = async (goalId: string) => {
    const started = await goals.startWork(goalId);
    if (started) onOpenChat(started.agent_id, started.conversation_id, started.brief);
  };

  return (
    <>
      {selected ? (
        <PhoneGoalDetail
          goal={selected}
          goals={allGoals}
          timezone={snap?.settings.timezone ?? null}
          now={now}
          banner={banner}
          back={back}
          onWork={() => void handleWork(selected.id)}
          onAdopt={() => void goals.update({ id: selected.id, status: "active" })}
          onAchieve={() => void goals.update({ id: selected.id, status: "achieved" })}
          onDelete={() => {
            setSelectedId(null);
            void goals.remove(selected.id);
          }}
          onLogProgress={(note) => goals.addProgress(selected.id, note)}
          onToggleHabit={(day, done) => void goals.toggleHabit(selected.id, day, done)}
          onSelectGoal={setSelectedId}
          onAddChild={(parent) => setAdding({ horizon: childHorizonFor(parent.horizon), parentId: parent.id })}
        />
      ) : (
        <div className={PHONE_PAGE}>
          <TopBar
            left={back}
            title="Goals"
            sub={snap ? `${active.length} active${suggested.length ? ` · ${suggested.length} suggested` : ""}` : undefined}
            right={
              <button type="button" className={PHONE_ICON_BTN} aria-label="New goal" onClick={() => setAdding({ horizon: "short", parentId: "" })}>
                <Icon name="plus" size={22} />
              </button>
            }
            banner={banner}
          />
          <Scroll flush memory="goals">
            <PhoneGoalsBody
              loading={!snap}
              empty={allGoals.length === 0}
              suggested={suggested}
              active={active}
              allGoals={allGoals}
              agentsCount={agents.length}
              now={now}
              onSelect={setSelectedId}
              onDiscover={requestDiscover}
              onAdd={() => setAdding({ horizon: "short", parentId: "" })}
            />
          </Scroll>
        </div>
      )}

      {adding && (
        <PhoneNewGoalSheet
          key={`${adding.horizon}-${adding.parentId}`}
          goals={allGoals}
          initialHorizon={adding.horizon}
          initialParentId={adding.parentId}
          onCreate={(payload) => goals.create(payload)}
          onClose={() => setAdding(null)}
        />
      )}
      {discovering && agents.length > 1 && (
        <PhoneDiscoverGoalSheet
          agents={agents}
          initialAgentId={defaultAgentId}
          onStart={async (id) => {
            await handleDiscover(id);
            setDiscovering(false);
          }}
          onClose={() => setDiscovering(false)}
        />
      )}
    </>
  );
}

function PhoneGoalsBody({
  loading,
  empty,
  suggested,
  active,
  allGoals,
  agentsCount,
  now,
  onSelect,
  onDiscover,
  onAdd,
}: {
  loading: boolean;
  empty: boolean;
  suggested: readonly Goal[];
  active: readonly Goal[];
  allGoals: readonly Goal[];
  agentsCount: number;
  now: number;
  onSelect: (id: string) => void;
  onDiscover: () => void;
  onAdd: () => void;
}) {
  if (loading) return <SkeletonRows label="Loading goals…" rows={4} />;
  if (empty) {
    return (
      <div className={`${PHONE_EMPTY} py-6`} style={{ ...safeX(), ...PHONE_TYPE.body }}>
        <p className="m-0 font-bold text-loki-fg" style={PHONE_TYPE.emph}>
          No goals yet
        </p>
        <p className="m-0">Set your short, medium, and long term goals with an agent or add one here.</p>
        <div className="grid gap-2 mt-3">
          <Button size="touch" tone="positive" block onClick={onDiscover} disabled={agentsCount === 0}>
            Discover Goals
          </Button>
          <Button size="touch" tone="paper" block onClick={onAdd}>
            Add a Goal
          </Button>
        </div>
      </div>
    );
  }
  const rowCls =
    "loki-phone-row flex-1 min-w-0 flex items-center gap-3 min-h-15 w-full py-2 border-0 bg-transparent text-loki-fg text-left cursor-pointer select-none active:bg-loki-hover";
  return (
    <>
      {suggested.length > 0 && (
        <RowGroup title="Suggested">
          {suggested.map((g) => (
            <li key={g.id} className="relative flex items-stretch">
              <button type="button" className={rowCls} style={safeX()} onClick={() => onSelect(g.id)}>
                <span className="flex-1 min-w-0 grid gap-0.5">
                  <span className="flex items-center gap-1 min-w-0 leading-tight font-normal" style={PHONE_TYPE.emph}>
                    <span className="min-w-0 truncate">{g.title}</span>
                  </span>
                  <span className="loki-phone-row-preview truncate leading-tight text-loki-muted" style={PHONE_TYPE.body}>
                    {HORIZON_LABEL[g.horizon]} · Tap to adopt or dismiss
                  </span>
                </span>
              </button>
            </li>
          ))}
        </RowGroup>
      )}

      {GOAL_HORIZONS.map((horizon) => {
        const items = active.filter((g) => g.horizon === horizon);
        if (!items.length) return null;
        return (
          <RowGroup key={horizon} title={HORIZON_LABEL[horizon]}>
            {items.map((g) => {
              const health = goalHealth(g, now, allGoals);
              return (
                <li key={g.id} className="relative flex items-stretch">
                  <button type="button" className={rowCls} style={safeX()} onClick={() => onSelect(g.id)}>
                    <span className="flex-1 min-w-0 grid gap-0.5">
                      <span className="flex items-center gap-1 min-w-0 leading-tight font-normal" style={PHONE_TYPE.emph}>
                        <span className="min-w-0 truncate">{g.title}</span>
                        <span
                          className="loki-phone-row-time flex-none self-start pt-0.5 text-loki-muted whitespace-nowrap tabular-nums"
                          style={PHONE_TYPE.meta}
                        >
                          {health.label}
                        </span>
                      </span>
                      <span className="loki-phone-row-preview truncate leading-tight text-loki-muted" style={PHONE_TYPE.body}>
                        {goalRowPreview(g, allGoals, health.label)}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </RowGroup>
        );
      })}
      {agentsCount > 0 && (
        <div className="pt-2 px-4 pb-6">
          <Button size="touch" tone="paper" block onClick={onDiscover}>
            Discover Goals
          </Button>
        </div>
      )}
    </>
  );
}

export function PhoneGoalDetail({
  goal,
  goals,
  timezone,
  now,
  banner,
  back,
  onWork,
  onAdopt,
  onAchieve,
  onDelete,
  onLogProgress,
  onToggleHabit,
  onSelectGoal,
  onAddChild,
}: {
  goal: Goal;
  goals: readonly Goal[];
  timezone: string | null;
  now: number;
  banner: ReactNode;
  back: ReactNode;
  onWork: () => void;
  onAdopt: () => void;
  onAchieve: () => void;
  onDelete: () => void;
  onLogProgress: (note: string) => Promise<boolean>;
  onToggleHabit: (day: string, done: boolean) => void;
  onSelectGoal: (id: string) => void;
  onAddChild: (parent: Goal) => void;
}) {
  const health = goalHealth(goal, now, goals);
  const week = goal.lead_habit ? weeklyHabitProgress(goal.lead_habit, new Date(now), timezone) : null;
  const ancestors = goalAncestors(goals, goal.id);
  const subtree = goalSubtreeSummary(goal.id, goals);
  const summaryLabel = supportingGoalsSummaryLabel(subtree);
  const showChildren = subtree.descendants.length > 0 || (goal.horizon !== "short" && (goal.status === "active" || goal.status === "paused"));

  return (
    <div className={PHONE_PAGE}>
      <TopBar left={back} title={goal.title} sub={`${HORIZON_LABEL[goal.horizon]} · ${health.label}`} banner={banner} />
      <Scroll>
        <div className="grid gap-4 pt-3 px-4 pb-6">
          <Button size="touch" tone="positive" block onClick={goal.status === "suggested" ? onAdopt : onWork}>
            {goal.status === "suggested" ? "Adopt Goal" : "Work on This"}
          </Button>
          {ancestors.length > 0 && (
            <div className="grid gap-2">
              <div className={PHONE_META} style={PHONE_TYPE.meta}>
                Supports
              </div>
              <div className="loki-phone-chips flex flex-wrap gap-2">
                {ancestors.map((ancestor) => (
                  <Chip key={ancestor.id} touch onClick={() => onSelectGoal(ancestor.id)}>
                    {ancestor.title}
                  </Chip>
                ))}
              </div>
            </div>
          )}
          <PhoneGoalNotes goal={goal} />
          {goal.lead_habit && week && <PhoneGoalHabit label={goal.lead_habit.label} week={week} onToggleHabit={onToggleHabit} />}
          {showChildren && (
            <div className="grid gap-2">
              <div className={PHONE_META} style={PHONE_TYPE.meta}>
                {summaryLabel ? `Supporting goals · ${summaryLabel}` : "No supporting goals yet"}
              </div>
              {subtree.descendants.length > 0 && (
                <ul className={PHONE_LIST}>
                  {subtree.descendants.map(({ goal: child, depth }) => (
                    <li
                      key={child.id}
                      className={
                        depth === 2 ? "relative flex items-stretch pl-4" : depth >= 3 ? "relative flex items-stretch pl-8" : "relative flex items-stretch"
                      }
                    >
                      <button
                        type="button"
                        className="loki-phone-row flex-1 min-w-0 flex items-center gap-3 min-h-15 w-full py-2 border-0 bg-transparent text-loki-fg text-left cursor-pointer select-none active:bg-loki-hover"
                        style={safeX()}
                        onClick={() => onSelectGoal(child.id)}
                      >
                        <span className="flex-1 min-w-0 grid gap-0.5">
                          <span className="flex items-center gap-1 min-w-0 leading-tight font-normal" style={PHONE_TYPE.emph}>
                            <span className="min-w-0 truncate">{child.title}</span>
                            <span
                              className="loki-phone-row-time flex-none self-start pt-0.5 text-loki-muted whitespace-nowrap tabular-nums"
                              style={PHONE_TYPE.meta}
                            >
                              {goalHealth(child, now, goals).label}
                            </span>
                          </span>
                          <span className="loki-phone-row-preview truncate leading-tight text-loki-muted" style={PHONE_TYPE.body}>
                            {HORIZON_LABEL[child.horizon]}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <Button size="touch" tone="paper" block onClick={() => onAddChild(goal)}>
                Add Supporting Goal
              </Button>
            </div>
          )}
          <PhoneGoalProgress onLogProgress={onLogProgress} />
          <PhoneGoalEntries entries={goal.entries} now={now} />
          <PhoneGoalFooter status={goal.status} onAchieve={onAchieve} onDelete={onDelete} />
        </div>
      </Scroll>
    </div>
  );
}

function PhoneGoalNotes({ goal }: { goal: Goal }) {
  if (!goal.why && !goal.next_step && !goal.obstacle) return null;
  return (
    <div className="grid gap-2">
      {goal.why && (
        <p className="m-0 text-loki-fg [overflow-wrap:anywhere]" style={PHONE_TYPE.body}>
          {goal.why}
        </p>
      )}
      {goal.next_step && <p className={`${PHONE_META} m-0`} style={PHONE_TYPE.meta}>{`Next: ${goal.next_step}`}</p>}
      {goal.obstacle && (
        <p className={`${PHONE_META} m-0`} style={PHONE_TYPE.meta}>
          {`Obstacle: ${goal.obstacle}${goal.fallback_plan ? ` -> ${goal.fallback_plan}` : ""}`}
        </p>
      )}
    </div>
  );
}

function PhoneGoalHabit({
  label,
  week,
  onToggleHabit,
}: {
  label: string;
  week: ReturnType<typeof weeklyHabitProgress>;
  onToggleHabit: (day: string, done: boolean) => void;
}) {
  return (
    <div className="grid gap-2">
      <div className={PHONE_META} style={PHONE_TYPE.meta}>{`${label} (${week.done}/${week.target} this week)`}</div>
      <div className="flex flex-wrap gap-2">
        {week.days.map((d) => (
          <Chip key={d.day} touch active={d.done} onClick={() => onToggleHabit(d.day, !d.done)}>
            {d.label}
          </Chip>
        ))}
      </div>
    </div>
  );
}

function PhoneGoalProgress({ onLogProgress }: { onLogProgress: (note: string) => Promise<boolean> }) {
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    const clean = note.trim();
    if (!clean || saving) return;
    setSaving(true);
    try {
      if (await onLogProgress(clean)) setNote("");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid gap-2">
      <Field
        size="touch"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Log progress note"
        onKeyDown={(e) => e.key === "Enter" && void submit()}
      />
      <Button size="touch" tone="paper" block onClick={() => void submit()} disabled={saving || !note.trim()}>
        {saving ? "Logging…" : "Log Progress"}
      </Button>
    </div>
  );
}

function PhoneGoalEntries({ entries, now }: { entries: Goal["entries"]; now: number }) {
  if (entries.length === 0) return null;
  return (
    <div className="grid gap-2">
      {[...entries].reverse().map((e) => (
        <div key={e.id} className="grid gap-1">
          <div className="text-loki-fg" style={PHONE_TYPE.body}>
            {e.note}
          </div>
          <div className={PHONE_META} style={PHONE_TYPE.meta}>
            {ago(e.at, now)}
          </div>
        </div>
      ))}
    </div>
  );
}

function PhoneGoalFooter({ status, onAchieve, onDelete }: { status: Goal["status"]; onAchieve: () => void; onDelete: () => void }) {
  return (
    <div className="flex gap-2">
      {status !== "achieved" && status !== "suggested" && (
        <Button size="touch" tone="paper" className="flex-1" onClick={onAchieve}>
          Mark Achieved
        </Button>
      )}
      <Button size="touch" tone="negative" className="flex-1" onClick={onDelete}>
        {status === "suggested" ? "Dismiss" : "Delete"}
      </Button>
    </div>
  );
}

export function PhoneNewGoalSheet({
  goals,
  initialHorizon = "short",
  initialParentId = "",
  onCreate,
  onClose,
}: {
  goals: readonly Goal[];
  initialHorizon?: GoalHorizon;
  initialParentId?: string;
  onCreate: (payload: { title: string; horizon: GoalHorizon; parent_id?: string | null; why?: string | null; next_step?: string | null }) => Promise<boolean>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const [horizon, setHorizon] = useState<GoalHorizon>(initialHorizon);
  const [parentId, setParentId] = useState(initialParentId);
  const [why, setWhy] = useState("");
  const [nextStep, setNextStep] = useState("");
  const [busy, setBusy] = useState(false);

  const parentChoices = goals.filter((g) => (g.status === "active" || g.status === "paused") && HORIZON_RANK[g.horizon] >= HORIZON_RANK[horizon]);

  const pickHorizon = (next: GoalHorizon) => {
    setHorizon(next);
    if (parentId) {
      const parent = goals.find((g) => g.id === parentId);
      if (parent && HORIZON_RANK[parent.horizon] < HORIZON_RANK[next]) setParentId("");
    }
  };

  const submit = async () => {
    if (busy || !title.trim()) return;
    setBusy(true);
    try {
      const ok = await onCreate({
        title: title.trim(),
        horizon,
        parent_id: parentId || null,
        why: why.trim() || null,
        next_step: nextStep.trim() || null,
      });
      if (ok) onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet label="New goal" onClose={onClose} placement="bottom" className={PHONE_SHEET} style={PHONE_SHEET_STYLE}>
      <div className="flex-1 min-w-0 grid gap-0.5">
        <div className={PHONE_TITLE} style={PHONE_TYPE.emph}>
          New goal
        </div>
      </div>
      <Field size="touch" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Goal title" />
      <div className="loki-phone-chips flex gap-2 overflow-x-auto">
        {GOAL_HORIZONS.map((h) => (
          <Chip key={h} touch active={horizon === h} onClick={() => pickHorizon(h)}>
            {HORIZON_LABEL[h]}
          </Chip>
        ))}
      </div>
      {(parentChoices.length > 0 || parentId) && (
        <div className="grid gap-2">
          <div className={PHONE_META} style={PHONE_TYPE.meta}>
            Supports goal
          </div>
          <div className="loki-phone-chips flex flex-wrap gap-2">
            <Chip touch active={!parentId} onClick={() => setParentId("")}>
              None
            </Chip>
            {parentChoices.map((p) => (
              <Chip key={p.id} touch active={parentId === p.id} onClick={() => setParentId(p.id)}>
                {p.title}
              </Chip>
            ))}
          </div>
        </div>
      )}
      <TextArea size="touch" rows={2} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Outcome (optional)" />
      <Field size="touch" value={nextStep} onChange={(e) => setNextStep(e.target.value)} placeholder="Next concrete step (optional)" />
      <div className="grid grid-cols-[1fr_2fr] gap-2">
        <Button size="touch" tone="paper" className="justify-center" onClick={onClose}>
          Cancel
        </Button>
        <Button size="touch" tone="positive" className="justify-center" onClick={() => void submit()} disabled={busy || !title.trim()}>
          {busy ? "Saving…" : "Add Goal"}
        </Button>
      </div>
    </Sheet>
  );
}

function PhoneDiscoverGoalSheet({
  agents,
  initialAgentId,
  onStart,
  onClose,
}: {
  agents: ReadonlyArray<{ id: string; name: string }>;
  initialAgentId: string | null;
  onStart: (agentId: string) => Promise<void>;
  onClose: () => void;
}) {
  const fallbackAgent = agents.length > 0 ? agents[0].id : "";
  const [picked, setPicked] = useState(initialAgentId ?? fallbackAgent);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (busy || !picked) return;
    setBusy(true);
    try {
      await onStart(picked);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet label="Discover goals" onClose={onClose} placement="bottom" className={PHONE_SHEET} style={PHONE_SHEET_STYLE}>
      <div className="flex-1 min-w-0 grid gap-0.5">
        <div className={PHONE_TITLE} style={PHONE_TYPE.emph}>
          Discover goals
        </div>
        <p className={`${PHONE_META} m-0`} style={PHONE_TYPE.meta}>
          Choose which agent to map your goals with.
        </p>
      </div>
      <div className="loki-phone-chips flex gap-2 overflow-x-auto">
        {agents.map((a) => (
          <Chip key={a.id} touch active={picked === a.id} onClick={() => setPicked(a.id)}>
            {a.name}
          </Chip>
        ))}
      </div>
      <div className="grid grid-cols-[1fr_2fr] gap-2">
        <Button size="touch" tone="paper" className="justify-center" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button size="touch" tone="positive" className="justify-center" onClick={() => void submit()} disabled={busy || !picked}>
          {busy ? "Starting…" : "Start Discovery"}
        </Button>
      </div>
    </Sheet>
  );
}
