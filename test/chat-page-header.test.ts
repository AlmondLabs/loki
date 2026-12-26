import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "bun:test";
import { ChatPageHeader } from "../app/src/workspace/chat-page-header.tsx";

const render = (over: Partial<Parameters<typeof ChatPageHeader>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(ChatPageHeader, {
      title: "Launch plan",
      agentName: "friday",
      agentId: "a1",
      folder: "/Users/alice/projects/loki",
      purpose: "Coordinate the release",
      labels: ["infra"],
      labelList: [{ name: "infra", color: 3, chats: 1 }],
      canRename: true,
      canEditMeta: true,
      onRename: () => Promise.resolve(null),
      onPurpose: () => Promise.resolve(null),
      onEditLabels: () => {},
      ...over,
    }),
  );

describe("ChatPageHeader", () => {
  test("renders Notion document title, Agent, Folder, Purpose and Labels rows with inline edit controls", () => {
    const out = render();
    expect(out).toContain('data-chat-page-header=""');
    expect(out).toContain('aria-label="Rename Chat"');
    expect(out).toContain("text-2xl font-bold");
    expect(out).toContain("Launch plan");
    expect(out).toContain("friday");
    expect(out).toContain("~/projects/loki");
    expect(out).toContain('aria-label="Edit Purpose"');
    expect(out).toContain("Coordinate the release");
    expect(out).toContain("infra");
    expect(out).toContain("+ Add Label");
  });

  test("renders Add Purpose… when purpose is empty and editable, and renders static title when read-only", () => {
    const emptyPurpose = render({ purpose: null });
    expect(emptyPurpose).toContain("Add Purpose…");

    const readOnly = render({
      canRename: false,
      canEditMeta: false,
      onRename: undefined,
      onPurpose: undefined,
      onEditLabels: undefined,
      links: createElement("span", null, "2 links"),
    });
    expect(readOnly).toContain("<h2");
    expect(readOnly).not.toContain('aria-label="Rename Chat"');
    expect(readOnly).not.toContain("+ Add Label");
    expect(readOnly).toContain("Linked");
    expect(readOnly).toContain("2 links");
  });
});
