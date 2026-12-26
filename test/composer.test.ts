import { describe, expect, test } from "bun:test";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { withRecent, type Harness, type ModelEntry } from "../core/models.ts";
import { Composer } from "../app/src/item/composer.tsx";
import { Conversation } from "../app/src/chat/conversation.tsx";
import { ModelChoices, ModelPill, modelLine, modelLists, modelName, nameInHarness, pickerKey, returnsFocus } from "../app/src/chat/model-picker.tsx";
import { groupModelEntries } from "../app/src/chat/model-picker.tsx";
import { resolve } from "../app/src/shell/keymap.ts";
import { must } from "./fixtures/must.ts";

const MODELS: ModelEntry[] = [
  { id: "opus-low", handle: "anthropic/claude-opus-5-5", label: "Opus 5.5", description: "For complex work", is_featured: true, reasoning_effort: "low" },
  { id: "opus-medium", handle: "anthropic/claude-opus-5-5", label: "Opus 5.5", description: "For complex work", is_featured: true, reasoning_effort: "medium" },
  { id: "opus-high", handle: "anthropic/claude-opus-5-5", label: "Opus 5.5", description: "For complex work", is_featured: true, reasoning_effort: "high" },
  { id: "sonnet", handle: "anthropic/claude-sonnet-5", label: "Sonnet 5", is_featured: true },
  { id: "gpt", handle: "openai/gpt-6", label: "GPT-6" },
  { id: "llama", handle: "ollama/llama-5", label: "ollama/llama-5" },
];
const CURRENT = "anthropic/claude-opus-5-5";

function elements(node: ReactNode): Array<ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const el = node as ReactElement<Record<string, unknown>>;
  return [el, ...elements(el.props.children as ReactNode)];
}
const choice = (tree: ReactNode, id: string) => elements(tree).find((e) => e.props["data-choice"] === id);
const barLabels = (html: string) => {
  const bar = html.slice(html.indexOf('data-composer-bar=""'));
  return [...bar.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);
};

const conversation = (touch: boolean, draft = "", over: { mode?: string; onStop?: () => Promise<string | null>; status?: "idle" | "streaming" } = {}) =>
  renderToStaticMarkup(
    createElement(Conversation, {
      touch,
      view: { rows: [], status: over.status ?? "idle", model: CURRENT, reasoningEffort: "medium", ...(over.mode ? { mode: over.mode } : {}) },
      actions: {
        onSend: () => {},
        onPickModel: async () => {},
        ...(over.mode ? { onPickMode: async () => {} } : {}),
        ...(over.onStop ? { onStop: over.onStop } : {}),
      },
      models: MODELS,
      draft: { value: { text: draft, images: [] }, onChange: () => {} },
    }),
  );

