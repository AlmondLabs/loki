import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "bun:test";
import type { JiraCardTicket, OutsideMessage } from "../core/frame-types.ts";
import { JiraTicket } from "../app/src/workspace/jira-ticket.tsx";
import { MailFiles } from "../app/src/workspace/mail-thread.tsx";
import { OpenOutsideAttachment, type OutsideAttachmentPick } from "../app/src/workspace/outside-attachment-context.ts";
import { collectCardAttachments, viewerKindOf } from "../app/src/workspace/outside-attachment-viewer.tsx";
import { SlackFiles } from "../app/src/workspace/slack-thread.tsx";

describe("viewerKindOf", () => {
  test("classifies safe raster images, PDFs, markdown, text/code, media, and keeps SVG/HTML out of active execution", () => {
    expect(viewerKindOf("image/png", "shot.png")).toBe("image");
    expect(viewerKindOf("image/jpeg; charset=utf-8", "photo.jpg")).toBe("image");
    expect(viewerKindOf("application/pdf", "invoice.pdf")).toBe("pdf");
    expect(viewerKindOf("", "notes.md")).toBe("markdown");
    expect(viewerKindOf("text/plain", "log.txt")).toBe("text");
    expect(viewerKindOf("application/json", "data.json")).toBe("text");
    expect(viewerKindOf("image/svg+xml", "icon.svg")).toBe("text");
    expect(viewerKindOf("text/html", "index.html")).toBe("text");
    expect(viewerKindOf("audio/mpeg", "voice.mp3")).toBe("audio");
    expect(viewerKindOf("video/mp4", "clip.mp4")).toBe("video");
    expect(viewerKindOf("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "q3.xlsx")).toBe("other");
  });
});

describe("collectCardAttachments", () => {
  test("collects and deduplicates ticket, mail, and slack attachments in order", () => {
    const ticket: JiraCardTicket = {
      key: "OPS-1",
      summary: "Test",
      type: null,
      project: null,
      fields: { status: null, assignee: null, reporter: null, priority: null, sprint: null, labels: [] },
      description: [],
      changed: [],
      also_changed: [],
      comment_count: 1,
      attachments: [{ id: "10", name: "ticket.pdf", kind: "PDF", size: 100, link: null, mime_type: "application/pdf" }],
    };
    const messages: OutsideMessage[] = [
      {
        id: "m1",
        sender: "Ada",
        at: "",
        text: "",
        mine: false,
        files: [{ id: "a1", part: "1", name: "bill.pdf", size: 200, mime_type: "application/pdf" }],
        slack_files: [
          { id: "F1", name: "shot.png", kind: "PNG", size: 300, link: null, mime_type: "image/png" },
          { name: "", kind: null, size: null, link: null, gone: "deleted" },
        ],
      },
    ];
    expect(collectCardAttachments(messages, ticket).map((x) => [x.attachment_id, x.name])).toEqual([
      ["10", "ticket.pdf"],
      ["a1", "bill.pdf"],
      ["F1", "shot.png"],
    ]);
  });
});

describe("Flow attachment UI rendering", () => {
  test("MailFiles renders clickable chips when OpenOutsideAttachment is provided and static chips otherwise", () => {
    const files = [{ id: "att-1", part: "1", mime_type: "application/pdf", name: "invoice.pdf", size: 2048 }];
    const noop = (_pick: OutsideAttachmentPick) => {};
    const interactive = renderToStaticMarkup(
      createElement(OpenOutsideAttachment.Provider, { value: noop }, createElement(MailFiles, { files, messageId: "m1" })),
    );
    expect(interactive).toContain("<button");
    expect(interactive).toContain('title="Open invoice.pdf, 2.0 KB"');

    const fallback = renderToStaticMarkup(createElement(MailFiles, { files }));
    expect(fallback).toContain('title="invoice.pdf, 2.0 KB: open it from Gmail"');
    expect(fallback).not.toContain("<button");
  });

  test("SlackFiles and JiraTicket render clickable attachments including ticket-level Attachments section", () => {
    const noop = (_pick: OutsideAttachmentPick) => {};
    const ticket: JiraCardTicket = {
      key: "OPS-7",
      summary: "Rotate keys",
      type: "Task",
      project: "Ops",
      fields: { status: "Open", assignee: null, reporter: null, priority: null, sprint: null, labels: [] },
      description: ["Check the attached log."],
      changed: [],
      also_changed: [],
      comment_count: 0,
      attachments: [
        { id: "901", name: "trace.log", kind: "LOG", size: 512, link: "https://acme.atlassian.net/rest/api/3/attachment/content/901", mime_type: "text/plain" },
      ],
    };
    const html = renderToStaticMarkup(
      createElement(
        OpenOutsideAttachment.Provider,
        { value: noop },
        createElement(JiraTicket, { ticket, children: createElement(SlackFiles, { files: [], where: "Jira" }) }),
      ),
    );
    expect(html).toContain("Attachments · 1");
    expect(html).toContain('title="Open trace.log"');
    expect(html).toContain("<button");
  });
});
