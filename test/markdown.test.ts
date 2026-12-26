import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "bun:test";
import { OpenDocument } from "../app/src/chat/document-context.ts";
import { LokiMarkdown } from "../app/src/chat/markdown.tsx";

const noop = () => {};

function listAppSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listAppSources(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("LokiMarkdown", () => {
  test.each(["streaming", "static"] as const)("renders local file:// and relative links as document links in %s mode without [blocked]", (mode) => {
    const md = [
      "[DEPLOY.md](file:///Users/alice/repo/DEPLOY.md)",
      "[plan](docs/plan.md#L12)",
      "[notes](~/notes.md)",
      "[rel](./DEPLOY.md)",
      "[win](C:/Users/alice/plan.md#L4)",
    ].join(" ");
    const html = renderToStaticMarkup(createElement(OpenDocument.Provider, { value: noop }, createElement(LokiMarkdown, { mode }, md)));
    expect(html).not.toContain("[blocked]");
    expect(html.match(/data-doc-link="true"/g)).toHaveLength(5);
    expect(html).toContain('href="file:///Users/alice/repo/DEPLOY.md"');
    expect(html).toContain('href="docs/plan.md#L12"');
    expect(html).toContain('href="~/notes.md"');
    expect(html).toContain('href="./DEPLOY.md"');
    expect(html).toContain('href="file:///C:/Users/alice/plan.md#L4"');
  });

  test("renders local file:// and relative links as plain spans when no document viewer is mounted", () => {
    const html = renderToStaticMarkup(createElement(LokiMarkdown, { mode: "static" }, "[DEPLOY.md](file:///Users/alice/repo/DEPLOY.md) [rel](docs/plan.md)"));
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("href=");
    expect(html).not.toContain('target="_blank"');
    expect(html).not.toContain("[blocked]");
    expect(html).toContain("<span");
    expect(html).toContain("DEPLOY.md");
    expect(html).toContain("rel");
  });

  test("renders safe external web and mailto links with target=_blank and rel=noopener noreferrer", () => {
    const html = renderToStaticMarkup(createElement(LokiMarkdown, { mode: "static" }, "[example](https://example.com/a?x=1) [mail](mailto:ada@acme.com)"));
    expect(html).not.toContain("data-doc-link");
    expect(html).toContain('href="https://example.com/a?x=1"');
    expect(html).toContain('href="mailto:ada@acme.com"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  test("neutralizes disallowed URLs into plain spans without [blocked]", () => {
    const md = [
      "[js](javascript:alert(1))",
      "[vbs](vbscript:msgbox(1))",
      "[html](data:text/html,<script>alert(1)</script>)",
      "[share](file://remote-host/share/doc.md)",
    ].join(" ");
    const html = renderToStaticMarkup(createElement(OpenDocument.Provider, { value: noop }, createElement(LokiMarkdown, { mode: "static" }, md)));
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("href=");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("vbscript:");
    expect(html).not.toContain("data:text/html");
    expect(html).not.toContain("remote-host");
    expect(html).not.toContain("[blocked]");
    expect(html).toContain(">js</span>");
    expect(html).toContain(">vbs</span>");
    expect(html).toContain(">html</span>");
    expect(html).toContain(">share</span>");
  });

  test("gates remote images and drops disallowed image schemes", () => {
    vi.stubGlobal("location", { href: "loki://app/index.html" });
    try {
      const md = [
        "![remote](https://evil.example/p.png)",
        "![inline](data:image/png;base64,AAAA)",
        "![local](file:///etc/passwd)",
        "![bad](javascript:alert(1))",
        "![bad-data](data:text/html,<script>alert(1)</script>)",
      ].join("\n\n");
      const html = renderToStaticMarkup(createElement(LokiMarkdown, { mode: "static" }, md));
      expect(html).toContain("Image from evil.example · remote · show");
      expect(html).toContain('<img src="data:image/png;base64,AAAA" alt="inline"');
      expect(html).not.toContain("file:///etc/passwd");
      expect(html).not.toContain("javascript:alert");
      expect(html).not.toContain("data:text/html");
      expect(html).not.toContain("[blocked]");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("only app/src/chat/markdown.tsx imports streamdown and nothing imports react-markdown or remark-gfm", () => {
    const root = resolve(import.meta.dirname, "..");
    const files = [...listAppSources(resolve(root, "app", "src")), ...listAppSources(resolve(root, "site", "src"))];
    const streamdownImporters: string[] = [];
    const forbiddenImporters: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      const rel = relative(root, file).replaceAll("\\", "/");
      if (/from\s+["']streamdown["']/.test(text)) streamdownImporters.push(rel);
      if (/from\s+["'](?:react-markdown|remark-gfm)["']/.test(text)) forbiddenImporters.push(rel);
    }
    expect(forbiddenImporters).toEqual([]);
    expect(streamdownImporters).toEqual(["app/src/chat/markdown.tsx"]);
  });
});
