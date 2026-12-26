import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptRow } from "../core/attention/transcript.ts";
import type { PolicyCapEvent } from "../core/policies.ts";
import { analyzeChatFriction, appendFrictionRecords, formatChatFrictionSignal, FRICTION_LEDGER_FILE, readRecentCapHits } from "../daemon/friction-signals.ts";
import { formatFrictionReport, summarizeFrictionLedger } from "../scripts/friction-report.ts";

const user = (text: string): TranscriptRow => ({ role: "user", text });
const asst = (text: string): TranscriptRow => ({ role: "assistant", text });
const tool = (name: string): TranscriptRow => ({ role: "tool", text: name, tool: { name } });

describe("supervision friction signals", () => {
  test("detects rubber-stamp stops, explicit pushbacks, and high ceremony while ignoring human-auth waits", () => {
    const now = new Date("2026-11-30T12:00:00.000Z");
    const report = analyzeChatFriction(
      "agent-1",
      [
        {
          chatId: "chat-crm",
          title: "[Long] - CRM",
          rows: [
            user("deploy this to dev"),
            asst("Preflight passed. Approve this dev deployment?"),
            user("go ahead"),
            asst("Tests passed. Should I continue to verify?"),
            user("yes"),
            asst("Please sign in to Smartflo in the browser first."),
            user("done"),
            asst("I also checked 4 things and listed what was not touched."),
            user("why do you keep stopping? deslop"),
            ...Array.from({ length: 20 }, () => tool("subagent")),
            ...Array.from({ length: 20 }, () => tool("memory_edit")),
          ],
        },
        {
          chatId: "chat-clean",
          title: "Clean chat",
          rows: [user("<task-notification>ignored</task-notification>"), user("write a unit test for policies"), asst("Added tests and verified all 12 pass.")],
        },
      ],
      (_agentId, chatId) => (chatId === "chat-crm" ? ["execute-after-agreement"] : []),
      now,
    );

    expect(report.total_user_turns).toBe(6);
    expect(report.total_rubber_stamp_stops).toBe(2);
    expect(report.total_explicit_pushbacks).toBe(1);
    expect(report.pushbacks[0]).toMatchObject({ category: "unnecessary_stop", chat_title: "[Long] - CRM" });
    expect(report.high_ceremony_chats).toHaveLength(1);
    expect(report.entries[0]).toMatchObject({
      kind: "chat_stretch",
      chat_id: "chat-crm",
      rubber_stamp_stops: 2,
      explicit_pushbacks: 1,
      subagent_calls: 20,
      memory_edits: 20,
      active_policy_ids: ["execute-after-agreement"],
    });
  });

  test("returns null when a stretch has no friction and formats compact <chat-friction> when friction or cap hits exist", () => {
    const clean = analyzeChatFriction("agent-1", [{ chatId: "c1", title: "Calm", rows: [user("hello"), asst("hi")] }]);
    expect(formatChatFrictionSignal(clean)).toBeNull();

    const noisy = analyzeChatFriction("agent-1", [
      {
        chatId: "c2",
        title: "Noisy",
        rows: [user("start"), asst("Ready to continue?"), user("proceed"), user("stop confirming every step")],
      },
    ]);
    const capHit: PolicyCapEvent = {
      kind: "cap_hit",
      at: "2026-11-30T11:30:00.000Z",
      reason: "situational_cap",
      agent_id: "agent-1",
      chat_id: "c2",
      limit: 6,
      actual: 8,
      ids: ["extra-1", "extra-2"],
    };
    const formatted = formatChatFrictionSignal(noisy, [capHit]);
    expect(formatted).toContain("<chat-friction>");
    expect(formatted).toContain("1 rubber-stamp stops, 1 explicit pushbacks");
    expect(formatted).toContain("situational_cap (8/6): extra-1, extra-2");
  });

  test("appends ledger records, filters cap hits since timestamp, and summarizes via friction-report", () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-friction-ledger-"));
    try {
      const report = analyzeChatFriction(
        "agent-1",
        [{ chatId: "c1", title: "Work", rows: [user("do it"), asst("Ready?"), user("go ahead")] }],
        () => ["be-crisp"],
        new Date("2026-11-30T12:00:00.000Z"),
      );
      const oldCap: PolicyCapEvent = {
        kind: "cap_hit",
        at: "2026-11-29T10:00:00.000Z",
        reason: "always_cap",
        agent_id: "agent-1",
        limit: 10,
        actual: 11,
        ids: ["a", "b"],
      };
      const newCap: PolicyCapEvent = {
        kind: "cap_hit",
        at: "2026-11-30T12:05:00.000Z",
        reason: "situational_cap",
        agent_id: "agent-1",
        chat_id: "c1",
        limit: 6,
        actual: 7,
        ids: ["dropped-rule"],
      };
      appendFrictionRecords(dir, [...report.entries, oldCap, newCap]);

      const recent = readRecentCapHits(dir, "agent-1", "2026-11-30T00:00:00.000Z");
      expect(recent).toEqual([newCap]);

      const raw = readFileSync(join(dir, FRICTION_LEDGER_FILE), "utf8");
      const summary = summarizeFrictionLedger(raw);
      expect(summary.total.stops).toBe(1);
      expect(summary.capHits.always_cap).toBe(1);
      expect(summary.capHits.situational_cap).toBe(1);
      expect(summary.droppedPolicies.get("dropped-rule")).toBe(1);
      const text = formatFrictionReport(summary);
      expect(text).toContain("Most dropped situational policies: dropped-rule (1)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
