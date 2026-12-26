import { describe, expect, test } from "bun:test";
import {
  DEFAULT_GOALS_SETTINGS,
  GOAL_CHECKIN_CHAT_TITLE,
  GOAL_DISCOVERY_CHAT_TITLE,
  attentionGoalsCount,
  childHorizonFor,
  defaultCadenceFor,
  goalAncestors,
  goalChatTitle,
  goalDescendants,
  goalDiscoveryBrief,
  goalHealth,
  goalNeedsNudge,
  goalPulseBrief,
  goalSubtreeSummary,
  goalWorkBrief,
  isGoalChatTitle,
  isInQuietHours,
  isoDateInZone,
  isoWeekKey,
  supportingGoalsSummaryLabel,
  weeklyHabitProgress,
  type Goal,
} from "../core/goals.ts";

function makeGoal(over: Partial<Goal> = {}): Goal {
  return {
    id: "goal-1",
    title: "Ship v1",
    horizon: "short",
    status: "active",
    why: "Get 10 early users",
    obstacle: "Urgent inbox threads",
    fallback_plan: "Block 9-10:30 AM before checking Slack",
    parent_id: null,
    agent_id: null,
    target_date: null,
    progress: null,
    next_step: "Send invite to 3 testers",
    lead_habit: null,
    cadence: "daily",
    chat_id: null,
    entries: [],
    last_touched_at: "2026-11-28T09:00:00.000Z",
    last_nudged_at: null,
    created_at: "2026-11-20T09:00:00.000Z",
    updated_at: "2026-11-28T09:00:00.000Z",
    ...over,
  };
}

