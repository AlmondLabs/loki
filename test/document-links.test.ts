import { describe, expect, test } from "bun:test";
import {
  isKnownBinaryPath,
  isMarkdownPath,
  parseDocumentAnchor,
  parseDocumentHref,
  resolveRelativeDocumentLink,
  slugifyHeading,
} from "../core/document-links.ts";

describe("document link parsing", () => {
  test("parses file:// URLs, relative paths, home paths, and Windows drive paths with anchors", () => {
    expect(parseDocumentHref("file:///Users/alice/repo/docs/plan.md#L10-L25")).toEqual({
      path: "/Users/alice/repo/docs/plan.md",
      anchor: "L10-L25",
    });
    expect(parseDocumentHref("file://localhost/tmp/my%20notes.md#heading")).toEqual({
      path: "/tmp/my notes.md",
      anchor: "heading",
    });
    expect(parseDocumentHref("file:///C:/Users/alice/plan.md#L4")).toEqual({
      path: "C:/Users/alice/plan.md",
      anchor: "L4",
    });
    expect(parseDocumentHref("docs/plans/foo.md?raw=1#overview")).toEqual({
      path: "docs/plans/foo.md",
      anchor: "overview",
    });
    expect(parseDocumentHref("~/notes/todo.md")).toEqual({
      path: "~/notes/todo.md",
      anchor: null,
    });
    expect(parseDocumentHref("C:\\work\\readme.md#L2")).toEqual({
      path: "C:\\work\\readme.md",
      anchor: "L2",
    });
  });

  test("rejects web, mail, script, empty, protocol-relative, and bare hash links", () => {
    for (const href of [
      "",
      "   ",
      "#section",
      "//cdn.example.com/a.md",
      "https://example.com/docs/a.md",
      "http://127.0.0.1:41414/health",
      "mailto:alice@example.com",
      "tel:+15551234",
      "javascript:alert(1)",
      "data:text/plain,hello",
      "file://remote-host/share/doc.md",
    ]) {
      expect(parseDocumentHref(href), href).toBeNull();
    }
  });

  test("parses line range anchors and heading anchors", () => {
    expect(parseDocumentAnchor("L12")).toEqual({ kind: "lines", start: 12, end: 12 });
    expect(parseDocumentAnchor("l30-l15")).toEqual({ kind: "lines", start: 15, end: 30 });
    expect(parseDocumentAnchor("L5-20")).toEqual({ kind: "lines", start: 5, end: 20 });
    expect(parseDocumentAnchor("architecture-overview")).toEqual({ kind: "heading", slug: "architecture-overview" });
    expect(parseDocumentAnchor(null)).toBeNull();
    expect(parseDocumentAnchor("   ")).toBeNull();
  });

  test("resolves relative links and in-page anchors against the current document", () => {
    expect(resolveRelativeDocumentLink("/repo/docs/plans/v1.md", "#decisions")).toEqual({
      kind: "anchor",
      anchor: "decisions",
    });
    expect(resolveRelativeDocumentLink("/repo/docs/plans/v1.md", "../architecture.md#layers")).toEqual({
      path: "/repo/docs/architecture.md",
      anchor: "layers",
    });
    expect(resolveRelativeDocumentLink("/repo/docs/plans/v1.md", "./notes.txt#L3")).toEqual({
      path: "/repo/docs/plans/notes.txt",
      anchor: "L3",
    });
    expect(resolveRelativeDocumentLink("/repo/docs/plans/v1.md", "/tmp/other.md")).toEqual({
      path: "/tmp/other.md",
      anchor: null,
    });
    expect(resolveRelativeDocumentLink("/repo/docs/plans/v1.md", "https://example.com")).toBeNull();
  });

  test("classifies markdown, text/html, and known binary paths", () => {
    expect(isMarkdownPath("README.md")).toBe(true);
    expect(isMarkdownPath("guide.MDX")).toBe(true);
    expect(isMarkdownPath("index.ts")).toBe(false);
    expect(isKnownBinaryPath("report.pdf")).toBe(true);
    expect(isKnownBinaryPath("diagram.png")).toBe(true);
    expect(isKnownBinaryPath("page.html")).toBe(false);
    expect(isKnownBinaryPath("notes.md")).toBe(false);
  });

  test("slugifies markdown headings", () => {
    expect(slugifyHeading("Document Viewer (v1)")).toBe("document-viewer-v1");
    expect(slugifyHeading("  What's next?  ")).toBe("whats-next");
  });
});
