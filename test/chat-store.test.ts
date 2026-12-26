import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import type { ChatClient } from "../core/attention/chat-client.ts";
import { ChatStore, HISTORY_PAGE, type ChatStoreHost } from "../core/attention/chat-store.ts";
import { sentKey } from "../core/attention/sent-replies.ts";
import type { ChatEvent, ConversationInfo, Digest } from "../core/attention/model.ts";
import type { Runtime } from "../core/attention/protocol.ts";
import type { ChatEngineView } from "../core/models.ts";
import type { OutsideChange, OutsideWrite } from "../core/frame-types.ts";
import { call, piece } from "./fixtures/chat-events.ts";
import { must } from "./fixtures/must.ts";
import { MAIN_CHAT_ID } from "../core/chat-scope.ts";

const ADA: Runtime = { agent_id: "ada", conversation_id: "c1" };
const ENGINE: ChatEngineView = { agent: "claude", name: "Claude Code", model: "sonnet", modes: [], commands: [] };

const row = (id: string, at: string): ConversationInfo & Digest => ({
  id,
  agent_id: "ada",
  agent_name: "Ada",
  title: id,
  last_message_at: at,
  archived: false,
  last_role: "assistant",
  last_assistant_text: "",
  last_ask: null,
});

function daemon(rows: Array<ConversationInfo & Digest> = [row("c1", "2026-10-29T10:00:00Z")]) {
  let hear: (rt: Runtime, events: ChatEvent[]) => void = () => {};
  let reopened: () => void = () => {};
  const sent: string[] = [];
  const sentContexts: Array<string | undefined> = [];
  const started: string[] = [];
  const settled: string[][] = [];
  const answers = { approval: true, fails: null as string | null, noList: false };
  const updates: Array<[string, Record<string, unknown>, string | undefined]> = [];
  const outside: Array<[string, string, string | null]> = [];
  const refuse = { outside: null as string | null };
  const handoffs: Array<[string, string, string | null, string | null]> = [];
  const moves: unknown[] = [];
  const replies: Array<[string, string, string, string, string | null]> = [];
  const replyExtras: unknown[] = [];
  const replyAnswer = { refused: null as string | null, thenError: null as string | null };
  const writes: unknown[][] = [];
  const reacted: unknown[][] = [];
  const readEnds = { value: false };
  const change = (move: OutsideWrite, ended: boolean): OutsideChange => ({
    move,
    messages: [{ message_id: "m1", labels_added: [], labels_removed: ["INBOX"] }],
    ended,
    was_unread: true,
  });
  const write = (move: OutsideWrite, accountId: string, threadId: string, home: string | null, labels?: string[]) => {
    if (refuse.outside) return Promise.reject(new Error(refuse.outside));
    writes.push([move, accountId, threadId, home, ...(labels ? [labels] : [])]);
    return Promise.resolve(change(move, move === "read" && readEnds.value));
  };
  const client = {
    replyOutside: (accountId: string, threadId: string, text: string, then: string, home: string | null, extra: unknown) => {
      if (replyAnswer.refused) return Promise.reject(new Error(replyAnswer.refused));
      replies.push([accountId, threadId, text, then, home]);
      replyExtras.push(extra);
      const ended = then === "archive" && !replyAnswer.thenError;
      return Promise.resolve({
        sent: true,
        then_error: replyAnswer.thenError,
        change: replyAnswer.thenError ? null : { move: then === "later" ? "unread" : then, messages: [], ended, was_unread: true },
      });
    },
    moveOutside: (accountId: string, threadId: string, move: unknown, home: string | null) =>
      refuse.outside ? Promise.reject(new Error(refuse.outside)) : Promise.resolve(void moves.push([accountId, threadId, move, home])),
    handoffPropose: (accountId: string, threadId: string) =>
      Promise.resolve({ account_id: accountId, thread_id: threadId, owner_agent_id: "ada", proposed: { kind: "new", title: "hi" }, choices: [], note: null }),
    handoff: (accountId: string, threadId: string, conversationId: string | null, home: string | null) =>
      refuse.outside
        ? Promise.reject(new Error(refuse.outside))
        : Promise.resolve((handoffs.push([accountId, threadId, conversationId, home]), { agent_id: "ada", conversation_id: conversationId ?? "c-new" })),
    archiveOutside: (accountId: string, threadId: string, home: string | null) =>
      refuse.outside ? Promise.reject(new Error(refuse.outside)) : (outside.push([accountId, threadId, home]), Promise.resolve(change("archive", true))),
    markReadOutside: (accountId: string, threadId: string, home: string | null) => write("read", accountId, threadId, home),
    markUnreadOutside: (accountId: string, threadId: string, home: string | null) => write("unread", accountId, threadId, home),
    labelOutside: (accountId: string, threadId: string, labels: string[], home: string | null) => write("label", accountId, threadId, home, labels),
    restoreOutside: (accountId: string, threadId: string, c: unknown, home: string | null) =>
      refuse.outside ? Promise.reject(new Error(refuse.outside)) : Promise.resolve(void writes.push(["restore", accountId, threadId, home, c])),
    reactOutside: (accountId: string, threadId: string, messageId: string, name: string, on: boolean, home: string | null) =>
      Promise.resolve(void reacted.push([accountId, threadId, messageId, name, on, home])),
    searchEmoji: (accountId: string, query: string, home: string | null) => Promise.resolve((reacted.push(["search", accountId, query, home]), [])),
    labelsOutside: (accountId: string) =>
      refuse.outside ? Promise.reject(new Error(refuse.outside)) : Promise.resolve([{ id: `${accountId}:L1`, name: "Clients", type: "user" }]),
    updateConversation: (id: string, body: Record<string, unknown>, agentId?: string) => Promise.resolve(void updates.push([id, body, agentId])),
    onStatus: () => () => {},
    onChat: (fn: typeof hear) => ((hear = fn), () => {}),
    onListsStale: () => () => {},
    onReopened: (fn: () => void) => ((reopened = fn), () => {}),
    serverInfo: () => Promise.resolve({ version: "1", protocol: 1, commands: [] }),
    listAgents: () =>
      Promise.resolve([
        { id: "ada", name: "Ada" },
        { id: "pass", name: "pass", hidden: true },
      ]),
    isSubscribed: (rt: Runtime) => started.includes(rt.conversation_id),
    runtimeStart: (rt: Runtime) => Promise.resolve(void started.push(rt.conversation_id)),
    sendUserMessage: (_rt: Runtime, text: string, _images?: unknown, context?: string) =>
      answers.fails ? Promise.reject(new Error(answers.fails)) : Promise.resolve(void (sent.push(text), sentContexts.push(context))),
    resendOutside: (accountId: string, threadId: string, outboxId: string) =>
      answers.fails
        ? Promise.reject(new Error(answers.fails))
        : (settled.push(["resend", accountId, threadId, outboxId]), Promise.resolve({ sent: true, then_error: null, change: null })),
    discardOutside: (accountId: string, outboxId: string) => (settled.push(["discard", accountId, outboxId]), Promise.resolve(true)),
    respondApproval: () => (answers.fails ? Promise.reject(new Error(answers.fails)) : Promise.resolve(answers.approval)),
    changeFolder: () => Promise.resolve(),
    labels: { get: () => Promise.resolve({ labels: [] }) },
    close: () => {},
  };
  const host: ChatStoreHost = {
    markSeen: () => {},
    listConversations: () => Promise.resolve(answers.noList ? null : rows),
  };
  const store = new ChatStore(host);
  const stop = store.connect(client as unknown as ChatClient);
  const events = (...e: ChatEvent[]) => hear(ADA, e);
  return {
    store,
    stop,
    events,
    eventsFor: (rt: Runtime, ...e: ChatEvent[]) => hear(rt, e),
    reopen: () => reopened(),
    host,
    settled,
    sent,
    sentContexts,
    started,
    answers,
    updates,
    outside,
    refuse,
    handoffs,
    moves,
    replies,
    replyExtras,
    replyAnswer,
    writes,
    reacted,
    readEnds,
  };
}

