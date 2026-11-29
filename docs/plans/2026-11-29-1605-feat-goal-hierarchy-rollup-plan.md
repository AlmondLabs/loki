---
title: Goal hierarchy, rollup, prompt visibility, and phone UI
date: 2026-11-29
status: accepted
---

# Goal hierarchy, rollup, prompt visibility, and phone UI

## Why

Short-, medium-, and long-term goals already supported `parent_id`, but four gaps kept the hierarchy disconnected in practice:

1. **No momentum rollup.** Logging progress, checking off a weekly habit, or achieving a supporting short-term goal did not update its parent goal's activity or record a milestone, so long-term goals appeared quiet even while supporting work moved.
2. **Incomplete tree visibility.** `GoalDetail` showed only direct children (`parent_id === goal.id`), the list rows hid hierarchy context, `GoalEditorSheet` allowed shorter parents than children, and clicking non-active children jumped to the wrong view.
3. **Invisible hierarchy in prompts.** `<goals>`, `goal_list`, `goalDiscoveryBrief`, `goalWorkBrief`, and `goalPulseBrief` omitted `parent_id` links and supporting-goal counts unless an agent inspected fields manually.
4. **Missing hierarchy controls on Phone.** `PhoneGoals` did not show parent/supporting goal links or allow setting `parent_id` when creating a goal.

## What changes

### 1. Core tree helpers, rollup-aware health, and hierarchy-aware prompts (`core/goals.ts`)

- Added `HORIZON_RANK`, `childHorizonFor()`, `goalAncestors()`, `goalDescendants()`, `goalSubtreeSummary()`, and `supportingGoalsSummaryLabel()`.
- Updated `goalHealth()`, `attentionGoalsCount()`, and `goalNeedsNudge()` to accept `allGoals` and factor in newest active/achieved descendant activity (`latestTouchedAt`) so moving supporting goals keep parent goals moving.
- Updated `goalDiscoveryBrief()`, `goalWorkBrief()`, and `goalPulseBrief()` to surface `Supports` chains, supporting-goal counts, and explicit guidance to link horizons with `parent_id`.

### 2. Store ordering validation and ancestor rollup (`daemon/goals-store.ts`)

- Enforced horizon ordering in `validateParent()` (after cycle detection) and prevented shortening a parent's horizon below any existing supporting child.
- Added `touchAncestors()` so creating active child goals, updating/logging progress on children, and checking off weekly habits refresh `last_touched_at` up the ancestor chain.
- Recorded a dated milestone entry (`Achieved supporting goal: "..."`) on an active direct parent when a supporting child becomes `achieved`.

### 3. Daemon prompts, Goal Pulse, Reflection, and mod frame (`daemon/goals.ts`, `daemon/goal-pulse.ts`, `daemon/reflection.ts`, `mod/frames/goals.ts`)

- Updated `goalsSection()` and `goal_list` to show `supports` and `supporting goals` summaries (and prompt for supporting medium/short goals when none are linked).
- Passed `allGoals` to `goalNeedsNudge()` in `GoalPulse` and `goalWorkBrief()` in `mod/frames/goals.ts`, and instructed `reflectionJob` to set `parent_id` when proposing a suggested goal that advances an existing parent.

### 4. Desktop (`⌘3`) and Phone UI (`app/src/goals/`, `app/src/phone/goals.tsx`)

- Updated desktop list previews (`goalRowPreview`) and detail view (`GoalDetail`) with full ancestor breadcrumbs, multi-level supporting goal trees, **Add Supporting Goal**, view-aware navigation (`viewForGoal`), and horizon-filtered `GoalEditorSheet` parent choices.
- Updated `PhoneGoals` (`PhoneGoalsBody`, `PhoneGoalDetail`, `PhoneNewGoalSheet`) with hierarchy-aware previews, tappable ancestor chips, nested supporting goals, **Add Supporting Goal**, and a **Supports goal** selector when creating a goal.

## Verification

- Extended `test/goals-core.test.ts`, `test/goals-store.test.ts`, and `test/goal-pulse.test.ts`, and added `test/goals-hierarchy-ui.test.ts`.
- Ran `bun run format:check`, `bun run lint`, `bun run typecheck`, `bun run test`, `bun run test:node`, `bun run build:app`, `bun run build:mod`, and `bun run smoke`.
