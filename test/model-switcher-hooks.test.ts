import { afterEach, describe, expect, test, vi } from "bun:test";
import type { ModelEntry } from "../core/models.ts";
import type { AttentionItem } from "../core/attention/model.ts";

const react = vi.hoisted(() => ({
  slots: [] as unknown[],
  at: 0,
  cleanups: [] as Array<() => void>,
  effects: [] as Array<() => unknown>,
  runEffects: () => {
    for (const cleanup of react.cleanups.splice(0)) cleanup();
    for (const fn of react.effects.splice(0)) {
      const cleanup = fn();
      if (typeof cleanup === "function") react.cleanups.push(cleanup as () => void);
    }
  },
  reset: () => {
    for (const cleanup of react.cleanups.splice(0)) cleanup();
    react.effects = [];
    react.slots = [];
    react.at = 0;
  },
}));

vi.mock("react", () => ({
  useState: (init: unknown) => {
    const k = react.at++;
    if (!(k in react.slots)) react.slots[k] = typeof init === "function" ? (init as () => unknown)() : init;
    const set = (v: unknown) => {
      react.slots[k] = typeof v === "function" ? (v as (p: unknown) => unknown)(react.slots[k]) : v;
    };
    return [react.slots[k], set];
  },
  useRef: (init: unknown) => {
    const k = react.at++;
    if (!(k in react.slots)) react.slots[k] = { current: init };
    return react.slots[k];
  },
  useMemo: (fn: () => unknown) => fn(),
  useCallback: <T>(fn: T) => fn,
  useEffectEvent: <T>(fn: T) => fn,
  useEffect: (fn: () => unknown) => {
    react.effects.push(fn);
  },
  useSyncExternalStore: (_sub: unknown, getSnapshot: () => unknown) => getSnapshot(),
}));

import { useModelList } from "../app/src/shell/use-model-list.ts";
import { useDeckKeys } from "../app/src/workspace/use-deck-keys.ts";
import { useShareModels, useSharedModels } from "../app/src/shell/command-center.ts";
import { runAction } from "../app/src/shell/keymap.ts";
import { outsideItem } from "./fixtures/outside-item.ts";

function renderHook<T>(hook: () => T): T {
  react.at = 0;
  const out = hook();
  react.runEffects();
  return out;
}

describe("model switcher hooks", () => {
  afterEach(() => {
    react.reset();
  });

  test("useModelList resets loading state when listModels rejects so retries succeed", async () => {
    const entries: ModelEntry[] = [{ id: "gpt-5", handle: "openai/gpt-5", label: "GPT-5" }];
    let attempt = 0;
    const listModels = () => {
      attempt++;
      return attempt === 1 ? Promise.reject(new Error("daemon disconnected")) : Promise.resolve(entries);
    };
    const useList = () => useModelList({ open: true, version: "1", listModels });

    renderHook(useList).load();
    await Promise.resolve();
    await Promise.resolve();
    expect(renderHook(useList).list).toBeNull();

    renderHook(useList).load();
    await Promise.resolve();
    await Promise.resolve();
    expect(renderHook(useList).list).toEqual(entries);
    expect(attempt).toBe(2);
  });

  test("useModelList reloads automatically when version changes or forget is called after initial load", async () => {
    const first: ModelEntry[] = [{ id: "m1", handle: "acp:opencode/default", label: "OpenCode" }];
    const second: ModelEntry[] = [...first, { id: "m2", handle: "acp:opencode/anthropic/claude", label: "OpenCode · Claude" }];
    const third: ModelEntry[] = [...second, { id: "m3", handle: "acp:opencode/openai/gpt", label: "OpenCode · GPT" }];
    let calls = 0;
    let version = "1:0";
    const listModels = () => {
      calls++;
      return Promise.resolve(calls === 1 ? first : calls === 2 ? second : third);
    };
    const useList = () => useModelList({ open: true, version, listModels });

    renderHook(useList).load();
    await Promise.resolve();
    await Promise.resolve();
    expect(renderHook(useList).list).toEqual(first);
    expect(calls).toBe(1);

    version = "1:1";
    renderHook(useList);
    await Promise.resolve();
    await Promise.resolve();
    expect(renderHook(useList).list).toEqual(second);
    expect(calls).toBe(2);

    renderHook(useList).forget();
    renderHook(useList);
    await Promise.resolve();
    await Promise.resolve();
    expect(renderHook(useList).list).toEqual(third);
    expect(calls).toBe(3);
  });

  test("useShareModels unregisters hidden panes when switched to null", () => {
    const pickA = vi.fn();
    const pickB = vi.fn();
    let arg: Parameters<typeof useShareModels>[0] = null;
    const useShare = () => {
      useShareModels(arg);
      return useSharedModels();
    };
    const mount = (next: Parameters<typeof useShareModels>[0]) => {
      arg = next;
      renderHook(useShare);
      return renderHook(useSharedModels);
    };

    expect(mount({ entries: [], current: "a/1", currentEffort: null, busy: false, usual: [], agentName: "A", pick: pickA })?.current).toBe("a/1");
    expect(mount(null)).toBeNull();
    expect(mount({ entries: [], current: "b/1", currentEffort: null, busy: false, usual: [], agentName: "B", pick: pickB })?.current).toBe("b/1");
  });

  test("useDeckKeys runs onModel on flow.model only for chat items, never outside items", () => {
    let opened = 0;
    const chatItem = { id: "c1", agent_id: "a1", agent_name: "Ada", status: "approval" } as unknown as AttentionItem;
    let currentItem: AttentionItem | undefined;
    const useKeys = () => {
      useDeckKeys({
        typing: false,
        current: currentItem,
        decided: [],
        replyRef: { current: null },
        read: () => {},
        later: () => {},
        archive: () => {},
        label: () => {},
        approve: () => {},
        undo: () => {},
        onOpenChat: () => {},
        onModel: () => {
          opened++;
        },
        onClose: () => {},
      });
    };

    currentItem = outsideItem("Inbox thread");
    renderHook(useKeys);
    expect(runAction("flow.model")).toBe(true);
    expect(opened).toBe(0);

    currentItem = chatItem;
    renderHook(useKeys);
    expect(runAction("flow.model")).toBe(true);
    expect(opened).toBe(1);
  });
});
