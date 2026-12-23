import { useState } from "react";
import {
  HORIZON_RANK,
  goalAncestors,
  goalHealth,
  goalSubtreeSummary,
  supportingGoalsSummaryLabel,
  weeklyHabitProgress,
  type Goal,
  type GoalHorizon,
} from "../../../core/goals.ts";
import type { GoalsModel } from "../shell/use-goals";
import { goalHealthTone } from "./views";

export function goalDetailMetrics(goal: Goal, goals: readonly Goal[], timezone: string | null, now: number) {
  const health = goalHealth(goal, now, goals);
  const tone = goalHealthTone(goal, now, goals);
  const ancestors = goalAncestors(goals, goal.id);
  const subtree = goalSubtreeSummary(goal.id, goals);
  const summaryLabel = supportingGoalsSummaryLabel(subtree);
  const showChildren = subtree.descendants.length > 0 || (goal.horizon !== "short" && (goal.status === "active" || goal.status === "paused"));
  const habitWeek = goal.lead_habit ? weeklyHabitProgress(goal.lead_habit, new Date(now), timezone) : null;
  return { health, tone, ancestors, subtree, summaryLabel, showChildren, habitWeek };
}

export function parentForHorizon(goals: readonly Goal[], next: GoalHorizon, currentParentId: string): string {
  if (!currentParentId) return "";
  const parent = goals.find((g) => g.id === currentParentId);
  return parent && HORIZON_RANK[parent.horizon] < HORIZON_RANK[next] ? "" : currentParentId;
}

export function useGoalLaunchers(
  goals: GoalsModel,
  agentsCount: number,
  defaultAgentId: string | null,
  onOpenChat: (agentId: string, conversationId: string, brief?: string | null) => void,
) {
  const [discovering, setDiscovering] = useState(false);

  const handleDiscover = async (agentId: string | null) => {
    const started = await goals.startDiscover(agentId);
    if (started) onOpenChat(started.agent_id, started.conversation_id, started.brief);
  };

  const requestDiscover = () => {
    if (agentsCount > 1) setDiscovering(true);
    else void handleDiscover(defaultAgentId);
  };

  const handleWork = async (goalId: string) => {
    const started = await goals.startWork(goalId);
    if (started) onOpenChat(started.agent_id, started.conversation_id, started.brief);
  };

  return { discovering, setDiscovering, handleDiscover, requestDiscover, handleWork };
}
