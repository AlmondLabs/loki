import { afterEach, describe, expect, test, vi } from "bun:test";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ModelEntry, ModelSelection } from "../core/models.ts";
import { ThemeProvider } from "../app/src/theme.tsx";
import { NewChat, type NewChatProps } from "../app/src/workspace/new-chat.tsx";

const noop = () => {};
const MODELS: ModelEntry[] = [
  { id: "opus-low", handle: "anthropic/claude-opus-5-5", label: "Opus 5.5", is_featured: true, reasoning_effort: "low" },
  { id: "opus-medium", handle: "anthropic/claude-opus-5-5", label: "Opus 5.5", is_featured: true, reasoning_effort: "medium" },
  { id: "sonnet", handle: "anthropic/claude-sonnet-5", label: "Sonnet 5", is_featured: true },
];
const html = (el: ReactElement) => renderToStaticMarkup(createElement(ThemeProvider, null, el));
const props: NewChatProps = {
  agents: [
    { id: "friday", name: "Friday" },
    { id: "atlas", name: "Atlas" },
  ],
  avatar: () => null,
  defaultAgentId: "atlas",
  currentAgentId: "friday",
  currentConversationKey: null,
  folders: {
    recent: () => Promise.resolve({ byAgent: {}, byConversation: {} }),
    complete: () => Promise.resolve([]),
    check: (path) => Promise.resolve({ ok: true, path, branch: null }),
    pick: () => Promise.resolve(null),
  },
  onStart: () => Promise.resolve(),
  onClose: noop,
  focusTick: 0,
};

describe("a new chat", () => {
  test("renders a centered Notion-style stage with breadcrumb header, greeting, and agent/folder pickers in the composer bar", () => {
    const out = html(createElement(NewChat, props));
    expect(out).toMatch(/<h1[^>]*>.*New Chat.*<\/h1>/);
    expect(out).toContain(">Chats</span>");
    expect(out).toContain('aria-label="New chat actions"');
    expect(out).toContain(">How can Atlas help?</h2>");
    expect(out).toContain('data-composer="messages"');
    expect(out).toContain('data-composer-bar=""');
    expect(out).toMatch(/<button[^>]*aria-haspopup="menu"[^>]*>.*<span>Atlas<\/span>/s);
    expect(out).toMatch(/<button[^>]*title="Choose Folder"[^>]*>.*Choose Folder…/s);
    expect(out).toContain('placeholder="Message Atlas"');
    expect(out).not.toContain(">To:</span>");
  });

  test("falls back to the first agent when the one asked for is gone, and says so when there are none", () => {
    expect(html(createElement(NewChat, { ...props, defaultAgentId: "gone" }))).toContain("<span>Friday</span>");
    const none = html(createElement(NewChat, { ...props, agents: [] }));
    expect(none).toContain(">No agents available</h2>");
    expect(none).toContain("<span>No Agents</span>");
    expect(none).toMatch(/<button[^>]*aria-haspopup="menu"[^>]*disabled/);
  });

  test("shows neither empty-thread notice nor loading spinner on initial blank canvas", () => {
    const out = html(createElement(NewChat, props));
    expect(out).not.toContain("nothing here yet");
    expect(out).not.toContain("loading the thread");
  });

  test("renders ModelPill inside the composer end bar with the agent's model and effort, falls back to Model, and hides when no agents exist", () => {
    const withModel = html(
      createElement(NewChat, {
        ...props,
        models: MODELS,
        usualModels: { atlas: [{ handle: "anthropic/claude-opus-5-5", reasoning_effort: "medium" }] },
      }),
    );
    const endBar = withModel.slice(withModel.indexOf('data-composer-end=""'));
    expect(endBar).toContain('data-model-pill=""');
    expect(endBar).toMatch(/data-model-pill-name=""[^>]*>Opus 5\.5<\/span><span data-model-pill-effort=""[^>]*>Medium<\/span>/);

    const fallback = html(createElement(NewChat, { ...props, models: MODELS }));
    expect(fallback).toContain('data-model-pill=""');
    expect(fallback).toMatch(/data-model-pill-name=""[^>]*>Model<\/span>/);

    const none = html(createElement(NewChat, { ...props, agents: [], models: MODELS }));
    expect(none).not.toContain('data-model-pill=""');
  });
});

interface MockElement {
  type: unknown;
  props: Record<string, unknown>;
}

function findElements(node: unknown): MockElement[] {
  if (Array.isArray(node)) return node.flatMap(findElements);
  if (!node || typeof node !== "object" || !("type" in node) || !("props" in node)) return [];
  const el = node as MockElement;
  return [el, ...Object.values(el.props).flatMap(findElements)];
}