describe("core/goals: health, quiet hours, and cadences", () => {
  const NOW = Date.parse("2026-11-28T12:00:00.000Z");

  test("defaultCadenceFor matches horizon", () => {
    expect(defaultCadenceFor("short")).toBe("daily");
    expect(defaultCadenceFor("medium")).toBe("weekly");
    expect(defaultCadenceFor("long")).toBe("monthly");
  });

  test("goalHealth distinguishes moving, quiet, and at_risk calmly across horizons", () => {
    expect(goalHealth(makeGoal({ horizon: "short", last_touched_at: "2026-11-28T08:00:00.000Z" }), NOW).state).toBe("moving");
    expect(goalHealth(makeGoal({ horizon: "short", last_touched_at: "2026-11-25T08:00:00.000Z" }), NOW)).toMatchObject({
      state: "quiet",
      label: "Quiet for 3d",
    });
    expect(goalHealth(makeGoal({ horizon: "medium", last_touched_at: "2026-11-23T08:00:00.000Z" }), NOW).state).toBe("moving");
    expect(goalHealth(makeGoal({ horizon: "medium", last_touched_at: "2026-11-18T08:00:00.000Z" }), NOW).state).toBe("quiet");
    expect(goalHealth(makeGoal({ target_date: "2026-11-27" }), NOW)).toMatchObject({ state: "at_risk", label: "Target passed" });
    expect(goalHealth(makeGoal({ target_date: "2026-11-29", last_touched_at: "2026-11-26T08:00:00.000Z" }), NOW)).toMatchObject({
      state: "at_risk",
      label: "Due soon",
    });
    expect(goalHealth(makeGoal({ status: "suggested" }), NOW).state).toBe("suggested");
  });

  test("attentionGoalsCount counts suggested goals plus quiet or at_risk active goals", () => {
    const goals = [
      makeGoal({ id: "g1", status: "active", last_touched_at: "2026-11-28T09:00:00.000Z" }),
      makeGoal({ id: "g2", status: "active", last_touched_at: "2026-11-24T09:00:00.000Z" }),
      makeGoal({ id: "g3", status: "suggested" }),
      makeGoal({ id: "g4", status: "achieved" }),
    ];
    expect(attentionGoalsCount(goals, NOW)).toBe(2);
  });

  test("weeklyHabitProgress counts check-ins in the Monday-Sunday window", () => {
    const now = new Date("2026-11-28T10:00:00.000Z");
    const progress = weeklyHabitProgress({ label: "Deep work", per_week: 4, checkins: ["2026-11-20", "2026-11-23", "2026-11-25", "2026-11-28"] }, now, "UTC");
    expect(progress.done).toBe(3);
    expect(progress.target).toBe(4);
    expect(progress.days).toHaveLength(7);
    expect(progress.days[0]).toMatchObject({ day: "2026-11-23", label: "M", done: true });
    expect(progress.days[5]).toMatchObject({ day: "2026-11-28", label: "S", done: true, today: true });
  });

  test("isInQuietHours handles overnight wraparound and same-day ranges", () => {
    const settings = { quiet_start: 21, quiet_end: 8, timezone: "UTC" };
    expect(isInQuietHours(new Date("2026-11-28T22:00:00.000Z"), settings)).toBe(true);
    expect(isInQuietHours(new Date("2026-11-28T07:00:00.000Z"), settings)).toBe(true);
    expect(isInQuietHours(new Date("2026-11-28T10:00:00.000Z"), settings)).toBe(false);
    expect(isInQuietHours(new Date("2026-11-28T14:00:00.000Z"), { quiet_start: 13, quiet_end: 15, timezone: "UTC" })).toBe(true);
  });

  test("goalNeedsNudge enforces enabled, off cadence, and cooldown", () => {
    const now = new Date("2026-11-28T10:00:00.000Z");
    const g = makeGoal({ last_nudged_at: "2026-11-28T02:00:00.000Z" });
    expect(goalNeedsNudge(g, DEFAULT_GOALS_SETTINGS, now)).toBe(false);
    expect(goalNeedsNudge(makeGoal({ last_nudged_at: "2026-11-27T08:00:00.000Z" }), DEFAULT_GOALS_SETTINGS, now)).toBe(true);
    expect(goalNeedsNudge(makeGoal({ cadence: "off" }), DEFAULT_GOALS_SETTINGS, now)).toBe(false);
    expect(goalNeedsNudge(makeGoal(), { ...DEFAULT_GOALS_SETTINGS, enabled: false }, now)).toBe(false);
  });

  test("isoDateInZone and isoWeekKey format reliably", () => {
    const d = new Date("2026-11-28T20:00:00.000Z");
    expect(isoDateInZone(d, "Asia/Kolkata")).toBe("2026-11-29");
    expect(isoWeekKey(new Date("2026-11-23T12:00:00.000Z"), "UTC")).toBe(isoWeekKey(new Date("2026-11-28T12:00:00.000Z"), "UTC"));
  });

  test("prompt builders include WOOP, WIP cap, and autonomy guidance", () => {
    const g = makeGoal();
    expect(goalDiscoveryBrief([g], "Ada")).toContain("Ada");
    expect(goalDiscoveryBrief([g], "Ada")).toContain("At most 3");
    expect(goalWorkBrief(g, null)).toContain("Block 9-10:30 AM");
    expect(goalPulseBrief({ kind: "weekly", goals: [g], allGoals: [g], autonomy: "prep_and_nudge", now: new Date(NOW) })).toContain("Wins first");
    expect(goalPulseBrief({ kind: "daily", goals: [g], allGoals: [g], autonomy: "nudge_only", now: new Date(NOW) })).toContain("2-minute");
  });

  test("goal hierarchy helpers walk ancestors, sort descendants, summarize subtrees, and roll up health", () => {
    expect(childHorizonFor("long")).toBe("medium");
    expect(childHorizonFor("medium")).toBe("short");
    expect(childHorizonFor("short")).toBe("short");

    const longGoal = makeGoal({
      id: "g-long",
      title: "Build sustainable business",
      horizon: "long",
      last_touched_at: "2026-10-01T09:00:00.000Z",
      updated_at: "2026-10-01T09:00:00.000Z",
    });
    const medGoal = makeGoal({
      id: "g-med",
      title: "Reach $10k MRR",
      horizon: "medium",
      parent_id: "g-long",
      last_touched_at: "2026-11-10T09:00:00.000Z",
      updated_at: "2026-11-10T09:00:00.000Z",
    });
    const shortActive = makeGoal({
      id: "g-short-active",
      title: "Close 3 pilots",
      horizon: "short",
      parent_id: "g-med",
      last_touched_at: "2026-11-28T08:00:00.000Z",
      updated_at: "2026-11-28T08:00:00.000Z",
    });
    const shortAchieved = makeGoal({
      id: "g-short-done",
      title: "Ship pricing page",
      horizon: "short",
      status: "achieved",
      parent_id: "g-med",
      last_touched_at: "2026-11-26T08:00:00.000Z",
      updated_at: "2026-11-26T08:00:00.000Z",
    });
    const shortDropped = makeGoal({
      id: "g-short-drop",
      title: "Old experiment",
      horizon: "short",
      status: "dropped",
      parent_id: "g-long",
      last_touched_at: "2026-11-28T10:00:00.000Z",
    });
    const all = [longGoal, medGoal, shortAchieved, shortActive, shortDropped];

    expect(goalAncestors(all, "g-short-active").map((g) => g.id)).toEqual(["g-med", "g-long"]);
    expect(goalDescendants(all, "g-long").map((d) => [d.goal.id, d.depth])).toEqual([
      ["g-med", 1],
      ["g-short-active", 2],
      ["g-short-done", 2],
      ["g-short-drop", 1],
    ]);

    const summary = goalSubtreeSummary("g-long", all);
    expect(summary).toMatchObject({
      total: 3,
      active: 2,
      achieved: 1,
      suggested: 0,
      paused: 0,
      latestTouchedAt: "2026-11-28T08:00:00.000Z",
    });
    expect(supportingGoalsSummaryLabel(summary)).toBe("1 of 3 achieved · 2 active");
    expect(supportingGoalsSummaryLabel({ total: 2, active: 2, achieved: 0, suggested: 1 })).toBe("2 supporting active · 1 suggested");
    expect(supportingGoalsSummaryLabel({ total: 0, active: 0, achieved: 0, suggested: 0 })).toBeNull();

    expect(goalHealth(longGoal, NOW).state).toBe("quiet");
    expect(goalHealth(longGoal, NOW, all).state).toBe("moving");
    expect(attentionGoalsCount(all, NOW)).toBe(0);
    expect(goalNeedsNudge(longGoal, DEFAULT_GOALS_SETTINGS, new Date(NOW), all)).toBe(false);

    expect(goalDiscoveryBrief(all, "Ada")).toContain('(supports "Build sustainable business")');
    expect(goalDiscoveryBrief(all, "Ada")).toContain("parent_id");

    const workShort = goalWorkBrief(shortActive, medGoal, all);
    expect(workShort).toContain('Supports: "Reach $10k MRR" › "Build sustainable business".');
    const workLong = goalWorkBrief(longGoal, null, all);
    expect(workLong).toContain("Supporting goals: 1 of 3 achieved · 2 active");
    const lonelyLong = makeGoal({ id: "g-lonely", title: "Lonely long", horizon: "long" });
    expect(goalWorkBrief(lonelyLong, null, [lonelyLong])).toContain('parent_id: "g-lonely"');

    const pulseWeekly = goalPulseBrief({ kind: "weekly", goals: all, allGoals: all, autonomy: "prep_and_nudge", now: new Date(NOW) });
    expect(pulseWeekly).toContain("Supports: [g-long] Build sustainable business");
    expect(pulseWeekly).toContain("Supporting goals: 1 of 3 achieved · 2 active");
  });

  test("goalChatTitle and prefix helpers format [Goal] titles without double-prefixing", () => {
    expect(GOAL_CHECKIN_CHAT_TITLE).toBe("[Goal] · Check-ins");
    expect(GOAL_DISCOVERY_CHAT_TITLE).toBe("[Goal] · Discovery");
    expect(goalChatTitle("  Ship v1  ")).toBe("[Goal] · Ship v1");
    expect(goalChatTitle("[Goal] · Ship v1")).toBe("[Goal] · Ship v1");
    expect(isGoalChatTitle("[Goal] · Ship v1")).toBe(true);
    expect(isGoalChatTitle(" [Goal] · Check-ins")).toBe(true);
    expect(isGoalChatTitle("Ship v1")).toBe(false);
    expect(isGoalChatTitle(null)).toBe(false);
  });
});
