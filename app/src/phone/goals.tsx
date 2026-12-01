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
import { GoalChildrenCard, GoalHabitCard, GoalNotes, GoalProgressCard } from "../goals/goal-detail";
import { buildOptionLabels } from "../goals/goal-editor-sheet";
import { Button, Chip, Field, TextArea } from "../components";
import { useNow } from "../components/use-now";
import type { GoalsModel } from "../shell/use-goals";
import { Icon } from "./icons";
import { RowGroup, SimpleRow, SkeletonRows } from "./rows";
import { BackButton, EmptyState, PHONE_ICON_BTN, PHONE_META, PHONE_TYPE, PageShell, PhoneSheet } from "./ui";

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
        <PageShell
          left={back}
          title="Goals"
          sub={snap ? `${active.length} active${suggested.length ? ` · ${suggested.length} suggested` : ""}` : undefined}
          right={
            <button type="button" className={PHONE_ICON_BTN} aria-label="New goal" onClick={() => setAdding({ horizon: "short", parentId: "" })}>
              <Icon name="plus" size={22} />
            </button>
          }
          banner={banner}
          memory="goals"
          flush
        >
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
        </PageShell>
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
      <EmptyState headline="No goals yet" body="Set your short, medium, and long term goals with an agent or add one here." status={false}>
        <div className="grid gap-2 mt-3">
          <Button size="touch" tone="positive" block onClick={onDiscover} disabled={agentsCount === 0}>
            Discover Goals
          </Button>
          <Button size="touch" tone="paper" block onClick={onAdd}>
            Add a Goal
          </Button>
        </div>
      </EmptyState>
    );
  }
  return (
    <>
      {suggested.length > 0 && (
        <RowGroup title="Suggested">
          {suggested.map((g) => (
            <SimpleRow key={g.id} title={g.title} preview={`${HORIZON_LABEL[g.horizon]} · Tap to adopt or dismiss`} onClick={() => onSelect(g.id)} />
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
                <SimpleRow key={g.id} title={g.title} meta={health.label} preview={goalRowPreview(g, allGoals, health.label)} onClick={() => onSelect(g.id)} />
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
    <PageShell left={back} title={goal.title} sub={`${HORIZON_LABEL[goal.horizon]} · ${health.label}`} banner={banner}>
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
        <GoalNotes goal={goal} />
        {goal.lead_habit && week && <GoalHabitCard label={goal.lead_habit.label} week={week} onToggleHabit={onToggleHabit} touch />}
        {showChildren && (
          <GoalChildrenCard
            items={subtree.descendants}
            allGoals={goals}
            summaryLabel={summaryLabel}
            now={now}
            onAddChild={() => onAddChild(goal)}
            onSelectGoal={onSelectGoal}
            touch
          />
        )}
        <GoalProgressCard entries={goal.entries} now={now} onLogProgress={onLogProgress} touch />
        <PhoneGoalFooter status={goal.status} onAchieve={onAchieve} onDelete={onDelete} />
      </div>
    </PageShell>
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

  const { parentChoices } = buildOptionLabels(goals, [], undefined, horizon, "");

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
    <PhoneSheet
      label="New goal"
      title="New goal"
      onClose={onClose}
      primary={{ label: busy ? "Saving…" : "Add Goal", tone: "positive", disabled: busy || !title.trim(), onClick: () => void submit() }}
    >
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
    </PhoneSheet>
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
    <PhoneSheet
      label="Discover goals"
      title="Discover goals"
      sub="Choose which agent to map your goals with."
      busy={busy}
      onClose={onClose}
      primary={{ label: busy ? "Starting…" : "Start Discovery", tone: "positive", disabled: busy || !picked, onClick: () => void submit() }}
    >
      <div className="loki-phone-chips flex gap-2 overflow-x-auto">
        {agents.map((a) => (
          <Chip key={a.id} touch active={picked === a.id} onClick={() => setPicked(a.id)}>
            {a.name}
          </Chip>
        ))}
      </div>
    </PhoneSheet>
  );
}
