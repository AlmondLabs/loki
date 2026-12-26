import { createElement, useContext } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "bun:test";
import { OpenChatDocument, OpenDocument, type DocumentTarget } from "../app/src/chat/document-context.ts";
import { ChatDocumentScope } from "../app/src/chat/document-scope.tsx";
import { effortsForHandle, shownEffortFor, type ModelEntry } from "../app/src/chat/model-picker.tsx";
import { parentForHorizon } from "../app/src/goals/goal-helpers.ts";
import { reviewEmptyCopy } from "../app/src/learn/learn-list.ts";
import { cardActions } from "../app/src/phone/deck.ts";
import { isGmailCard, needsAccountSignIn } from "../core/attention/model.ts";
import type { Goal } from "../core/goals.ts";
import { outsideItem } from "./fixtures/outside-item.ts";

describe("flow card predicates", () => {
  test("needsAccountSignIn ignores temporarily_failing and allows handoff", () => {
    const mail = outsideItem("Lunch");
    const transient = { ...mail, outside: mail.outside && { ...mail.outside, disconnected: "temporarily_failing" as const } };
    const signIn = { ...mail, outside: mail.outside && { ...mail.outside, disconnected: "sign_in_again" as const } };
    expect(needsAccountSignIn(mail)).toBe(false);
    expect(needsAccountSignIn(transient)).toBe(false);
    expect(needsAccountSignIn(signIn)).toBe(true);
    expect(isGmailCard(mail)).toBe(true);
    expect(isGmailCard({ ...mail, outside: mail.outside && { ...mail.outside, provider: "slack" } })).toBe(false);

    const opts = { typed: false, sending: false, always: false, handoff: true };
    expect(cardActions(transient, opts).find((a) => a.via === "handoff")?.refused).toBeNull();
    expect(cardActions(signIn, opts).find((a) => a.via === "handoff")?.refused).toBe("disconnected");
  });
});

describe("goals helpers", () => {
  test("parentForHorizon clears a parent whose horizon is lower than the child's", () => {
    const shortGoal = { id: "g-short", horizon: "short" } as Goal;
    const longGoal = { id: "g-long", horizon: "long" } as Goal;
    const goals = [shortGoal, longGoal];
    expect(parentForHorizon(goals, "medium", "g-short")).toBe("");
    expect(parentForHorizon(goals, "medium", "g-long")).toBe("g-long");
    expect(parentForHorizon(goals, "short", "")).toBe("");
  });
});

describe("model effort helpers", () => {
  const entries: ModelEntry[] = [
    { id: "m1-only", handle: "openai/gpt-single", label: "Single", reasoning_effort: "medium" },
    { id: "m2-low", handle: "openai/gpt-multi", label: "Multi", reasoning_effort: "low" },
    { id: "m2-high", handle: "openai/gpt-multi", label: "Multi", reasoning_effort: "high" },
  ];

  test("returns empty/null for single-effort models and values for multi-effort models", () => {
    expect(effortsForHandle(entries, "openai/gpt-single")).toEqual([]);
    expect(effortsForHandle(entries, "openai/gpt-multi")).toEqual(["low", "high"]);
    expect(shownEffortFor(entries, "openai/gpt-single", "medium")).toBeNull();
    expect(shownEffortFor(entries, "openai/gpt-multi", "high")).toBe("high");
  });
});

describe("learn reviewEmptyCopy", () => {
  test("returns empty copy for zero cards, done for now, and nothing due", () => {
    const now = 1_000_000;
    expect(reviewEmptyCopy(0, 0, undefined, now)).toEqual({
      title: "Nothing to learn yet",
      body: "Cards are written in the background from conversations that have gone quiet.",
    });
    expect(reviewEmptyCopy(4, 2, now + 3_600_000, now)).toEqual({
      title: "Done for now",
      body: "2 cards this sitting. The next one is due in 1h.",
    });
    expect(reviewEmptyCopy(4, 0, now + 120_000, now)).toEqual({
      title: "Nothing due",
      body: "The next one is due in 2m.",
    });
  });
});

describe("ChatDocumentScope", () => {
  test("binds OpenDocument to the given agentId and conversationId", () => {
    let seen: [string, string, DocumentTarget] | null = null;
    function Probe() {
      const open = useContext(OpenDocument);
      open?.({ path: "README.md", anchor: "top" });
      return createElement("span", null, "ok");
    }
    const html = renderToStaticMarkup(
      createElement(
        OpenChatDocument.Provider,
        {
          value: (agentId, conversationId, target) => {
            seen = [agentId, conversationId, target];
          },
        },
        createElement(ChatDocumentScope, { agentId: "a1", conversationId: "c2", children: createElement(Probe) }),
      ),
    );
    expect(html).toBe("<span>ok</span>");
    expect(seen).toEqual(["a1", "c2", { path: "README.md", anchor: "top" }]);
  });
});