describe("the phone's message box's bottom row", () => {
  test("+, the model pill with its name and effort, then send, inside the one field", () => {
    const html = conversation(true);
    expect(barLabels(html)).toEqual(["Attach Files", "Model: Opus 5.5, medium effort", "Send"]);
    expect(html.indexOf("loki-composer-capsule")).toBeLessThan(html.indexOf("loki-composer-field"));
    expect(html.indexOf("loki-composer-field")).toBeLessThan(html.indexOf('data-composer-bar=""'));
    expect(html).toMatch(/data-model-pill-name=""[^>]*>Opus 5\.5<\/span><span data-model-pill-effort=""[^>]*>Medium<\/span>/);
    expect(html).not.toContain('aria-label="model"');
    expect(html).not.toContain("reasoning effort:");
  });

  test("the permission mode sits on the left and the model pill sits beside send inside the box", () => {
    const html = conversation(true, "", { mode: "standard" });
    expect(barLabels(html)).toEqual(["Attach Files", "standard, permission mode", "Model: Opus 5.5, medium effort", "Send"]);
    expect(html).not.toContain('data-approve-footer=""');
  });

  test("the mic sits between the pill and send, only where dictation works", () => {
    const html = renderToStaticMarkup(
      createElement(Composer, {
        value: "",
        onChange: () => {},
        onSubmit: () => {},
        touch: true,
        onImages: () => {},
        canSend: false,
        sendLabel: "Send",
      }),
    );
    expect(barLabels(html)).toEqual(["Attach Files", "Send"]);
  });

  test("send is disabled while the box is empty and live once there is text", () => {
    const send = (html: string) => must(/<button[^>]*aria-label="Send"[^>]*>/.exec(html), "the Send button")[0];
    expect(send(conversation(true))).toContain('disabled=""');
    expect(send(conversation(true, "ship it"))).not.toContain('disabled=""');
  });

  test("while the agent works, an empty box's send is Stop; typing brings send back (it queues); no handler, no Stop", () => {
    const stop = () => Promise.resolve(null);
    const working = (text: string, onStop?: () => Promise<string | null>) => barLabels(conversation(true, text, { status: "streaming", onStop }));
    expect(working("", stop)).toEqual(["Attach Files", "Model: Opus 5.5, medium effort", "Stop"]);
    expect(working("and also this", stop)).toEqual(["Attach Files", "Model: Opus 5.5, medium effort", "Queue: sends when this turn ends"]);
    expect(working("")).toEqual(["Attach Files", "Model: Opus 5.5, medium effort", "Queue: sends when this turn ends"]);
    expect(barLabels(conversation(true, "", { onStop: stop }))).toEqual(["Attach Files", "Model: Opus 5.5, medium effort", "Send"]);
  });

  test("without a model handler there is no pill", () => {
    const html = renderToStaticMarkup(createElement(Conversation, { touch: true, view: { rows: [], status: "idle" }, actions: { onSend: () => {} } }));
    expect(barLabels(html)).toEqual(["Attach Files", "Send"]);
  });
});

describe("the desktop's message box", () => {
  test("unified 2-tier Notion AI card with + and model/mode pills inside its bottom bar, send live once typed", () => {
    const html = conversation(false);
    expect(html).toContain('data-composer="messages"');
    expect(html).toContain('data-composer-bar=""');
    expect(html).toContain('data-model-pill=""');
    expect(barLabels(html)).toEqual(["Attach Files", "Model: Opus 5.5, medium effort", "Send"]);
    expect(must(/<button[^>]*aria-label="Send"[^>]*>/.exec(html), "the empty Send button")[0]).toContain('disabled=""');
    const typed = conversation(false, "ship it");
    expect(barLabels(typed)).toEqual(["Attach Files", "Model: Opus 5.5, medium effort", "Send"]);
    expect(must(/<button[^>]*aria-label="Send"[^>]*>/.exec(typed), "the Send button")[0]).not.toContain('disabled=""');
  });

  test("the permission mode sits on the left and the model pill sits beside send in the unified bar", () => {
    const html = conversation(false, "", { mode: "standard" });
    expect(barLabels(html)).toEqual(["Attach Files", "standard, permission mode", "Model: Opus 5.5, medium effort", "Send"]);
    expect(html).not.toContain('data-approve-footer=""');
  });

  test("while the agent works, an empty box shows Stop; typing brings send back (it queues); no handler, no Stop", () => {
    const stop = () => Promise.resolve(null);
    const working = (text: string, onStop?: () => Promise<string | null>) => barLabels(conversation(false, text, { status: "streaming", onStop }));
    expect(working("", stop)).toEqual(["Attach Files", "Model: Opus 5.5, medium effort", "Stop"]);
    expect(working("and also this", stop)).toEqual(["Attach Files", "Model: Opus 5.5, medium effort", "Queue: sends when this turn ends"]);
    expect(working("")).toEqual(["Attach Files", "Model: Opus 5.5, medium effort", "Queue: sends when this turn ends"]);
    expect(barLabels(conversation(false, "", { onStop: stop }))).toEqual(["Attach Files", "Model: Opus 5.5, medium effort", "Send"]);
  });
});