describe("new chat model selector interactions", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const fn of cleanups.splice(0).reverse()) fn();
    vi.doUnmock("react");
    vi.resetModules();
  });

  function setupReactHooks() {
    let at = 0;
    const slots: unknown[] = [];
    const effects: Array<() => unknown> = [];
    const hookCleanups: Array<() => void> = [];

    vi.resetModules();
    vi.doMock("react", () => ({
      Fragment: Symbol.for("react.fragment"),
      createElement: (type: unknown, elProps: Record<string, unknown> | null, ...children: ReactNode[]) => ({
        type,
        props: { ...(elProps ?? {}), ...(children.length === 1 ? { children: children[0] } : children.length > 1 ? { children } : {}) },
      }),
      forwardRef: <T>(render: T) => render,
      useState: (init: unknown) => {
        const k = at++;
        if (!(k in slots)) slots[k] = typeof init === "function" ? (init as () => unknown)() : init;
        const set = (v: unknown) => {
          slots[k] = typeof v === "function" ? (v as (prev: unknown) => unknown)(slots[k]) : v;
        };
        return [slots[k], set];
      },
      useRef: (init: unknown) => {
        const k = at++;
        if (!(k in slots)) slots[k] = { current: init };
        return slots[k];
      },
      useMemo: (fn: () => unknown) => fn(),
      useCallback: <T>(fn: T) => fn,
      useEffectEvent: <T>(fn: T) => fn,
      useId: () => "loki-test-id",
      createContext: <T>(value: T) => ({ Provider: ({ children }: { children?: ReactNode }) => children ?? null, _value: value }),
      useContext: <T>(ctx: { _value?: T }) => ctx._value,
      useEffect: (fn: () => unknown) => {
        effects.push(fn);
      },
      useSyncExternalStore: (_sub: unknown, getSnapshot: () => unknown) => getSnapshot(),
    }));

    const runEffects = () => {
      for (const cleanup of hookCleanups.splice(0)) cleanup();
      for (const fn of effects.splice(0)) {
        const res = fn();
        if (typeof res === "function") hookCleanups.push(res as () => void);
      }
    };
    cleanups.push(() => {
      for (const cleanup of hookCleanups.splice(0)) cleanup();
    });

    return {
      render: <T>(fn: () => T): T => {
        at = 0;
        const out = fn();
        runEffects();
        return out;
      },
    };
  }

  test("registers models with Command Center, opens models scope from pill click, updates picked model, and passes it on submit", async () => {
    const react = setupReactHooks();
    const { NewChat: StatefulNewChat } = await import("../app/src/workspace/new-chat.tsx");
    const { Composer } = await import("../app/src/item/composer.tsx");
    const { ModelPill } = await import("../app/src/chat/model-picker.tsx");
    const { takeCommandCenter, useSharedModels } = await import("../app/src/shell/command-center.ts");
    const openedScopes: string[] = [];
    cleanups.push(takeCommandCenter((scope) => openedScopes.push(scope)));

    let loads = 0;
    const starts: Array<{ agentId: string; folder: string; text: string; model?: ModelSelection | null }> = [];
    const chatProps: NewChatProps = {
      ...props,
      models: MODELS,
      onLoadModels: () => {
        loads++;
      },
      usualModels: { atlas: [{ handle: "anthropic/claude-opus-5-5", reasoning_effort: "low" }] },
      onStart: (start) => {
        starts.push(start);
        return Promise.resolve();
      },
    };

    const draw = () => {
      const tree = react.render(() => StatefulNewChat(chatProps));
      const shared = react.render(() => useSharedModels());
      return { tree, shared };
    };

    let view = draw();
    expect(loads).toBe(1);
    expect(view.shared).toMatchObject({ current: "anthropic/claude-opus-5-5", currentEffort: "low", agentName: "Atlas" });

    const pill = findElements(view.tree).find((e) => e.type === ModelPill);
    expect(pill?.props.name).toBe("Opus 5.5");
    (pill?.props.onClick as () => void)();
    expect(loads).toBe(2);
    expect(openedScopes).toEqual(["models"]);

    view.shared?.pick({ id: "sonnet", handle: "anthropic/claude-sonnet-5" });
    view = draw();
    expect(findElements(view.tree).find((e) => e.type === ModelPill)?.props.name).toBe("Sonnet 5");

    const composer = findElements(view.tree).find((e) => e.type === Composer);
    (composer?.props.onChange as (v: string) => void)("Hello Atlas");
    view = draw();
    (findElements(view.tree).find((e) => e.type === Composer)?.props.onSubmit as () => void)();
    expect(starts).toEqual([
      expect.objectContaining({
        agentId: "atlas",
        text: "Hello Atlas",
        model: { id: "sonnet", handle: "anthropic/claude-sonnet-5" },
      }),
    ]);
  });

  test("omits model in onStart when the user keeps the agent's inherited model", async () => {
    const react = setupReactHooks();
    const { NewChat: StatefulNewChat } = await import("../app/src/workspace/new-chat.tsx");
    const { Composer } = await import("../app/src/item/composer.tsx");

    const starts: Array<{ agentId: string; text: string; model?: ModelSelection | null }> = [];
    const chatProps: NewChatProps = {
      ...props,
      models: MODELS,
      onLoadModels: noop,
      defaultModel: () => ({ handle: "anthropic/claude-opus-5-5", reasoning_effort: "medium" }),
      onStart: (start) => {
        starts.push(start);
        return Promise.resolve();
      },
    };

    const draw = () => react.render(() => StatefulNewChat(chatProps));
    let tree = draw();
    (findElements(tree).find((e) => e.type === Composer)?.props.onChange as (v: string) => void)("Use default");
    tree = draw();
    (findElements(tree).find((e) => e.type === Composer)?.props.onSubmit as () => void)();
    expect(starts).toHaveLength(1);
    expect(starts[0].model).toBeUndefined();
  });
});
