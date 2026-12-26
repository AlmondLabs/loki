import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CommandRow, OpenChat, type TranscriptRow } from "../app/src/chat/transcript.tsx";
import { threadEntries, threadTurns } from "../app/src/item/entries.ts";
import { EventEntry } from "../app/src/item/event-entry.tsx";

const mac = (row: TranscriptRow, open: ((agentId: string, chatId: string) => void) | null = null) =>
  renderToStaticMarkup(createElement(OpenChat.Provider, { value: open }, createElement(EventEntry, { row, arrived: false })));
const command = (row: Partial<TranscriptRow>) =>
  renderToStaticMarkup(createElement(CommandRow, { row: { role: "event", text: "/compact", event: "command", ...row } }));

describe("your commands are yours (plan 2026-11-24-1736, R5)", () => {
  test("a running command says so, with a mark that stays still for reduced motion", () => {
    const html = command({ summary: "Running" });
    expect(html).toContain("/compact");
    expect(html).toContain("Running");
    expect(html).toContain("motion-reduce:animate-none");
    expect(html).toContain("items-start");
    expect(html).not.toContain("ml-auto");
  });

  test("a failure reads Failed with why, in the negative colour", () => {
    const html = command({ summary: "Failed: a review is already running" });
    expect(html).toContain("text-loki-negative");
    expect(html).toContain("Failed: a review is already running");
  });

  test("output opens from a button that says it expands; a result with nothing more has none", () => {
    expect(command({ summary: "Done" })).not.toContain("aria-expanded");
    expect(command({ summary: "Done", detail: "line one\nline two" })).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Show Output</);
  });
});

describe("another chat and a move, each in its own look (plan 2026-11-24-1736, R2, R6, R8)", () => {
  test("a message from another chat is one line, and Open Chat is not part of the line that opens it", () => {
    const row: TranscriptRow = {
      role: "event",
      text: "From Data pipeline",
      summary: "The import is done.",
      detail: "The import is done.\nRows: 12",
      link: { agent_id: "friday", conversation_id: "data" },
      event: "chat_message",
    };
    const html = mac(row, () => {});
    expect(html).toContain("From Data pipeline");
    expect(html).toMatch(/<button[^>]*aria-expanded="false"/);
    expect(html).not.toContain("Open Chat");
  });

  test("a move is a separator that says where the chat went", () => {
    const html = mac({ role: "event", text: "Moved to Studio", summary: "from MacBook Pro", event: "moved" });
    expect(html).toMatch(/role="separator"[^>]*aria-label="Moved to Studio · from MacBook Pro"/);
  });

  test("a harness switch renders as a quiet separator with an optional wrapped subline, and closes the prior turn", () => {
    const plain = mac({ role: "event", text: "Switched from Claude Code to Muse Code", summary: null, event: "switched" });
    expect(plain).toMatch(/role="separator"[^>]*aria-label="Switched from Claude Code to Muse Code"/);
    expect(plain).toContain("Switched from Claude Code to Muse Code");

    const noTools = mac({
      role: "event",
      text: "Switched from loki to Custom ACP",
      summary: "Earlier turns are not searchable by this harness",
      event: "switched",
    });
    expect(noTools).toMatch(/role="separator"[^>]*aria-label="Switched from loki to Custom ACP\. Earlier turns are not searchable by this harness"/);
    expect(noTools).toContain("<p");
    expect(noTools).toContain("Earlier turns are not searchable by this harness");

    const rows: TranscriptRow[] = [
      { role: "user", text: "hi" },
      { role: "assistant", text: "hello" },
      { role: "event", text: "Switched from Claude Code to Muse Code", summary: null, event: "switched" },
      { role: "user", text: "next" },
    ];
    const turns = threadTurns(threadEntries({ rows, from: 0, above: 0, dividerAt: null, dividerDay: null, busy: false, arrivedFrom: Infinity }), {
      busy: false,
      waiting: false,
    });
    expect(turns.map((t) => t.kind)).toEqual(["message", "turn", "separator", "message"]);
  });
});
