import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "bun:test";
import { DEFAULT_GOALS_SETTINGS, EMPTY_GOALS_PULSE, type Goal } from "../core/goals.ts";
import { goalRowPreview, viewForGoal } from "../app/src/goals/views.ts";
import type { GoalsModel } from "../app/src/shell/use-goals.ts";

vi.mock("../app/src/ui/dialog.tsx", () => import("./fixtures/inline-dialog.ts"));
vi.mock("../app/src/shell/place-columns.tsx", () => ({
  PlaceColumns: ({ list, detail }: { list: ReactNode; detail: ReactNode }) => createElement("div", null, list, detail),
}));

const { GoalDetail } = await import("../app/src/goals/goal-detail.tsx");
const { GoalEditorSheet, buildOptionLabels } = await import("../app/src/goals/goal-editor-sheet.tsx");
const { PhoneGoalDetail, PhoneGoals, PhoneNewGoalSheet } = await import("../app/src/phone/goals.tsx");

function makeGoal(over: Partial<Goal> = {}): Goal {
  return {
    id: "goal-1",
    title: "Goal",
    horizon: "short",
    status: "active",
    why: null,
    obstacle: null,
    fallback_plan: null,
    parent_id: null,
    agent_id: null,
    target_date: null,
    progress: null,
    next_step: null,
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

function modelWith(goals: Goal[]): GoalsModel {
  const no = () => Promise.resolve(false);
  return {
    snap: { goals, settings: { ...DEFAULT_GOALS_SETTINGS }, pulse: { ...EMPTY_GOALS_PULSE } },
    error: null,
    running: false,
    attentionCount: 0,
    refresh: () => Promise.resolve(),
    create: no,
    update: no,
    remove: no,
    addProgress: no,
    toggleHabit: no,
    setSettings: no,
    runPulse: () => Promise.resolve(null),
    startWork: () => Promise.resolve(null),
    startDiscover: () => Promise.resolve(null),
  };
}

describe("goal hierarchy UI", () => {
  const longGoal = makeGoal({ id: "g-long", title: "Build sustainable business", horizon: "long" });
  const medGoal = makeGoal({ id: "g-med", title: "Reach $10k MRR", horizon: "medium", parent_id: "g-long" });
  const shortGoal = makeGoal({
    id: "g-short",
    title: "Close 3 pilots",
    horizon: "short",
    parent_id: "g-med",
    next_step: "Send 5 founder emails",
  });
  const lonelyLong = makeGoal({ id: "g-lonely", title: "Write a book", horizon: "long" });
  const suggestedGoal = makeGoal({ id: "g-sug", title: "Speak at conf", status: "suggested" });
  const achievedGoal = makeGoal({ id: "g-done", title: "Validate MVP", status: "achieved" });
  const allGoals = [longGoal, medGoal, shortGoal, lonelyLong, suggestedGoal, achievedGoal];
  const agents = [{ id: "ada", name: "Ada" }];

  test("goalRowPreview and viewForGoal reflect hierarchy and status", () => {
    expect(goalRowPreview(longGoal, allGoals, "Moving")).toBe("2 supporting active");
    expect(goalRowPreview(medGoal, allGoals, "Moving")).toBe("For Build sustainable business · 1 supporting active");
    expect(goalRowPreview(shortGoal, allGoals, "Moving")).toBe("For Reach $10k MRR · Send 5 founder emails");
    expect(viewForGoal(longGoal)).toBe("active");
    expect(viewForGoal(suggestedGoal)).toBe("suggested");
    expect(viewForGoal(achievedGoal)).toBe("achieved");
  });

  test("desktop GoalDetail renders ancestor breadcrumbs, multi-level supporting goals, and Add Supporting Goal", () => {
    const shortHtml = renderToStaticMarkup(
      createElement(GoalDetail, {
        goal: shortGoal,
        goals: allGoals,
        agents,
        timezone: "UTC",
        onWork: () => {},
        onEdit: () => {},
        onAddChild: () => {},
        onToggleStatus: () => {},
        onAdopt: () => {},
        onDelete: () => {},
        onLogProgress: () => Promise.resolve(true),
        onToggleHabit: () => {},
        onSelectGoal: () => {},
        onOpenChat: () => {},
      }),
    );
    expect(shortHtml).toContain("Supports");
    expect(shortHtml).toContain("Reach $10k MRR");
    expect(shortHtml).toContain("Build sustainable business");

    const longHtml = renderToStaticMarkup(
      createElement(GoalDetail, {
        goal: longGoal,
        goals: allGoals,
        agents,
        timezone: "UTC",
        onWork: () => {},
        onEdit: () => {},
        onAddChild: () => {},
        onToggleStatus: () => {},
        onAdopt: () => {},
        onDelete: () => {},
        onLogProgress: () => Promise.resolve(true),
        onToggleHabit: () => {},
        onSelectGoal: () => {},
        onOpenChat: () => {},
      }),
    );
    expect(longHtml).toContain("Supporting goals");
    expect(longHtml).toContain("2 supporting active");
    expect(longHtml).toContain("Add Supporting Goal");
    expect(longHtml).toContain('data-depth="2"');
    expect(longHtml).toContain("Close 3 pilots");

    const lonelyHtml = renderToStaticMarkup(
      createElement(GoalDetail, {
        goal: lonelyLong,
        goals: allGoals,
        agents,
        timezone: "UTC",
        onWork: () => {},
        onEdit: () => {},
        onAddChild: () => {},
        onToggleStatus: () => {},
        onAdopt: () => {},
        onDelete: () => {},
        onLogProgress: () => Promise.resolve(true),
        onToggleHabit: () => {},
        onSelectGoal: () => {},
        onOpenChat: () => {},
      }),
    );
    expect(lonelyHtml).toContain("No supporting goals yet");
    expect(lonelyHtml).toContain("Add Supporting Goal");
  });

  test("desktop GoalEditorSheet filters parent choices by horizon and pre-fills initial parent", () => {
    const newMedChoices = buildOptionLabels(allGoals, agents, undefined, "medium", "g-long").parentChoices.map((g) => g.id);
    expect(newMedChoices).toEqual(["g-long", "g-med", "g-lonely"]);

    const editMedChoices = buildOptionLabels(allGoals, agents, medGoal.id, "medium", "g-long").parentChoices.map((g) => g.id);
    expect(editMedChoices).toEqual(["g-long", "g-lonely"]);

    const html = renderToStaticMarkup(
      createElement(GoalEditorSheet, {
        goal: null,
        initialHorizon: "medium",
        initialParentId: "g-long",
        goals: allGoals,
        agents,
        onSave: () => Promise.resolve(true),
        onClose: () => {},
      }),
    );
    expect(html).toContain("Long-term · Build sustainable business");

    const editMedHtml = renderToStaticMarkup(
      createElement(GoalEditorSheet, {
        goal: medGoal,
        goals: allGoals,
        agents,
        onSave: () => Promise.resolve(true),
        onClose: () => {},
      }),
    );
    expect(editMedHtml).toContain("Long-term · Build sustainable business");
    expect(editMedHtml).not.toContain("Short-term · Close 3 pilots");
    expect(editMedHtml).not.toContain("Medium-term · Reach $10k MRR");
    expect(editMedHtml).not.toContain("grid-cols-3");
    const longTitleHtml = renderToStaticMarkup(
      createElement(GoalEditorSheet, {
        goal: { ...shortGoal, parent_id: medGoal.id },
        goals: [{ ...medGoal, title: "Build a concrete FarMart-exit job-search pipeline in December with target role shortlist" }, shortGoal],
        agents,
        onSave: () => Promise.resolve(true),
        onClose: () => {},
      }),
    );
    expect(longTitleHtml).toContain('aria-label="Supports goal"');
    expect(longTitleHtml).toContain("w-full");
    expect(longTitleHtml).toContain("max-w-full");
    expect(longTitleHtml).toContain("min-w-0");
    expect(longTitleHtml).toContain("truncate");
  });

  test("phone Goals views render hierarchy previews, ancestor chips, nested supporting goals, and parent picker", () => {
    const listHtml = renderToStaticMarkup(
      createElement(PhoneGoals, {
        goals: modelWith(allGoals),
        agents,
        banner: null,
        onBack: () => {},
        onOpenChat: () => {},
      }),
    );
    expect(listHtml).toContain("For Reach $10k MRR · Send 5 founder emails");
    expect(listHtml).toContain("2 supporting active");

    const detailHtml = renderToStaticMarkup(
      createElement(PhoneGoalDetail, {
        goal: longGoal,
        goals: allGoals,
        timezone: "UTC",
        now: Date.parse("2026-11-28T12:00:00.000Z"),
        banner: null,
        back: createElement("button", null, "Goals"),
        onWork: () => {},
        onAdopt: () => {},
        onAchieve: () => {},
        onDelete: () => {},
        onLogProgress: () => Promise.resolve(true),
        onToggleHabit: () => {},
        onSelectGoal: () => {},
        onAddChild: () => {},
      }),
    );
    expect(detailHtml).toContain("Supporting goals · 2 supporting active");
    expect(detailHtml).toContain("pl-4");
    expect(detailHtml).toContain("Close 3 pilots");
    expect(detailHtml).toContain("Add Supporting Goal");

    const shortDetailHtml = renderToStaticMarkup(
      createElement(PhoneGoalDetail, {
        goal: shortGoal,
        goals: allGoals,
        timezone: "UTC",
        now: Date.parse("2026-11-28T12:00:00.000Z"),
        banner: null,
        back: createElement("button", null, "Goals"),
        onWork: () => {},
        onAdopt: () => {},
        onAchieve: () => {},
        onDelete: () => {},
        onLogProgress: () => Promise.resolve(true),
        onToggleHabit: () => {},
        onSelectGoal: () => {},
        onAddChild: () => {},
      }),
    );
    expect(shortDetailHtml).toContain("Supports");
    expect(shortDetailHtml).toContain("Reach $10k MRR");
    expect(shortDetailHtml).toContain("Build sustainable business");

    const sheetHtml = renderToStaticMarkup(
      createElement(PhoneNewGoalSheet, {
        goals: allGoals,
        initialHorizon: "medium",
        initialParentId: "g-long",
        onCreate: () => Promise.resolve(true),
        onClose: () => {},
      }),
    );
    expect(sheetHtml).toContain("Supports goal");
    expect(sheetHtml).toContain("None");
    expect(sheetHtml).toContain("Build sustainable business");
    expect(sheetHtml).not.toContain("Close 3 pilots");
  });
});
