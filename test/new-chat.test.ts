import { describe, expect, test } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "../app/src/theme.tsx";
import { NewChat, type NewChatProps } from "../app/src/workspace/new-chat.tsx";

const noop = () => {};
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
  test("is titled New Chat, with a To: line holding the agent asked for as a token that opens a menu", () => {
    const out = html(createElement(NewChat, props));
    expect(out).toMatch(/<h1[^>]*>.*New Chat.*<\/h1>/);
    expect(out).toContain(">Chats</span>");
    expect(out).toContain(">To:</span>");
    expect(out).toMatch(/<button[^>]*aria-haspopup="menu"[^>]*>.*<span>Atlas<\/span><\/button>/s);
    expect(out).toContain('placeholder="Message Atlas"');
  });

  test("falls back to the first agent when the one asked for is gone, and says so when there are none", () => {
    expect(html(createElement(NewChat, { ...props, defaultAgentId: "gone" }))).toContain("<span>Friday</span>");
    const none = html(createElement(NewChat, { ...props, agents: [] }));
    expect(none).toContain("<span>No Agents</span>");
    expect(none).toMatch(/<button[^>]*aria-haspopup="menu"[^>]*disabled/);
  });

  test("offers the folder at the end of the To: line, and its empty thread says nothing", () => {
    const out = html(createElement(NewChat, props));
    expect(out).toMatch(/<button[^>]*title="Choose Folder"[^>]*>Choose Folder…<\/button>/);
    expect(out).not.toContain("nothing here yet");
    expect(out).not.toContain("loading the thread");
  });
});
