import { describe, expect, test } from "bun:test";
import { DEFAULT_MODE, modeOf } from "../core/chat-links.ts";
import { engineSwitchRefused } from "../daemon/engine.ts";
import type { ChatEngine } from "../daemon/kernel/index.ts";

const onFake: ChatEngine = { kind: "acp", agent: "fake", model: "default", session_id: null };

describe("a chat's engine rules (plan 052)", () => {
  test("a chat's mode is the one stored for it, or the default when that is not a mode", () => {
    expect(modeOf("strict")).toBe("strict");
    expect(modeOf("acceptEdits")).toBe("acceptEdits");
    expect(modeOf(undefined)).toBe(DEFAULT_MODE);
    expect(modeOf(null)).toBe(DEFAULT_MODE);
    expect(modeOf("plan")).toBe(DEFAULT_MODE);
  });

  test("an idle eligible chat switches harnesses freely; busy or ineligible chats refuse cross-harness moves while keeping same-harness changes open", () => {
    for (const [current, wanted] of [
      [null, "fake"],
      [onFake, null],
      [onFake, "other"],
    ] as const) {
      expect(engineSwitchRefused(current, wanted, { busy: false })).toBeNull();
      expect(engineSwitchRefused(current, wanted, { busy: true })).toMatch(/stop the turn or answer the prompt/i);
      expect(engineSwitchRefused(current, wanted, { busy: false, ineligible: true })).toMatch(/cannot switch harnesses/i);
    }
    expect(engineSwitchRefused(null, null, { busy: true })).toBeNull();
    expect(engineSwitchRefused(onFake, "fake", { busy: true })).toBeNull();
    expect(engineSwitchRefused(null, null, { busy: false, ineligible: true })).toBeNull();
    expect(engineSwitchRefused(onFake, "fake", { busy: false, ineligible: true })).toBeNull();
  });
});
