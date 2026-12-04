import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ModelEntry, ModelSelection } from "../core/models.ts";

import type * as ModelSwitcherMod from "../app/src/chat/model-switcher.tsx";
import type * as CommandCenterMod from "../app/src/shell/command-center.ts";

const captures = vi.hoisted(() => ({
  modelSwitchList: null as null | {
    sw: { active: { key: string } | null; groups: Array<{ rows: Array<{ key: string }> }>; pick: (row: unknown) => void };
    query: string;
  },
  sharedModels: [] as unknown[],
}));

vi.mock("../app/src/ui/dialog.tsx", () => import("./fixtures/inline-dialog.ts"));

vi.mock("../app/src/chat/model-switcher.tsx", async () => {
  const actual = await vi.importActual<typeof ModelSwitcherMod>("../app/src/chat/model-switcher.tsx");
  return {
    ...actual,
    ModelSwitchList: (props: Parameters<typeof actual.ModelSwitchList>[0]) => {
      captures.modelSwitchList = props as never;
      return actual.ModelSwitchList(props);
    },
  };
});

vi.mock("../app/src/shell/command-center.ts", async () => {
  const actual = await vi.importActual<typeof CommandCenterMod>("../app/src/shell/command-center.ts");
  return {
    ...actual,
    useShareModels: (models: Parameters<typeof actual.useShareModels>[0]) => {
      captures.sharedModels.push(models);
      return actual.useShareModels(models);
    },
  };
});

import { SearchSheet } from "../app/src/shell/search-sheet.tsx";
import { Conversation } from "../app/src/chat/conversation.tsx";
import type { SharedModels } from "../app/src/shell/command-center.ts";

const ENTRIES: ModelEntry[] = [
  { id: "claude-sonnet", handle: "anthropic/claude-sonnet", label: "Claude Sonnet", is_featured: true },
  { id: "gpt-5", handle: "openai/gpt-5", label: "GPT-5", is_featured: true },
];

describe("model switcher component wiring", () => {
  beforeEach(() => {
    captures.modelSwitchList = null;
    captures.sharedModels = [];
  });

  test("clicking a model row in SearchSheet Models scope picks the model and closes the sheet", () => {
    const picked: ModelSelection[] = [];
    let closed = 0;
    const models: SharedModels = {
      entries: ENTRIES,
      current: "anthropic/claude-sonnet",
      currentEffort: null,
      started: false,
      usual: [],
      agentName: "Ada",
      pick: (s) => picked.push(s),
    };

    renderToStaticMarkup(
      createElement(SearchSheet, {
        sources: { desks: [], agents: [], items: [] },
        here: null,
        avatar: () => null,
        onOpen: () => {},
        onClose: () => {
          closed++;
        },
        scope: "models",
        models,
      }),
    );

    expect(captures.modelSwitchList).not.toBeNull();
    const row = captures.modelSwitchList?.sw.groups.flatMap((g) => g.rows).find((r) => r.key.includes("openai/gpt-5"));
    expect(row).toBeDefined();
    captures.modelSwitchList?.sw.pick(row);
    expect(picked).toEqual([{ id: "gpt-5", handle: "openai/gpt-5" }]);
    expect(closed).toBe(1);
  });

  test("Conversation shares models only when composer is active and forwards usualModels", () => {
    const baseProps = {
      view: { rows: [], status: "idle" as const, model: "anthropic/claude-sonnet" },
      actions: { onSend: () => {}, onPickModel: async () => {} },
      models: ENTRIES,
      usualModels: [{ handle: "openai/gpt-5", reasoning_effort: null }],
      agentName: "Ada",
    };

    renderToStaticMarkup(createElement(Conversation, { ...baseProps, composer: false }));
    expect(captures.sharedModels.at(-1)).toBeNull();

    renderToStaticMarkup(createElement(Conversation, { ...baseProps, composer: true }));
    expect(captures.sharedModels.at(-1)).toMatchObject({
      current: "anthropic/claude-sonnet",
      usual: [{ handle: "openai/gpt-5", reasoning_effort: null }],
      agentName: "Ada",
    });
  });
});
