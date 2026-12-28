import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GOAL_CHECKIN_CHAT_TITLE } from "../core/goals.ts";
import type { TranscriptRow } from "../core/attention/transcript.ts";
import { GoalPulse } from "../daemon/goal-pulse.ts";
import { GoalsStore } from "../daemon/goals-store.ts";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "loki-goal-pulse-"));
  dirs.push(dir);
  return dir;
};

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function setup(initialNow: string, agentsList: Array<{ id: string; name: string }> = [{ id: "agent-a", name: "Ada" }]) {
  const dir = tempDir();
  let now = new Date(initialNow);
  const store = new GoalsStore(join(dir, "goals.json"), () => now);
  const chatsMap = new Map<string, { agentId: string; title: string; rows: TranscriptRow[] }>();
  const delivered: Array<{ agentId: string; chatId: string; text: string }> = [];

  const pulse = new GoalPulse({
    store,
    agents: () => agentsList,
    chats: {
      list: () =>
        [...chatsMap.entries()].map(([conversationId, c]) => ({
          conversationId,
          agentId: c.agentId,
          archived: false,
          hidden: false,
          lastMessageAt: c.rows.at(-1)?.at ?? null,
        })),
      info: (conversationId) => {
        const c = chatsMap.get(conversationId);
        return c
          ? {
              agentId: c.agentId,
              title: c.title,
              lastMessageAt: c.rows.at(-1)?.at ?? null,
              archived: false,
              model: null,
              reasoningEffort: null,
              mode: "unrestricted",
              labels: [],
              purpose: null,
              hasDraft: false,
              draftText: null,
              cwd: dir,
            }
          : null;
      },
      since: (conversationId) => {
        const rows = chatsMap.get(conversationId)?.rows ?? [];
        return { rows, lines: rows.length };
      },
    },
    createChat: (agentId, _cwd, title) => {
      const conversationId = `chat-${chatsMap.size + 1}`;
      chatsMap.set(conversationId, { agentId, title: title ?? "Untitled", rows: [] });
      return Promise.resolve({ agentId, conversationId });
    },
    deliver: (agentId, chatId, text) => {
      delivered.push({ agentId, chatId, text });
      const entry = chatsMap.get(chatId);
      if (entry) entry.rows.push({ role: "assistant", text: "Check-in message", at: now.toISOString() });
      return Promise.resolve({ outcome: Promise.resolve({ status: "done" as const }) });
    },
    busy: () => Promise.resolve(false),
    defaultCwd: dir,
    now: () => now,
  });

  return {
    store,
    pulse,
    chatsMap,
    delivered,
    setNow: (iso: string) => {
      now = new Date(iso);
    },
  };
}