const flush = () => vi.advanceTimersByTimeAsync(200);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the chat store (plan 052)", () => {
  test("connecting reads the shown agents and the list newest first, and follows the newest chats", async () => {
    const d = daemon([row("old", "2026-10-01T00:00:00Z"), row("new", "2026-10-28T00:00:00Z")]);
    await flush();
    const snap = d.store.getSnapshot();
    expect(snap.agents.map((a) => a.id)).toEqual(["ada"]);
    expect(snap.agentsLoaded).toBe(true);
    expect(snap.conversations.map((c) => c.id)).toEqual(["new", "old"]);
    expect(d.started).toEqual(["new", "old"]);
    d.store.reload();
    await flush();
    expect(d.store.getSnapshot()).toBe(snap);
    d.stop();
    expect(d.store.getSnapshot().status).toBe("off");
  });

  test("a message typed while an agent works waits for the turn's end, then goes out once", async () => {
    const d = daemon();
    await flush();
    d.events({ kind: "device", engine: ENGINE }, { kind: "loop", state: "running" });
    d.store.send(ADA, "and the tests");
    await flush();
    expect(d.sent).toEqual([]);
    d.events({ kind: "loop", state: "idle" });
    await flush();
    expect(d.sent).toEqual(["and the tests"]);
    d.events({ kind: "loop", state: "idle" });
    await flush();
    expect(d.sent).toEqual(["and the tests"]);
  });

  test("a new approval is reported once; deciding it clears the card, which comes back when the daemon refuses", async () => {
    const d = daemon();
    await flush();
    d.events({ kind: "approval", request_id: "r1", tool_name: "bash", input: {} });
    d.events({ kind: "step", step: piece("still thinking") });
    await flush();
    const face = () => d.store.getSnapshot().live.get("ada/c1")?.pending?.requestId ?? null;
    expect(face()).toBe("r1");
    d.answers.approval = false;
    d.store.decide(ADA, "r1", "allow");
    expect(d.store.getSnapshot().live.get("ada/c1")?.pending).toBeNull();
    await flush();
    expect(face()).toBe("r1");
  });

  test("a decision whose request fails puts the card back: the agent still waits on it", async () => {
    const d = daemon();
    await flush();
    d.events({ kind: "approval", request_id: "r1", tool_name: "bash", input: {} });
    await flush();
    d.answers.fails = "the link to loki closed before it answered";
    d.store.decide(ADA, "r1", "allow");
    expect(d.store.getSnapshot().live.get("ada/c1")?.pending).toBeNull();
    await flush();
    expect(d.store.getSnapshot().live.get("ada/c1")?.pending?.requestId).toBe("r1");
  });

  test("a message whose send fails says so in its chat", async () => {
    const d = daemon();
    await flush();
    d.answers.fails = "no answer from the mod";
    d.store.send(ADA, "hello", []);
    await flush();
    expect(d.sent).toEqual([]);
    expect(d.store.getSnapshot().live.get("ada/c1")?.error).toBe("this message may not have been sent: no answer from the mod");
  });

  test("a list that gets no answer leaves the Inbox as it was, and is asked for again in a few seconds", async () => {
    const d = daemon();
    await flush();
    expect(d.store.getSnapshot().conversations.map((c) => c.id)).toEqual(["c1"]);
    d.answers.noList = true;
    d.store.reload();
    await flush();
    expect(d.store.getSnapshot().conversations.map((c) => c.id)).toEqual(["c1"]);
    expect(d.store.getSnapshot().listed).toBe(true);
    d.answers.noList = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(d.store.getSnapshot().conversations.map((c) => c.id)).toEqual(["c1"]);
  });

  test("after the socket comes back, a thread that was read is read again: what settled meanwhile shows without leaving the chat", async () => {
    const d = daemon();
    const pages: Array<Array<{ role: "user" | "assistant"; text: string; at: string }>> = [[{ role: "user", text: "hello", at: "2026-10-29T10:00:00Z" }]];
    let asked = 0;
    d.host.loadLocalHistory = () => Promise.resolve({ rows: pages[Math.min(asked++, pages.length - 1)] ?? [], start: 0, more: false });
    await flush();
    await d.store.loadThread(ADA);
    expect(d.store.threadRows("ada", "c1")?.map((r) => r.text)).toEqual(["hello"]);
    pages.push([...(pages[0] ?? []), { role: "assistant", text: "hi, Ada here", at: "2026-10-29T10:00:05Z" }]);
    d.reopen();
    await flush();
    expect(asked).toBe(2);
    expect(d.store.threadRows("ada", "c1")?.map((r) => r.text)).toEqual(["hello", "hi, Ada here"]);
  });

  test("a thread loads one page, and asks for nothing older before it has one", async () => {
    const d = daemon();
    const asked: Array<[number | undefined, number | undefined]> = [];
    d.host.loadLocalHistory = (_a, _c, limit, before) => {
      asked.push([limit, before]);
      return Promise.resolve({ rows: [{ role: "user", text: "hello", at: "2026-10-29T10:00:00Z" }], start: 0, more: false });
    };
    await flush();
    d.store.loadOlder(ADA);
    await flush();
    expect(asked).toEqual([]);
    await d.store.loadThread(ADA);
    expect(asked).toEqual([[HISTORY_PAGE, undefined]]);
    expect(d.store.threadRows("ada", "c1")?.map((r) => r.text)).toEqual(["hello"]);
  });

  test("a mail reply that did not go is sent again or let go on its account's Mac, with why when that fails", async () => {
    const d = daemon();
    await flush();
    const card = { home: "mac-mini", outside: { account_id: "gmail:ada@acme.com", thread_id: "t1" } } as Pick<ConversationInfo, "outside" | "home">;
    expect(await d.store.settleUnsent(card, "o3-abcdefgh", "resend")).toBeNull();
    expect(await d.store.settleUnsent(card, "o3-abcdefgh", "discard")).toBeNull();
    expect(d.settled).toEqual([
      ["resend", "gmail:ada@acme.com", "t1", "o3-abcdefgh"],
      ["discard", "gmail:ada@acme.com", "o3-abcdefgh"],
    ]);
    d.answers.fails = "the link to loki closed before it answered";
    expect(await d.store.settleUnsent(card, "o3-abcdefgh", "resend")).toBe("the link to loki closed before it answered");
    expect(await d.store.settleUnsent({}, "o3-abcdefgh", "resend")).toBe("this card is not from an account");
  });

  test("a call's input growing tells the threads on screen without moving the snapshot", async () => {
    const d = daemon();
    await flush();
    d.events({ kind: "loop", state: "running" }, { kind: "step", step: call("bash", "t1", { command: "ls" }) });
    await flush();
    const snap = d.store.getSnapshot();
    let told = 0;
    d.store.watchThreads(() => (told += 1));
    d.events({ kind: "step", step: call("bash", "t1", { command: "ls -la" }) });
    await flush();
    expect(told).toBe(1);
    expect(d.store.getSnapshot()).toBe(snap);
    expect(d.store.threadRows("ada", "c1")?.length).toBeGreaterThan(0);
  });

  test("a folder change resolves on the daemon's new folder, or with its refusal, leaving the chat's error alone", async () => {
    const d = daemon();
    await flush();
    const moved = d.store.changeFolder(ADA, "/work/b/");
    await flush();
    d.events({ kind: "device", cwd: "/work/b" });
    expect(await moved).toBeNull();
    const refused = d.store.changeFolder(ADA, "/nowhere");
    await flush();
    d.events({ kind: "error", message: "Not a directory: /nowhere" });
    expect(await refused).toBe("Not a directory: /nowhere");
    expect(d.store.getSnapshot().live.get("ada/c1")?.error ?? null).toBeNull();
  });

  test("a main chat can be neither archived nor renamed, and nothing reaches the daemon", async () => {
    const d = daemon();
    await flush();
    expect(await d.store.archiveConversation(MAIN_CHAT_ID, true, "flow", "ada")).toBe("a main chat cannot be archived");
    expect(await d.store.renameConversation(MAIN_CHAT_ID, "x")).toBe("a main chat cannot be renamed");
    expect(d.updates).toEqual([]);
    d.stop();
  });

  test("an archive names the chat's agent to the daemon and takes the chat off the list", async () => {
    const d = daemon();
    await flush();
    expect(await d.store.archiveConversation("c1", true, "flow", "ada")).toBeNull();
    expect(d.updates).toEqual([["c1", { archived: true }, "ada"]]);
    expect(d.store.getSnapshot().conversations).toEqual([]);
    d.stop();
  });

  test("while not connected each call says so, and nothing is sent", async () => {
    const store = new ChatStore({ markSeen: () => {}, listConversations: () => Promise.resolve([]) });
    expect(await store.renameConversation("c1", "x")).toBe("not connected to loki's daemon");
    expect(await store.createAgent({ name: "Bo" })).toEqual({ error: "not connected to loki's daemon" });
    expect(await store.updateModel(ADA, { id: "x", handle: "x" })).toEqual({ applied: null, error: "not connected to loki's daemon" });
    expect(await store.loadProviders()).toEqual([]);
  });

  test("an outside card is archived in its account on its home Mac, never as a chat, and is not opened as one; a refusal keeps it", async () => {
    const card: ConversationInfo & Digest = {
      ...row("t1#1", "2026-11-04T09:00:00Z"),
      kind: "outside",
      agent_id: "account:gmail:ada@acme.com",
      home: "mac-mini",
      outside: {
        account_id: "gmail:ada@acme.com",
        provider: "gmail",
        account_label: "ada@acme.com",
        thread_id: "t1",
        generation: 1,
        owner_agent_id: "ada",
        owner_name: "Ada",
        sender: "Grace",
        sender_address: "grace@acme.com",
        subject: "hi",
        lines: ["hi"],
        newest_message_id: "m1",
        newest_at: "2026-11-04T09:00:00Z",
        handoff_conversation_id: null,
        disconnected: null,
        unread_out_there: true,
      },
    };
    const d = daemon([row("c1", "2026-10-29T10:00:00Z"), card]);
    await flush();
    expect(d.started).toEqual(["c1"]);
    d.refuse.outside = "Gmail is out of reach";
    expect(await d.store.archiveOutside(card)).toEqual({ change: null, error: "Gmail is out of reach" });
    expect(d.store.getSnapshot().conversations.map((c) => c.id)).toContain("t1#1");
    d.refuse.outside = null;
    expect(await d.store.archiveOutside(card)).toMatchObject({ change: { move: "archive", ended: true }, error: null });
    expect(d.outside).toEqual([["gmail:ada@acme.com", "t1", "mac-mini"]]);
    expect(d.updates).toEqual([]);
    expect(d.store.getSnapshot().conversations.map((c) => c.id)).toEqual(["c1"]);

    d.store.moveOutside(card, { action: "archive", via: "key", dwell_ms: 900 });
    d.refuse.outside = "out of reach";
    d.store.moveOutside(card, { action: "next", via: "key", dwell_ms: 1 });
    await flush();
    expect(d.moves).toEqual([["gmail:ada@acme.com", "t1", { action: "archive", via: "key", dwell_ms: 900 }, "mac-mini"]]);
  });

  test("a reply on an outside card is sent with the key's move; archive ends the card, read and later keep it, a refused send says why", async () => {
    const card: ConversationInfo & Digest = {
      ...row("t1#1", "2026-11-04T09:00:00Z"),
      kind: "outside",
      agent_id: "account:gmail:ada@acme.com",
      home: "mac-mini",
      outside: {
        account_id: "gmail:ada@acme.com",
        provider: "gmail",
        account_label: "ada@acme.com",
        thread_id: "t1",
        generation: 1,
        owner_agent_id: "ada",
        owner_name: "Ada",
        sender: "Grace",
        sender_address: "grace@acme.com",
        subject: "hi",
        lines: ["hi"],
        newest_message_id: "m1",
        newest_at: "2026-11-04T09:00:00Z",
        handoff_conversation_id: null,
        disconnected: null,
        unread_out_there: true,
      },
    };
    const d = daemon([row("c1", "2026-10-29T10:00:00Z"), card]);
    await flush();
    const ids = () => d.store.getSnapshot().conversations.map((c) => c.id);
    d.replyAnswer.refused = "Gmail is out of reach";
    expect(await d.store.replyOutside(card, "hello", "archive")).toEqual({ sent: false, error: "Gmail is out of reach", change: null });
    expect(ids()).toContain("t1#1");
    d.replyAnswer.refused = null;
    expect(await d.store.replyOutside(card, "hello", "later")).toMatchObject({ sent: true, error: null, change: { move: "unread" } });
    expect(await d.store.replyOutside(card, "hello", "read")).toMatchObject({ sent: true, error: null, change: { move: "read" } });
    expect(ids()).toContain("t1#1");
    d.replyAnswer.thenError = "Gmail is out of reach";
    expect(await d.store.replyOutside(card, "hello", "archive")).toEqual({ sent: true, error: "Gmail is out of reach", change: null });
    expect(ids()).toContain("t1#1");
    d.replyAnswer.thenError = null;
    expect(await d.store.replyOutside(card, "hello", "archive")).toMatchObject({ sent: true, error: null, change: { ended: true } });
    expect(ids()).toEqual(["c1"]);
    expect(d.replies.map((r) => r[3])).toEqual(["later", "read", "archive", "archive"]);
    expect(d.replies[0]).toEqual(["gmail:ada@acme.com", "t1", "hello", "later", "mac-mini"]);
    const key = sentKey("gmail:ada@acme.com", "t1");
    expect(d.store.sent.get(key).replies).toEqual([]);
    const going = d.store.replyOutside(card, " see you ", "stay");
    expect(d.store.sent.get(key).replies).toMatchObject([{ text: "see you", gone: false }]);
    await going;
    expect(d.store.sent.get(key)).toMatchObject({ went: 1, replies: [{ text: "see you", gone: true }] });
    d.replyAnswer.refused = "Gmail is out of reach";
    await d.store.replyOutside(card, "again", "stay");
    expect(d.store.sent.get(key)).toMatchObject({ went: 1, replies: [{ text: "see you" }] });
    d.replyAnswer.refused = null;
    await d.store.replyOutside(card, "in there", "stay", { thread_ts: "1731.2" });
    expect(d.store.sent.get(sentKey("gmail:ada@acme.com", "t1", "1731.2")).replies).toMatchObject([{ text: "in there" }]);
    expect(d.store.sent.get(key).replies).toHaveLength(1);
  });

  test("read, unread and label are written back on the card's home Mac with what they changed; a read that ends the card drops it; restore brings it back", async () => {
    const card: ConversationInfo & Digest = {
      ...row("t1#1", "2026-11-04T09:00:00Z"),
      kind: "outside",
      agent_id: "account:gmail:ada@acme.com",
      home: "mac-mini",
      outside: {
        account_id: "gmail:ada@acme.com",
        provider: "gmail",
        account_label: "ada@acme.com",
        thread_id: "t1",
        generation: 1,
        owner_agent_id: "ada",
        owner_name: "Ada",
        sender: "Grace",
        sender_address: "grace@acme.com",
        subject: "hi",
        lines: ["hi"],
        newest_message_id: "m1",
        newest_at: "2026-11-04T09:00:00Z",
        handoff_conversation_id: null,
        disconnected: null,
        unread_out_there: true,
      },
    };
    const d = daemon([row("c1", "2026-10-29T10:00:00Z"), card]);
    await flush();
    const ids = () => d.store.getSnapshot().conversations.map((c) => c.id);

    d.refuse.outside = "Gmail is out of reach";
    expect(await d.store.markReadOutside(card)).toEqual({ change: null, error: "Gmail is out of reach" });
    expect(await d.store.labelsOf(card)).toBe("Gmail is out of reach");
    expect(ids()).toContain("t1#1");
    d.refuse.outside = null;

    const read = await d.store.markReadOutside(card);
    expect(read).toMatchObject({ change: { move: "read", ended: false }, error: null });
    expect(await d.store.markUnreadOutside(card)).toMatchObject({ change: { move: "unread" }, error: null });
    expect(await d.store.labelOutside(card, ["L1"])).toMatchObject({ change: { move: "label" }, error: null });
    expect(await d.store.labelsOf(card)).toEqual([{ id: "gmail:ada@acme.com:L1", name: "Clients", type: "user" }]);
    expect(ids()).toContain("t1#1");

    d.readEnds.value = true;
    const ended = await d.store.markReadOutside(card);
    expect(ids()).toEqual(["c1"]);
    if (!ended.change) throw new Error("the read wrote nothing");
    expect(await d.store.restoreOutside(card, ended.change)).toBeNull();
    await flush();
    expect(ids()).toContain("t1#1");
    expect(d.writes.map((w) => w[0])).toEqual(["read", "unread", "label", "read", "restore"]);
    expect(d.writes[2]).toEqual(["label", "gmail:ada@acme.com", "t1", "mac-mini", ["L1"]]);
    expect(d.writes[4]).toEqual(["restore", "gmail:ada@acme.com", "t1", "mac-mini", ended.change]);
  });

  test("handing an outside card off asks the Mac its account lives on; done, the card leaves; refused, it stays with the reason", async () => {
    const card: ConversationInfo & Digest = {
      ...row("t1#1", "2026-11-04T09:00:00Z"),
      kind: "outside",
      agent_id: "account:gmail:ada@acme.com",
      home: "mac-mini",
      outside: {
        account_id: "gmail:ada@acme.com",
        provider: "gmail",
        account_label: "ada@acme.com",
        thread_id: "t1",
        generation: 1,
        owner_agent_id: "ada",
        owner_name: "Ada",
        sender: "Grace",
        sender_address: "grace@acme.com",
        subject: "hi",
        lines: ["hi"],
        newest_message_id: "m1",
        newest_at: "2026-11-04T09:00:00Z",
        handoff_conversation_id: null,
        disconnected: null,
        unread_out_there: true,
      },
    };
    const d = daemon([row("c1", "2026-10-29T10:00:00Z"), card]);
    await flush();
    expect(await d.store.handoffPropose(card)).toMatchObject({ proposed: { kind: "new", title: "hi" } });
    d.refuse.outside = "Gmail wants a new sign-in: Preferences › Accounts";
    expect(await d.store.handoff(card, null)).toBe("Gmail wants a new sign-in: Preferences › Accounts");
    expect(d.store.getSnapshot().conversations.map((c) => c.id)).toContain("t1#1");
    d.refuse.outside = null;
    expect(await d.store.handoff(card, "c1")).toBeNull();
    expect(d.handoffs).toEqual([["gmail:ada@acme.com", "t1", "c1", "mac-mini"]]);
    expect(d.store.getSnapshot().conversations.map((c) => c.id)).not.toContain("t1#1");
  });

  const ticket = (): ConversationInfo & Digest => ({
    ...row("10001#1", "2026-11-10T09:00:00Z"),
    kind: "outside",
    agent_id: "account:jira:acme.atlassian.net:acc-me",
    home: "mac-mini",
    outside: {
      account_id: "jira:acme.atlassian.net:acc-me",
      provider: "jira",
      account_label: "acme.atlassian.net",
      thread_id: "10001",
      generation: 1,
      owner_agent_id: "ada",
      owner_name: "Ada",
      sender: "Ada Lovelace",
      sender_address: null,
      subject: "Rotate the keys",
      place: "OPS-7",
      lines: ["Can you look?"],
      newest_message_id: "2026-11-10T09:00:00.000Z:c000000030001",
      newest_at: "2026-11-10T09:00:00Z",
      handoff_conversation_id: null,
      disconnected: null,
      unread_out_there: true,
    },
  });

  test("a person picked from a Slack card's @ list goes with its reply as a mention; the same name typed by hand does not (R23)", async () => {
    const jira = ticket();
    const card = { ...jira, outside: { ...must(jira.outside, "the card's account"), account_id: "slack:T1:U0", provider: "slack" as const } };
    const d = daemon([row("c1", "2026-10-29T10:00:00Z")]);
    await flush();
    await d.store.replyOutside(card, "@Grace Lee can you look", "stay");
    expect(d.replyExtras.at(-1)).toMatchObject({ mentions: [] });
    d.store.pickPerson(card, { id: "U5", handle: "grace", name: "Grace Lee", avatar: null });
    await d.store.replyOutside(card, "@Grace Lee can you look", "stay");
    expect(d.replyExtras.at(-1)).toMatchObject({ mentions: [{ display: "Grace Lee", id: "U5", address: null }] });
    await d.store.replyOutside(card, "can you look", "stay");
    expect(d.replyExtras.at(-1)).toMatchObject({ mentions: [] });
  });

  test("a mail card reacts through its Mac as a Slack card does; a Jira card is refused before asking (plan 2026-11-23-1800, U6)", async () => {
    const jira = ticket();
    const mail = {
      ...jira,
      outside: { ...must(jira.outside, "the card's account"), account_id: "gmail:ada@acme.com", provider: "gmail" as const, thread_id: "t1" },
    };
    const d = daemon([row("c1", "2026-10-29T10:00:00Z")]);
    await flush();
    expect(await d.store.reactOutside(mail, "m1", "+1", true)).toBeNull();
    expect(await d.store.searchEmoji(mail, "thumbs")).toEqual([]);
    expect(await d.store.reactOutside(jira, "c1", "+1", true)).toBe("a Jira comment takes no reaction");
    expect(await d.store.searchEmoji(jira, "thumbs")).toBe("a Jira comment takes no reaction");
    expect(d.reacted).toEqual([
      ["gmail:ada@acme.com", "t1", "m1", "+1", true, "mac-mini"],
      ["search", "gmail:ada@acme.com", "thumbs", "mac-mini"],
    ]);
  });

  test("a Jira card is never archived: the store refuses before asking its Mac, and the card stays (R19, KTD12)", async () => {
    const card = ticket();
    const d = daemon([row("c1", "2026-10-29T10:00:00Z"), card]);
    await flush();
    expect(await d.store.archiveOutside(card)).toEqual({ change: null, error: "a jira card ends with read" });
    expect(d.outside).toEqual([]);
    expect(d.store.getSnapshot().conversations.map((c) => c.id)).toContain("10001#1");
  });

  test("a comment sent alone on a Jira card keeps it in the list (plan 2026-11-10-1451, U7)", async () => {
    const card = ticket();
    const d = daemon([row("c1", "2026-10-29T10:00:00Z"), card]);
    await flush();
    expect(await d.store.replyOutside(card, "On it", "stay")).toMatchObject({ sent: true, error: null });
    expect(d.replies).toEqual([["jira:acme.atlassian.net:acc-me", "10001", "On it", "stay", "mac-mini"]]);
    expect(d.store.getSnapshot().conversations.map((c) => c.id)).toContain("10001#1");
  });

  test("Covers AE8. a Jira card handed off stays in the list", async () => {
    const card = ticket();
    const d = daemon([row("c1", "2026-10-29T10:00:00Z"), card]);
    await flush();
    expect(await d.store.handoff(card, "c1")).toBeNull();
    expect(d.handoffs).toEqual([["jira:acme.atlassian.net:acc-me", "10001", "c1", "mac-mini"]]);
    expect(d.store.getSnapshot().conversations.map((c) => c.id)).toContain("10001#1");
  });

  test("prefetchThread loads an unread thread once and skips redundant reads", async () => {
    const d = daemon();
    let reads = 0;
    d.host.loadLocalHistory = () => {
      reads++;
      return Promise.resolve({ rows: [{ role: "user", text: "hi", at: "2026-10-29T10:00:00Z" }], start: 0, more: false });
    };
    await flush();
    await Promise.all([d.store.prefetchThread(ADA), d.store.prefetchThread(ADA)]);
    await d.store.prefetchThread(ADA);
    expect(reads).toBe(1);
    expect(d.store.threadRows("ada", "c1")?.map((r) => r.text)).toEqual(["hi"]);
  });

  test("subagent threads stay loaded across conversation list reloads and re-read on reconnect", async () => {
    const rows = [row("c1", "2026-10-29T10:00:00Z")];
    const d = daemon(rows);
    const worker: Runtime = { agent_id: "ada", conversation_id: "c1~subagent~kestrel" };
    let workerReads = 0;
    d.host.loadLocalHistory = (_a, convId) => {
      if (convId === worker.conversation_id) workerReads++;
      return Promise.resolve({ rows: [{ role: "assistant", text: `read-${workerReads}`, at: "2026-10-29T10:00:05Z" }], start: 0, more: false });
    };
    await flush();
    await d.store.loadThread(worker);
    expect(d.store.threadRows("ada", worker.conversation_id)?.map((r) => r.text)).toEqual(["read-1"]);

    // Live subagent updates must not schedule an unknown-chat reload or be wiped when another chat arrives.
    d.eventsFor(worker, { kind: "loop", state: "running" });
    rows.push(row("c2", "2026-10-29T10:01:00Z"));
    d.store.reload();
    await flush();
    expect(d.store.threadRows("ada", worker.conversation_id)?.map((r) => r.text)).toEqual(["read-1"]);

    // Socket reopen still refreshes open subagent threads from history.
    d.reopen();
    await flush();
    expect(workerReads).toBe(2);
    expect(d.store.threadRows("ada", worker.conversation_id)?.map((r) => r.text)).toEqual(["read-2"]);

    // Archiving or dropping the parent chat prunes child subagent keys as well.
    await d.store.archiveConversation("c1", true, undefined, "ada");
    expect(d.store.threadRows("ada", worker.conversation_id)).toBeUndefined();
  });

  test("switching a chat's harness clears cached env notes so desk and label context re-attaches on the next send", async () => {
    const d = daemon();
    await flush();
    const env = { desk: "desk-1", labels: ["Urgent"] };
    d.store.send(ADA, "first", [], env);
    await flush();
    d.store.send(ADA, "second", [], env);
    await flush();
    expect(d.sentContexts[0]).toContain("desk-1");
    expect(d.sentContexts[0]).toContain("Urgent");
    expect(d.sentContexts[1]).toBeUndefined();

    d.events({ kind: "device", engine: ENGINE });
    d.store.send(ADA, "after switch", [], env);
    await flush();
    expect(d.sentContexts[2]).toContain("desk-1");
    expect(d.sentContexts[2]).toContain("Urgent");
  });
});
