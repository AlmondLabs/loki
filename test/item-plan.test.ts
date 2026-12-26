import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { foldSteps } from "../core/attention/thread.ts";
import { leanPage, type TranscriptRow } from "../core/attention/transcript.ts";
import { planItems } from "../core/harness.ts";
import { Work } from "../app/src/item/work.tsx";
import { AgentPlan } from "../app/src/item/agent-plan.tsx";

const PLAN = "[x] read the signups table\n[~] group them by week\n[ ] draw the chart";
const planRows = (text = PLAN): TranscriptRow[] =>
  foldSteps([
    { kind: "call", name: "plan", args: {}, id: "plan-t1", at: "2026-11-12T09:00:00.000Z" },
    { kind: "result", id: "plan-t1", output: [{ type: "text", text }], failed: false },
  ]);

describe("the plan's entries", () => {
  test("are read from the plan step's text, each with its status", () => {
    expect(planItems(PLAN)).toEqual([
      { content: "read the signups table", status: "completed" },
      { content: "group them by week", status: "in_progress" },
      { content: "draw the chart", status: "pending" },
    ]);
  });

  test("a tool that is only named plan keeps its output as written", () => {
    expect(planItems("wrote plan.md")).toBeNull();
    expect(planRows("wrote plan.md")[0].tool?.plan).toBeUndefined();
  });

  test("ride the row, and a lean history page keeps them though it drops the output", () => {
    const [row] = planRows();
    expect(row.tool?.plan).toHaveLength(3);
    const [lean] = leanPage([row], 0);
    expect(lean.tool?.output).toBeUndefined();
    expect(lean.tool?.plan).toHaveLength(3);
  });

  test("update_steps, TodoWrite and update_plan parse plans from their input, including skipped and failed statuses", () => {
    const updateSteps = foldSteps([
      {
        kind: "call",
        name: "Run update_steps",
        tool_name: "update_steps",
        args: {
          steps: [
            { title: "Verify PR #2575", status: "done" },
            { title: "Deploy hotfix", status: "in_progress" },
            { title: "Check logs", status: "skipped" },
            { title: "Run smoke", status: "failed" },
            { title: "Promote to prod", status: "pending" },
          ],
        },
        id: "u1",
        at: "2026-12-07T09:00:00.000Z",
      },
      { kind: "result", id: "u1", output: [{ type: "text", text: "done" }], failed: false },
    ]);
    expect(updateSteps[0].tool?.acp_tool).toBe("update_steps");
    expect(updateSteps[0].tool?.plan).toEqual([
      { content: "Verify PR #2575", status: "completed" },
      { content: "Deploy hotfix", status: "in_progress" },
      { content: "Check logs", status: "skipped" },
      { content: "Run smoke", status: "failed" },
      { content: "Promote to prod", status: "pending" },
    ]);
    const [lean] = leanPage(updateSteps, 0);
    expect(lean.tool?.acp_tool).toBe("update_steps");
    expect(lean.tool?.plan).toHaveLength(5);

    const legacyTitle = foldSteps([
      { kind: "call", name: "Run update_steps", args: { steps: [{ title: "Step 1", status: "done" }] }, id: "u2", at: null },
      { kind: "result", id: "u2", output: [{ type: "text", text: "done" }], failed: false },
    ]);
    expect(legacyTitle[0].tool?.plan).toEqual([{ content: "Step 1", status: "completed" }]);

    const todoWrite = foldSteps([
      { kind: "call", name: "TodoWrite", args: { todos: [{ content: "Write tests", status: "in_progress" }] }, id: "t1", at: null },
      { kind: "result", id: "t1", output: "ok", failed: false },
    ]);
    expect(todoWrite[0].tool?.plan).toEqual([{ content: "Write tests", status: "in_progress" }]);

    const updatePlan = foldSteps([
      { kind: "call", name: "UpdatePlan", args: { plan: [{ step: "Ship it", status: "pending" }] }, id: "p1", at: null },
      { kind: "result", id: "p1", output: "ok", failed: false },
    ]);
    expect(updatePlan[0].tool?.plan).toEqual([{ content: "Ship it", status: "pending" }]);
  });

  test("a failed plan call drops the plan and surfaces as a failed step", () => {
    const failed = foldSteps([
      { kind: "call", name: "Run update_steps", tool_name: "update_steps", args: { steps: [{ title: "Step 1", status: "done" }] }, id: "u3", at: null },
      { kind: "result", id: "u3", output: [{ type: "text", text: "validation error" }], failed: true },
    ]);
    expect(failed[0].tool?.plan).toBeUndefined();
    expect(failed[0].tool?.failed).toBe(true);
    const out = renderToStaticMarkup(createElement(Work, { rows: failed, running: false, arrived: false }));
    expect(out).not.toContain("data-plan");
    expect(out).toContain("1 failed");
  });
});

describe("Work with a plan", () => {
  test("draws the Plan with how far it is, and no plan step in the list", () => {
    const out = renderToStaticMarkup(createElement(Work, { rows: planRows(), running: false, arrived: false }));
    expect(out).toContain("data-plan");
    expect(out).toContain("1 of 3 done");
    expect(out).not.toMatch(/worked|1 tool/i);
  });

  test("renders skipped and failed items in the Plan card for update_steps", () => {
    const rows = foldSteps([
      {
        kind: "call",
        name: "Run update_steps",
        tool_name: "update_steps",
        args: {
          steps: [
            { title: "Done step", status: "done" },
            { title: "Skipped step", status: "skipped" },
            { title: "Failed step", status: "failed" },
          ],
        },
        id: "u4",
        at: null,
      },
      { kind: "result", id: "u4", output: "done", failed: false },
    ]);
    const out = renderToStaticMarkup(createElement(Work, { rows, running: false, arrived: false }));
    expect(out).toContain("data-plan");
    expect(out).toContain("1 of 3 done");
    expect(out).not.toMatch(/worked|1 tool/i);

    const openPlan = renderToStaticMarkup(createElement(AgentPlan, { items: rows[0].tool?.plan ?? [], defaultOpen: true }));
    expect(openPlan).toContain('data-status="skipped"');
    expect(openPlan).toContain('data-status="failed"');
    expect(openPlan).toContain("Skipped step");
    expect(openPlan).toContain("Failed step");
  });

  test("a newer plan replaces the one before", () => {
    const older = planRows("[ ] read the signups table")[0];
    const newer = planRows("[x] read the signups table\n[x] draw the chart")[0];
    const out = renderToStaticMarkup(createElement(Work, { rows: [older, newer], running: false, arrived: false }));
    expect(out).toContain("2 of 2 done");
    expect(out).not.toContain("0 of 1 done");
  });

  test("a plan the stretch before already drew, unchanged, folds to one line", () => {
    const out = renderToStaticMarkup(createElement(Work, { rows: planRows(), running: false, arrived: false, planAsBefore: true }));
    expect(out).toContain('data-plan="as-before"');
    expect(out).toContain("plan as before · 1 of 3 done");
    expect(out).not.toContain("Toggle plan");
  });
});