describe("GoalPulse proactive loop", () => {
  test("respects quiet hours and sends daily focus outside quiet hours", async () => {
    // 2026-11-24 is Tuesday; weekly_day defaults to Monday (1), so Tuesday triggers daily focus.
    const s = setup("2026-11-24T22:00:00.000Z");
    s.store.setSettings({ timezone: "UTC", quiet_start: 21, quiet_end: 8, daily_hour: 9, weekly_day: 1 });
    s.store.create({ title: "Finish proposal", horizon: "short", next_step: "Draft executive summary" });

    expect(await s.pulse.tick()).toBe(false);
    expect(s.delivered).toHaveLength(0);

    s.setNow("2026-11-25T10:00:00.000Z");
    expect(await s.pulse.tick()).toBe(true);
    expect(s.delivered).toHaveLength(1);
    expect(s.delivered[0].text).toContain("Finish proposal");
    expect(s.chatsMap.get(s.delivered[0].chatId)?.title).toBe("[Goal] · Check-ins");
    expect(s.chatsMap.get(s.delivered[0].chatId)?.title).toBe(GOAL_CHECKIN_CHAT_TITLE);
  });

  test("anti-nagging skips automatic follow-up when previous nudge has not been answered", async () => {
    const s = setup("2026-11-24T10:00:00.000Z");
    s.store.setSettings({ timezone: "UTC", quiet_start: 21, quiet_end: 8, daily_hour: 9, weekly_day: 1 });
    s.store.create({ title: "Ship feature", horizon: "short" });

    expect(await s.pulse.tick()).toBe(true);
    expect(s.delivered).toHaveLength(1);

    // Next day (>24h cooldown passed), still unanswered assistant message in chat -> skips!
    s.setNow("2026-11-25T11:00:00.000Z");
    expect(await s.pulse.tick()).toBe(false);
    expect(s.delivered).toHaveLength(1);

    // User replies -> next tick proceeds!
    const chat = s.chatsMap.get(s.delivered[0].chatId);
    chat?.rows.push({ role: "user", text: "On it today", at: "2026-11-25T12:00:00.000Z" });
    s.setNow("2026-11-25T13:00:00.000Z");
    expect(await s.pulse.tick()).toBe(true);
    expect(s.delivered).toHaveLength(2);
  });

  test("triggers weekly review on weekly_day and supports manual runNow", async () => {
    // 2026-11-23 is Monday
    const s = setup("2026-11-23T10:00:00.000Z");
    s.store.setSettings({ timezone: "UTC", weekly_day: 1, weekly_hour: 9, autonomy: "nudge_only" });
    const g = s.store.create({ title: "Exercise 3x", horizon: "medium" });

    expect(await s.pulse.tick()).toBe(true);
    expect(s.delivered[0].text).toContain("Goal partner weekly review");
    expect(s.delivered[0].text).toContain("2-minute");

    const manual = await s.pulse.runNow({ kind: "goal", goalId: g.id });
    expect(manual.note).toContain("Exercise 3x");
    expect(s.delivered).toHaveLength(2);
    expect(s.delivered[1].text).toContain('Goal check-in for "Exercise 3x"');
  });

  test("moving short-term child keeps long-term parent from triggering a quiet nudge and includes hierarchy in pulse briefs", async () => {
    // 2026-11-01 is Sunday; 2026-11-24 is Tuesday (23 days after longGoal creation, weekly_day is Monday)
    const s = setup("2026-11-01T10:00:00.000Z");
    s.store.setSettings({ timezone: "UTC", quiet_start: 21, quiet_end: 8, daily_hour: 9, weekly_day: 1 });
    const longGoal = s.store.create({ title: "Build sustainable business", horizon: "long", cadence: "monthly" });

    // Create child on Nov 23 (1 day before Nov 24) with weekly cadence so child itself does not need a daily nudge on Nov 24.
    s.setNow("2026-11-23T10:00:00.000Z");
    s.store.create({ title: "Close 3 pilots", horizon: "short", parent_id: longGoal.id, cadence: "weekly" });

    s.setNow("2026-11-24T10:00:00.000Z");
    expect(await s.pulse.tick()).toBe(false);
    expect(s.delivered).toHaveLength(0);

    const weekly = await s.pulse.runNow({ kind: "weekly" });
    expect(weekly.note).toContain("weekly goal review");
    expect(s.delivered).toHaveLength(1);
    expect(s.delivered[0].text).toContain(`Supports: [${longGoal.id}] Build sustainable business`);
    expect(s.delivered[0].text).toContain("Supporting goals: 1 supporting active");
  });

  test("routes daily and weekly check-ins to each goal's owner agent and delivers across all due agents", async () => {
    const s = setup("2026-11-24T10:00:00.000Z", [
      { id: "optimus", name: "Optimus" },
      { id: "ira", name: "Ira" },
    ]);
    s.store.setSettings({ timezone: "UTC", quiet_start: 21, quiet_end: 8, daily_hour: 9, weekly_day: 1 });
    s.store.create({ title: "Ira goal", horizon: "short", agent_id: "ira" });

    // Only Ira owns a goal -> manual daily, scheduled daily, and weekly review all go to Ira (never Optimus).
    const manualDaily = await s.pulse.runNow({ kind: "daily" });
    expect(manualDaily.agent_id).toBe("ira");
    expect(s.delivered).toHaveLength(1);
    expect(s.delivered[0].agentId).toBe("ira");
    expect(s.chatsMap.get(s.delivered[0].chatId)?.title).toBe("[Goal] · Check-ins");

    const manualWeekly = await s.pulse.runNow({ kind: "weekly" });
    expect(manualWeekly.agent_id).toBe("ira");
    expect(s.delivered).toHaveLength(2);
    expect(s.delivered[1].agentId).toBe("ira");

    // Add a goal owned by Optimus and advance to next day + user reply on Ira's chat -> scheduled tick notifies both.
    const iraChat = s.chatsMap.get(s.delivered[0].chatId);
    iraChat?.rows.push({ role: "user", text: "On it", at: "2026-11-24T12:00:00.000Z" });
    s.store.create({ title: "Optimus goal", horizon: "short", agent_id: "optimus" });

    s.setNow("2026-11-25T10:00:00.000Z");
    expect(await s.pulse.tick()).toBe(true);
    const tickDeliveries = s.delivered.slice(2);
    expect(tickDeliveries).toHaveLength(2);
    expect(tickDeliveries.map((d) => d.agentId).sort()).toEqual(["ira", "optimus"]);
    expect(tickDeliveries.find((d) => d.agentId === "ira")?.text).toContain("Ira goal");
    expect(tickDeliveries.find((d) => d.agentId === "optimus")?.text).toContain("Optimus goal");

    // Weekly scheduled tick on Monday routes each agent's own goals to that agent.
    iraChat?.rows.push({ role: "user", text: "Done", at: "2026-11-25T12:00:00.000Z" });
    const optChat = s.chatsMap.get(tickDeliveries.find((d) => d.agentId === "optimus")?.chatId ?? "");
    optChat?.rows.push({ role: "user", text: "Done", at: "2026-11-25T12:00:00.000Z" });
    s.setNow("2026-11-30T10:00:00.000Z");
    expect(await s.pulse.tick()).toBe(true);
    const weeklyDeliveries = s.delivered.slice(4);
    expect(weeklyDeliveries).toHaveLength(2);
    expect(weeklyDeliveries.find((d) => d.agentId === "ira")?.text).toContain("Ira goal");
    expect(weeklyDeliveries.find((d) => d.agentId === "ira")?.text).not.toContain("Optimus goal");
    expect(weeklyDeliveries.find((d) => d.agentId === "optimus")?.text).toContain("Optimus goal");
    expect(weeklyDeliveries.find((d) => d.agentId === "optimus")?.text).not.toContain("Ira goal");
  });

  test("records daily and weekly pulse state even when deliver resolves to null so ticks do not retry every 5 minutes", async () => {
    const dir = tempDir();
    let now = new Date("2026-11-24T10:00:00.000Z"); // Tuesday
    const store = new GoalsStore(join(dir, "goals.json"), () => now);
    store.setSettings({ timezone: "UTC", quiet_start: 21, quiet_end: 8, daily_hour: 9, weekly_day: 1, weekly_hour: 9 });
    const goal = store.create({ title: "Daily ACP goal", horizon: "short", cadence: "daily" });
    const delivered: string[] = [];

    const pulse = new GoalPulse({
      store,
      agents: () => [{ id: "agent-a", name: "Ada" }],
      chats: {
        list: () => [],
        info: () => null,
        since: () => ({ rows: [], lines: 0 }),
      },
      createChat: (agentId) => Promise.resolve({ agentId, conversationId: "acp-chat-1" }),
      deliver: (_agentId, _chatId, text) => {
        delivered.push(text);
        return Promise.resolve(null);
      },
      busy: () => Promise.resolve(false),
      defaultCwd: dir,
      now: () => now,
    });

    // Daily tick records both goal.last_nudged_at and pulse.last_daily_check_at.
    expect(await pulse.tick()).toBe(true);
    expect(delivered).toHaveLength(1);
    expect(store.snapshot().goals.find((g) => g.id === goal.id)?.last_nudged_at).toBe("2026-11-24T10:00:00.000Z");
    expect(store.snapshot().pulse.last_daily_check_at).toBe("2026-11-24T10:00:00.000Z");

    // 5 minutes later: must not re-deliver.
    now = new Date("2026-11-24T10:05:00.000Z");
    expect(await pulse.tick()).toBe(false);
    expect(delivered).toHaveLength(1);

    // Weekly tick on Monday records pulse.last_weekly_review_at (daily already checked today so 10:05 only tests weekly idempotency).
    now = new Date("2026-11-30T10:00:00.000Z");
    store.recordPulse({ last_daily_check_at: "2026-11-30T09:00:00.000Z" });
    expect(await pulse.tick()).toBe(true);
    expect(delivered).toHaveLength(2);
    expect(store.snapshot().pulse.last_weekly_review_at).toBe("2026-11-30T10:00:00.000Z");

    // 5 minutes later: must not re-deliver.
    now = new Date("2026-11-30T10:05:00.000Z");
    expect(await pulse.tick()).toBe(false);
    expect(delivered).toHaveLength(2);
  });
});
