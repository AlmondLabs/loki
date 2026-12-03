import { describe, expect, test, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../app/src/ui/dialog.tsx", () => import("./fixtures/inline-dialog.ts"));

const { OpenDocument } = await import("../app/src/chat/document-context.ts");
const { MarkdownLink } = await import("../app/src/chat/markdown-image.tsx");
const { DocumentViewerSheet } = await import("../app/src/chat/document-viewer.tsx");

const noop = () => {};
const neverRead = () => Promise.resolve({ ok: false as const, error: "unused" });

describe("MarkdownLink", () => {
  test("marks local links with data-doc-link when OpenDocument is provided and keeps web links external", () => {
    const local = renderToStaticMarkup(
      createElement(OpenDocument.Provider, { value: noop }, createElement(MarkdownLink, { href: "docs/plan.md#L12" }, "plan")),
    );
    expect(local).toContain('data-doc-link="true"');
    expect(local).toContain("inline-flex items-center gap-1");

    const external = renderToStaticMarkup(
      createElement(OpenDocument.Provider, { value: noop }, createElement(MarkdownLink, { href: "https://example.com" }, "example")),
    );
    expect(external).not.toContain('data-doc-link="true"');
    expect(external).toContain('target="_blank"');
  });
});

describe("DocumentViewerSheet", () => {
  test("renders Markdown preview with frontmatter stripped and heading anchors", () => {
    const out = renderToStaticMarkup(
      createElement(DocumentViewerSheet, {
        agentId: "agent-1",
        conversationId: "conv-1",
        target: { path: "docs/plan.md" },
        canBack: false,
        canForward: false,
        onBack: noop,
        onForward: noop,
        onNavigate: noop,
        onClose: noop,
        readFile: neverRead,
        initialResult: {
          ok: true,
          file: {
            resolved_path: "/repo/docs/plan.md",
            display_path: "docs/plan.md",
            name: "plan.md",
            kind: "markdown",
            content: "---\ntitle: Ignored\n---\n# Architecture Overview\n\nBody text",
            size: 56,
            mtime_ms: 1000,
            truncated: false,
            reason: null,
          },
        },
      }),
    );
    expect(out).toContain("plan.md");
    expect(out).toContain("docs/plan.md");
    expect(out).toContain("Preview");
    expect(out).toContain("Source");
    expect(out).toContain('id="architecture-overview"');
    expect(out).not.toContain("title: Ignored");
  });

  test("opens Markdown in Source mode with highlighted lines when targeted by a line anchor", () => {
    const out = renderToStaticMarkup(
      createElement(DocumentViewerSheet, {
        agentId: "agent-1",
        conversationId: "conv-1",
        target: { path: "docs/plan.md", anchor: "L2-L3" },
        canBack: true,
        canForward: false,
        onBack: noop,
        onForward: noop,
        onNavigate: noop,
        onClose: noop,
        readFile: neverRead,
        initialResult: {
          ok: true,
          file: {
            resolved_path: "/repo/docs/plan.md",
            display_path: "docs/plan.md",
            name: "plan.md",
            kind: "markdown",
            content: "line one\nline two\nline three\nline four",
            size: 38,
            mtime_ms: 1000,
            truncated: false,
            reason: null,
          },
        },
      }),
    );
    expect(out).toContain('data-doc-source="true"');
    expect(out).toContain("bg-loki-brass-soft");
    expect(out).toContain('data-line="2" data-highlighted="true"');
    expect(out).toContain('data-line="3" data-highlighted="true"');
    expect(out).not.toContain('data-line="1" data-highlighted="true"');
  });

  test("renders binary notices and read errors cleanly", () => {
    const binary = renderToStaticMarkup(
      createElement(DocumentViewerSheet, {
        agentId: "agent-1",
        conversationId: "conv-1",
        target: { path: "spec.pdf" },
        canBack: false,
        canForward: false,
        onBack: noop,
        onForward: noop,
        onNavigate: noop,
        onClose: noop,
        readFile: neverRead,
        initialResult: {
          ok: true,
          file: {
            resolved_path: "/repo/spec.pdf",
            display_path: "spec.pdf",
            name: "spec.pdf",
            kind: "binary",
            content: null,
            size: 2048,
            mtime_ms: 1000,
            truncated: false,
            reason: "Preview for this file type isn't supported yet",
          },
        },
      }),
    );
    expect(binary).toContain("Preview for this file type isn&#x27;t supported yet");

    const err = renderToStaticMarkup(
      createElement(DocumentViewerSheet, {
        agentId: "agent-1",
        conversationId: "conv-1",
        target: { path: "missing.md" },
        canBack: false,
        canForward: false,
        onBack: noop,
        onForward: noop,
        onNavigate: noop,
        onClose: noop,
        readFile: neverRead,
        initialResult: { ok: false, error: "File not found" },
      }),
    );
    expect(err).toContain("File not found");
    expect(err).toContain("Retry");
  });
});