describe("the model pill", () => {
  test("names the model, then the effort; a tap opens the picker", () => {
    let opened = 0;
    const pill = ModelPill({ name: "Opus 5.5", effort: "medium", open: false, onClick: () => opened++ });
    const html = renderToStaticMarkup(pill);
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
    (
      must(
        elements(pill).find((e) => typeof e.props.onClick === "function"),
        "the pill's button",
      ).props.onClick as () => void
    )();
    expect(opened).toBe(1);
  });
  test("the name is the preset's label, else the handle's short form; unknown reads Model", () => {
    expect(modelName(MODELS, CURRENT)).toBe("Opus 5.5");
    expect(modelName(MODELS, "openrouter/some-model")).toBe("some-model");
    expect(modelName(MODELS, null)).toBe("Model");
  });
});

describe("select model", () => {
  const props = {
    entries: MODELS,
    current: CURRENT,
    currentEffort: "medium" as const,
    loading: false,
    query: "",
    touch: false,
    onView: () => {},
    onQuery: () => {},
    onPick: () => {},
    onClose: () => {},
  };

  test("the short list is the featured models (and the current one); the rest are More models", () => {
    const { short, more } = modelLists(MODELS, CURRENT);
    expect(short.map((g) => g.handle)).toEqual(["anthropic/claude-opus-5-5", "anthropic/claude-sonnet-5"]);
    expect(more.map((g) => g.handle)).toEqual(["ollama/llama-5", "openai/gpt-6"]);
    expect(modelLists(MODELS, "openai/gpt-6").short.map((g) => g.handle)).toContain("openai/gpt-6");
    const plain = MODELS.map(({ is_featured: _f, ...e }) => e);
    expect(modelLists(plain, null).short.length).toBeGreaterThan(0);
  });

  test("quick picks lead with the models used lately, then featured ones up to five, only ones the account can reach", () => {
    const many: ModelEntry[] = [
      ...MODELS,
      { id: "f1", handle: "lab/f1", label: "F1", is_featured: true },
      { id: "f2", handle: "lab/f2", label: "F2", is_featured: true },
      { id: "f3", handle: "lab/f3", label: "F3", is_featured: true },
      { id: "gated", handle: "lab/gated", label: "Gated", is_featured: true, available: false },
    ];
    const used = withRecent(many, ["openai/gpt-6", "ollama/llama-5"]);
    expect(modelLists(used, null).short.map((g) => g.handle)).toEqual([
      "openai/gpt-6",
      "ollama/llama-5",
      "anthropic/claude-opus-5-5",
      "anthropic/claude-sonnet-5",
      "lab/f1",
    ]);
    expect(modelLists(used, null).more.map((g) => g.handle)).toContain("lab/gated");
    const gatedRecent = withRecent(many, ["lab/gated", "openai/gpt-6"]);
    expect(modelLists(gatedRecent, null).short[0].handle).toBe("openai/gpt-6");
    expect(
      modelLists(used, "lab/f3")
        .short.map((g) => g.handle)
        .at(-1),
    ).toBe("lab/f3");
    const plain = many.map(({ is_featured: _f, ...e }) => e);
    expect(modelLists(plain, null).short.map((g) => g.handle)).not.toContain("lab/gated");
  });

  test("each row's line is the model's own description, else its handle; never invented", () => {
    const { short, more } = modelLists(MODELS, CURRENT);
    expect(modelLine(short[0])).toBe("For complex work");
    expect(modelLine(short[1])).toBe("anthropic/claude-sonnet-5");
    expect(
      modelLine(
        must(
          more.find((g) => g.handle === "ollama/llama-5"),
          "the ollama/llama-5 entry",
        ),
      ),
    ).toBeNull();
  });

  test("the list shows the short list with a check on the current model, More models ›, then its efforts", () => {
    const html = renderToStaticMarkup(ModelChoices({ ...props, view: "models" }));
    expect(html).toContain(">Select model<");
    const names = [...html.matchAll(/data-model-name=""[^>]*>([^<]+)</g)].map((m) => m[1]);
    expect(names).toEqual(["Opus 5.5", "Sonnet 5"]);
    expect(html).toMatch(/aria-checked="true"[^>]*data-choice="anthropic\/claude-opus-5-5"/);
    expect(html).toContain(">More models<");
    expect(html).not.toContain('role="tablist"');
    expect(html.indexOf(">More models<")).toBeLessThan(html.indexOf('role="radiogroup"'));
  });

  test("the efforts are a row under the list; choosing one picks it at once", () => {
    const picked: unknown[] = [];
    const tree = ModelChoices({ ...props, view: "models", onPick: (s) => picked.push(s) });
    const html = renderToStaticMarkup(tree);
    const row = html.slice(html.indexOf('role="radiogroup"'));
    expect(row).toContain('aria-label="Effort"');
    expect([...row.matchAll(/role="radio"[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(["Low", "Medium", "High"]);
    expect(row).toMatch(/role="radio" aria-checked="true" data-choice="medium"/);
    (must(choice(tree, "high"), "the high choice").props.onClick as () => void)();
    expect(picked).toEqual([{ id: "opus-high", handle: CURRENT, reasoning_effort: "high" }]);
    expect(renderToStaticMarkup(ModelChoices({ ...props, current: "anthropic/claude-sonnet-5", view: "models" }))).not.toContain('role="radiogroup"');
  });

  test("More models › lists the rest", () => {
    const views: string[] = [];
    (must(choice(ModelChoices({ ...props, view: "models", onView: (v) => views.push(v) }), "more"), "the more choice").props.onClick as () => void)();
    expect(views).toEqual(["more"]);
    const html = renderToStaticMarkup(ModelChoices({ ...props, view: "more" }));
    const names = [...html.matchAll(/data-model-name=""[^>]*>([^<]+)</g)].map((m) => m[1]);
    expect(names).toEqual(["ollama/llama-5", "GPT-6"]);
  });

  const ACP: ModelEntry[] = [
    ...MODELS,
    {
      id: "acp:claude-code/default",
      handle: "acp:claude-code/default",
      label: "Claude Code",
      description: "runs on Claude Code, signed in as you",
      is_featured: true,
    },
    { id: "acp:claude-code/sonnet@low", handle: "acp:claude-code/sonnet", label: "Claude Code · Sonnet", reasoning_effort: "low" },
    { id: "acp:claude-code/sonnet@max", handle: "acp:claude-code/sonnet", label: "Claude Code · Sonnet", reasoning_effort: "max" },
    { id: "acp:codex/default", handle: "acp:codex/default", label: "Codex", is_featured: true },
  ];
  const tabsOf = (html: string) =>
    [...html.matchAll(/role="tab" aria-selected="(true|false)"(?: aria-disabled="true")?[^>]*data-harness="([^"]+)"[^>]*>([^<]+)</g)].map((m) => [
      m[2],
      m[3],
      m[1] === "true",
      m[0].includes("aria-disabled"),
    ]);

  test("the harnesses are tabs, loki first; it opens on the chat's own, showing only that harness's models", () => {
    const html = renderToStaticMarkup(ModelChoices({ ...props, entries: ACP, view: "models" }));
    expect(tabsOf(html)).toEqual([
      ["loki", "loki", true, false],
      ["claude-code", "Claude Code", false, false],
      ["codex", "Codex", false, false],
    ]);
    expect([...html.matchAll(/data-model-name=""[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(["Opus 5.5", "Sonnet 5"]);
    const claude = renderToStaticMarkup(ModelChoices({ ...props, entries: ACP, current: "acp:claude-code/sonnet", currentEffort: "max", view: "models" }));
    expect(tabsOf(claude).find((t) => t[2])?.[0]).toBe("claude-code");
    expect([...claude.matchAll(/data-model-name=""[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(["Default", "Sonnet"]);
    expect(claude).not.toContain(">More models<");
    expect([...claude.matchAll(/role="radio"[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(["Low", "Max"]);
  });

  test("an ACP harness with more than 12 models folds into More models with provider headings and search filtering", () => {
    const bigOpenCode: ModelEntry[] = [
      { id: "acp:opencode/default", handle: "acp:opencode/default", label: "OpenCode", is_featured: true },
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `acp:opencode/anthropic/claude-${i}`,
        handle: `acp:opencode/anthropic/claude-${i}`,
        label: `OpenCode · Anthropic / Claude ${i}`,
      })),
      ...Array.from({ length: 7 }, (_, i) => ({
        id: `acp:opencode/openai/gpt-${i}`,
        handle: `acp:opencode/openai/gpt-${i}`,
        label: `OpenCode · OpenAI / GPT ${i}`,
      })),
    ];
    const compact = renderToStaticMarkup(ModelChoices({ ...props, entries: bigOpenCode, current: "acp:opencode/default", view: "models" }));
    expect(compact).toContain(">More models<");
    expect([...compact.matchAll(/data-model-name=""[^>]*>([^<]+)</g)].length).toBeLessThan(bigOpenCode.length);

    const more = renderToStaticMarkup(ModelChoices({ ...props, entries: bigOpenCode, current: "acp:opencode/default", view: "more" }));
    expect(more).toContain('role="presentation"');
    expect(more).toContain(">anthropic<");
    expect(more).toContain(">openai<");

    const filtered = renderToStaticMarkup(ModelChoices({ ...props, entries: bigOpenCode, current: "acp:opencode/default", view: "more", query: "gpt-3" }));
    expect(filtered).toContain(">openai<");
    expect(filtered).toContain("OpenAI / GPT 3");
    expect(filtered).not.toContain(">anthropic<");
  });

  test("six harnesses render in a wrapping tablist with non-truncating tab labels", () => {
    const six: ModelEntry[] = [
      { id: "anthropic/claude-sonnet-5", handle: "anthropic/claude-sonnet-5", label: "Sonnet 5", is_featured: true },
      { id: "acp:claude-code/default", handle: "acp:claude-code/default", label: "Claude Code", is_featured: true },
      { id: "acp:cursor/default", handle: "acp:cursor/default", label: "Cursor", is_featured: true },
      { id: "acp:agy/default", handle: "acp:agy/default", label: "Antigravity", is_featured: true },
      { id: "acp:muse/default", handle: "acp:muse/default", label: "Muse Code", is_featured: true },
      { id: "acp:opencode/default", handle: "acp:opencode/default", label: "OpenCode", is_featured: true },
    ];
    const html = renderToStaticMarkup(ModelChoices({ ...props, entries: six, view: "models" }));
    expect(tabsOf(html).map((t) => [t[0], t[1]])).toEqual([
      ["loki", "loki"],
      ["claude-code", "Claude Code"],
      ["cursor", "Cursor"],
      ["agy", "Antigravity"],
      ["muse", "Muse Code"],
      ["opencode", "OpenCode"],
    ]);
    expect(html).toMatch(/role="tablist"[^>]*class="[^"]*flex-wrap[^"]*"/);
    const tabButtons = [...html.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map((m) => m[0]);
    expect(tabButtons).toHaveLength(6);
    for (const btn of tabButtons) {
      expect(btn).toContain("whitespace-nowrap");
      expect(btn).not.toContain("truncate");
    }
  });

  test("choosing a tab shows it without moving the chat; picking one of its models moves it, at the effort chosen", () => {
    const harnesses: Array<string | null> = [];
    const picked: unknown[] = [];
    const tree = ModelChoices({ ...props, entries: ACP, view: "models", onHarness: (h) => harnesses.push(h), onPick: (s) => picked.push(s) });
    (
      must(
        elements(tree).find((e) => e.props["data-harness"] === "claude-code"),
        "the Claude Code tab",
      ).props.onClick as () => void
    )();
    expect(harnesses).toEqual(["claude-code"]);
    expect(picked).toEqual([]);
    const shown = ModelChoices({ ...props, entries: ACP, harness: "claude-code", view: "models", onPick: (s) => picked.push(s) });
    const html = renderToStaticMarkup(shown);
    expect(html).not.toMatch(/aria-checked="true"/);
    expect(html).not.toContain('role="radiogroup"');
    (must(choice(shown, "acp:claude-code/default"), "Claude Code's default").props.onClick as () => void)();
    expect(picked).toEqual([{ id: "acp:claude-code/default", handle: "acp:claude-code/default" }]);
  });

  test("while the chat is busy, the other harnesses are locked and say why; touch adds a visible caption (Covers AE6)", () => {
    const harnesses: Array<string | null> = [];
    const tree = ModelChoices({ ...props, entries: ACP, busy: true, view: "models", onHarness: (h) => harnesses.push(h) });
    const html = renderToStaticMarkup(tree);
    expect(tabsOf(html).map((t) => [t[0], t[3]])).toEqual([
      ["loki", false],
      ["claude-code", true],
      ["codex", true],
    ]);
    expect(html).toContain('title="Stop the turn or answer the prompt to switch harnesses"');
    expect(html).not.toContain("Stop the turn or answer the prompt to switch harnesses.");
    (
      must(
        elements(tree).find((e) => e.props["data-harness"] === "codex"),
        "the Codex tab",
      ).props.onClick as () => void
    )();
    expect(harnesses).toEqual([]);

    // Touch renders a visible caption below the tablist, and falls back to the active harness tab if busy while browsing another tab.
    const touchHtml = renderToStaticMarkup(ModelChoices({ ...props, entries: ACP, busy: true, harness: "claude-code", touch: true, view: "models" }));
    expect(touchHtml).toContain("Stop the turn or answer the prompt to switch harnesses.");
    expect(tabsOf(touchHtml).find((t) => t[0] === "loki")?.[2]).toBe(true);
  });

  test("a model's name in its harness's tab", () => {
    const groups = groupModelEntries(ACP);
    const claude: Harness = { id: "claude-code", name: "Claude Code", locked: false };
    const named = (handle: string, h = claude) =>
      nameInHarness(
        must(
          groups.find((g) => g.handle === handle),
          handle,
        ),
        h,
      );
    expect(named("acp:claude-code/default")).toBe("Default");
    expect(named("acp:claude-code/sonnet")).toBe("Sonnet");
    expect(named(CURRENT, { id: null, name: "loki", locked: false })).toBe("Opus 5.5");
    expect(modelName(ACP, "acp:claude-code/sonnet")).toBe("Claude Code · Sonnet");
    expect(modelName(ACP, CURRENT)).toBe("Opus 5.5");
  });

  test("the phone's sheet has a grip and a round close at the top left; the popover has neither", () => {
    const closed: number[] = [];
    const phone = ModelChoices({ ...props, view: "models", touch: true, onClose: () => closed.push(1) });
    const html = renderToStaticMarkup(phone);
    expect(html).toContain('data-model-grip=""');
    expect(html.indexOf('aria-label="Close"')).toBeLessThan(html.indexOf(">Select model<"));
    (
      must(
        elements(phone).find((e) => e.props.label === "Close"),
        "the Close button",
      ).props.onClick as () => void
    )();
    expect(closed).toEqual([1]);
    const desk = renderToStaticMarkup(ModelChoices({ ...props, view: "models" }));
    expect(desk).not.toContain('data-model-grip=""');
    expect(desk).not.toContain('aria-label="Close"');
  });
});

describe("the picker's keys and focus", () => {
  test("arrows, Home and End move; Esc closes", () => {
    expect(pickerKey("ArrowDown", 0, 3)).toEqual({ focus: 1 });
    expect(pickerKey("ArrowDown", 2, 3)).toEqual({ focus: 2 });
    expect(pickerKey("ArrowUp", 0, 3)).toEqual({ focus: 0 });
    expect(pickerKey("End", 0, 3)).toEqual({ focus: 2 });
    expect(pickerKey("Home", 2, 3)).toEqual({ focus: 0 });
    expect(pickerKey("Escape", 1, 3)).toEqual({ close: true });
    expect(pickerKey("a", 1, 3)).toBeNull();
  });
  test("closing hands focus back to the pill when it was in the picker (or dropped), not when you clicked elsewhere", () => {
    const body = {};
    const inside = {};
    const picker = { contains: (n: unknown) => n === inside };
    expect(returnsFocus(inside, picker, body)).toBe(true);
    expect(returnsFocus(body, picker, body)).toBe(true);
    expect(returnsFocus(null, picker, body)).toBe(true);
    expect(returnsFocus({}, picker, body)).toBe(false);
  });
  test("⌘⇧M (chat.model) still opens it, from the box too", () => {
    const ev = { key: "m", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false, target: { tagName: "TEXTAREA" } } as unknown as KeyboardEvent;
    expect(resolve(ev, "chats")?.id).toBe("chat.model");
  });
});
