import { describe, expect, test } from "bun:test";
import { applyChatEvent, chatStatusOf, emptyLive } from "../core/attention/model.ts";
import { commandIdOf, foldSteps, ownSendKey, ThreadModel, type HistoryRow, type Step } from "../core/attention/thread.ts";
import { leanPage, LEAN_DETAIL_MAX, LEAN_LINE_MAX, type TranscriptRow } from "../core/attention/transcript.ts";
import { suggestedMark, switchedMark } from "../core/harness.ts";
import { approval, call, piece, push, result, said, user } from "./fixtures/chat-events.ts";
import { must } from "./fixtures/must.ts";

const at0 = "2026-09-05T08:00:00Z";
const tools = (rows: TranscriptRow[] | undefined) => (rows ?? []).filter((r) => r.role === "tool");
const rowsOf = (thread: ThreadModel) => must(thread.rows(), "the thread's rows");

describe("history as a thread", () => {
  test("history steps fold into a readable thread: markup stripped, machinery as events", () => {
    const t = foldSteps([
      user("<system-reminder>x</system-reminder>go", at0),
      call("Bash", null, undefined, at0),
      user("<task-notification><task-id>b1</task-id><status>completed</status><summary>ran</summary><result>a &gt; b</result></task-notification>", at0),
      said("Done.", at0),
    ]);
    expect(t.map((m) => `${m.role}:${m.text}`)).toEqual(["user:go", "tool:Bash", "event:background task b1 completed", "assistant:Done."]);
    expect(t[2]).toMatchObject({ summary: "ran", detail: "a > b" });
  });

  test("a background notice's row keeps the full command beside its description", () => {
    const t = foldSteps([
      user(
        "<task-notification><task-id>b2</task-id><status>completed</status><summary>Build the web app</summary><command>cd web &amp;&amp; bun run build</command><result>ok</result></task-notification>",
        at0,
      ),
    ]);
    expect(t[0]).toMatchObject({ role: "event", summary: "Build the web app", command: "cd web && bun run build" });
  });

  test("an old chat from Tasks' time reads cleanly: no <loki-tasks> markup, and its task_create call is a tool row (plan 049, U6)", () => {
    const t = foldSteps([
      user(
        "rotate the creds\n\n<loki-tasks>\nTasks assigned to this conversation on the user's task list (1):\n- lk-a1  P1  rotate SSO creds\n</loki-tasks>",
        at0,
      ),
      call("task_create", "t1", { title: "update the runbook" }, at0),
      result("t1", '{"filed":"lk-b2"}'),
      said("Filed lk-b2.", at0),
    ]);
    expect(t.map((m) => `${m.role}:${m.text}`)).toEqual(["user:rotate the creds", "tool:task_create", "assistant:Filed lk-b2."]);
    expect(t.some((m) => m.text.includes("loki-tasks"))).toBe(false);
  });

  test("history with times yields rows with times; history without yields rows without", () => {
    expect(foldSteps([user("hi", "2026-09-23T08:00:00Z"), said("hello", "2026-09-23T08:00:05Z")])).toEqual([
      { role: "user", text: "hi", at: "2026-09-23T08:00:00Z" },
      { role: "assistant", text: "hello", at: "2026-09-23T08:00:05Z" },
    ]);
    const bare = foldSteps([said("hello")]);
    expect(bare).toEqual([{ role: "assistant", text: "hello" }]);
    expect("at" in bare[0]).toBe(false);
  });

  test("a call is paired with its return by id; its approval request with the same id is the same row", () => {
    const rows = foldSteps([call("Bash", "c1", '{"command":"ls"}'), approval("Bash", "c1", '{"command":"ls"}'), result("c1", "a.ts", true)]);
    expect(rows).toEqual([{ role: "tool", text: "Bash · ls", tool: { name: "Bash", id: "c1", input: "ls", output: "a.ts", failed: true, error: "a.ts" } }]);
  });
});

describe("one row per tool call", () => {
  test("live, an approval request with its own id, or none, belongs to the call it asks about", () => {
    const l = emptyLive();
    push(l, call("AskUserQuestion", "t1"));
    push(l, approval("AskUserQuestion", "approval-9"));
    push(l, approval("AskUserQuestion", null));
    expect(tools(l.thread.rows()).length).toBe(1);
    push(l, piece("and again"));
    push(l, call("AskUserQuestion", "t2"));
    expect(tools(l.thread.rows()).length).toBe(2);
  });

  test("a second call of the same tool straight after the first is its own row, and gets its own result", () => {
    const rows = foldSteps([
      call("Read", "r1", { path: "a.ts" }),
      call("Read", "r2", { path: "b.ts" }),
      { kind: "result", id: "r2", output: "b", failed: false },
      { kind: "result", id: "r1", output: "a", failed: false },
    ]);
    expect(rows.map((r) => [r.text, r.tool?.output])).toEqual([
      ["Read · a.ts", "a"],
      ["Read · b.ts", "b"],
    ]);
  });

  test("an approval with no open call is a call; once something was said after a call, it is no longer open", () => {
    expect(tools(foldSteps([approval("Bash", "p1")]))).toMatchObject([{ tool: { name: "Bash", id: "p1" } }]);
    const rows = foldSteps([call("Bash", "c1"), { kind: "assistant", text: "one more", at: null }, approval("Bash", "p2")]);
    expect(tools(rows).map((r) => r.tool?.id)).toEqual(["c1", "p2"]);
    expect(tools(foldSteps([call("Bash", "c1"), { kind: "result", id: "c1", output: "ok", failed: false }, approval("Bash", "p3")])).length).toBe(2);
  });

  test("live, the input fills in as it streams and the result lands on its row", () => {
    const l = emptyLive();
    push(l, call("Bash", "c1", '{"comm'), "2026-09-26T09:00:00Z");
    expect(rowsOf(l.thread)[0].tool).toEqual({ name: "Bash", id: "c1" });
    push(l, call("Bash", "c1", 'and":"ls"}'), "2026-09-26T09:00:01Z");
    expect(rowsOf(l.thread)[0]).toMatchObject({ text: "Bash · ls", tool: { input: "ls" } });
    push(l, result("c1", "a.ts"), "2026-09-26T09:00:02Z");
    expect(rowsOf(l.thread)[0].tool).toEqual({ name: "Bash", id: "c1", input: "ls", output: "a.ts" });
  });

  test("the label and the input pick the same argument", () => {
    const [row] = foldSteps([call("Task", "t1", { description: "Explore the code", prompt: "Find where rows are built" })]);
    expect(row.text).toBe("Task · Find where rows are built");
    expect(row.tool).toMatchObject({ input: "Find where rows are built", description: "Explore the code" });
  });
});

describe("the live thread", () => {
  test("user, tool and assistant rows fold in order; own sends are not echoed twice; streaming settles", () => {
    const l = emptyLive();
    l.thread.own({ role: "user", text: "hello" }, "hello");
    push(l, user("hello"));
    expect(l.thread.rows()).toMatchObject([{ role: "user", text: "hello" }]);
    applyChatEvent(l, { kind: "loop", state: "running" });
    expect(chatStatusOf(l)).toBe("thinking");
    push(l, piece("Let me "));
    expect(chatStatusOf(l)).toBe("streaming");
    push(l, call("Bash", "t1"));
    push(l, call("Bash", "t1"));
    expect(l.thread.rows()).toMatchObject([
      { role: "user", text: "hello" },
      { role: "assistant", text: "Let me" },
      { role: "tool", text: "Bash" },
    ]);
    push(l, piece("done."));
    applyChatEvent(l, { kind: "loop", state: "idle" });
    expect(rowsOf(l.thread).at(-1)).toMatchObject({ role: "assistant", text: "done." });
    expect(l.lastAssistantText).toBe("done.");
    expect(chatStatusOf(l)).toBe("idle");
    push(l, user("from desktop"));
    expect(rowsOf(l.thread).at(-1)).toMatchObject({ role: "user", text: "from desktop" });
  });

  test("a loaded skill becomes an event row and harness desk markup is stripped; the user's own words stay a user row", () => {
    const l = emptyLive();
    push(l, user('build it\n\n<loki-desk desk="c">\n- moved "x" to (1, 2)\n</loki-desk>'));
    expect(l.thread.rows()).toMatchObject([{ role: "user", text: "build it" }]);
    const r = push(l, user('<skill_content name="unslop">\n# Unslop\n</skill_content>'));
    expect(r).toEqual({ changed: true, userSpoke: false });
    expect(rowsOf(l.thread)[1]).toMatchObject({ role: "event", text: "skill loaded", summary: "unslop", detail: "# Unslop" });
  });

  test("user, tool, event and settled assistant rows carry the time they arrived; the reply keeps the time it started", () => {
    const l = emptyLive();
    push(l, user("go"), "2026-09-23T09:00:00.000Z");
    push(l, piece("Let "), "2026-09-23T09:00:02.000Z");
    push(l, piece("me"), "2026-09-23T09:00:03.000Z");
    expect(rowsOf(l.thread).at(-1)).toMatchObject({ text: "Let me", at: "2026-09-23T09:00:02.000Z" });
    push(l, call("Bash", "t1"), "2026-09-23T09:00:04.000Z");
    l.thread.beginCommand("/reload", "2026-09-23T09:00:06.000Z");
    expect(rowsOf(l.thread).map((r) => [r.role, r.at])).toEqual([
      ["user", "2026-09-23T09:00:00.000Z"],
      ["assistant", "2026-09-23T09:00:02.000Z"],
      ["tool", "2026-09-23T09:00:04.000Z"],
      ["event", "2026-09-23T09:00:06.000Z"],
    ]);
    expect(l.thread.streaming).toBe(false);
  });

  test("an image you sent is known again in its echo, which carries the picture as an [image] line", () => {
    const t = new ThreadModel();
    t.own({ role: "user", text: "look", images: ["data:image/png;base64,x"] }, ownSendKey("look"));
    expect(t.apply({ kind: "user", raw: "look\n[image]", at: null }).spoke).toBe("look\n[image]");
    expect(rowsOf(t).length).toBe(1);
    t.own({ role: "user", text: "", images: ["data:image/png;base64,y"] }, ownSendKey(""));
    t.apply({ kind: "user", raw: "[image]", at: null });
    expect(rowsOf(t).map((r) => r.text)).toEqual(["look", ""]);
  });

  test("the agent starting to speak counts as a change even before any words arrive", () => {
    const l = emptyLive();
    expect(push(l, piece("")).changed).toBe(true);
    expect(l.lastRole).toBe("assistant");
  });

  test("the whole last reply, not the Inbox's digest of it", () => {
    const l = emptyLive();
    const long = "word ".repeat(400).trim();
    push(l, piece(long));
    expect(l.thread.lastReply()).toBe(long);
    applyChatEvent(l, { kind: "turn_end" });
    expect(l.thread.lastReply()).toBe(long);
    expect(must(l.lastAssistantText, "the last assistant text").length).toBe(700);
  });
});

describe("slash command rows", () => {
  test("commandIdOf reads the command however the line was written", () => {
    expect(commandIdOf("/reload")).toBe("reload");
    expect(commandIdOf("reload")).toBe("reload");
    expect(commandIdOf("/compact all")).toBe("compact");
    expect(commandIdOf("  /Reload ")).toBe("reload");
  });
  const at = "2026-09-23T09:00:00.000Z";
  test("a row the harness began with its own wording is finished by the app's: no second row, nothing left running", () => {
    const t = new ThreadModel();
    t.beginCommand("reload", at);
    expect(t.commandRunning("/reload")).toBe(true);
    t.finishCommand("/reload", true, "reloaded", at);
    expect(t.rows()).toHaveLength(1);
    expect(rowsOf(t)[0].summary).toBe("reloaded");
    expect(t.commandRunning("/reload")).toBe(false);
  });
  test("the newest running row of that command is the one finished; an unrelated command is not touched", () => {
    const t = new ThreadModel();
    t.beginCommand("/compact all", at);
    t.beginCommand("/reload", at);
    t.finishCommand("/reload", true, "done", at);
    expect(rowsOf(t).map((r) => r.summary)).toEqual(["Running", "done"]);
  });
  test("settleCommands after the link came back: /reload is the success case, anything else failed; nothing running is a no-op", () => {
    const t = new ThreadModel();
    t.beginCommand("reload", at);
    t.beginCommand("/compact", at);
    expect(t.settleCommands()).toBe(true);
    expect(rowsOf(t)[0].summary).toMatch(/^Reloaded/);
    expect(rowsOf(t)[1].summary).toBe("Failed");
    expect(rowsOf(t)[1].detail).toMatch(/link.*dropped/);
    expect(t.settleCommands()).toBe(false);
  });
  test("a command's start and end events become one event row: running, then the outcome", () => {
    const l = emptyLive();
    applyChatEvent(l, { kind: "command", phase: "start", input: "/reload" });
    expect(l.thread.rows()).toMatchObject([{ role: "event", text: "/reload", summary: "Running", event: "command" }]);
    applyChatEvent(l, { kind: "command", phase: "end", input: "/reload", output: "Reloaded 2 mods.", success: true });
    expect(l.thread.rows()).toMatchObject([{ role: "event", text: "/reload", summary: "Reloaded 2 mods.", detail: null }]);
    applyChatEvent(l, { kind: "command", phase: "start", input: "/compact all" });
    applyChatEvent(l, { kind: "command", phase: "end", input: "/compact all", output: "line one\nline two", success: false });
    expect(rowsOf(l.thread)[1]).toMatchObject({ role: "event", text: "/compact all", summary: "Failed", detail: "line one\nline two" });
    applyChatEvent(l, { kind: "command", phase: "start", input: "/doctor" });
    applyChatEvent(l, { kind: "command", phase: "end", input: "/doctor", output: "a memory review of this agent is already running", success: false });
    expect(rowsOf(l.thread).find((r) => r.text === "/doctor")).toMatchObject({
      summary: "Failed: a memory review of this agent is already running",
      detail: null,
    });
    applyChatEvent(l, { kind: "command", phase: "end", input: "/clear", output: "Cleared.", success: true });
    expect(rowsOf(l.thread).find((r) => r.text === "/clear")).toMatchObject({ role: "event", text: "/clear", summary: "Cleared.", detail: null });
  });
});

describe("pages by position (plan 033)", () => {
  const thread = (n: number): HistoryRow[] =>
    Array.from({ length: n }, (_, i) =>
      i % 5 === 4
        ? {
            role: "tool" as const,
            text: `Read · ${i}`,
            tool: { name: "Read", id: `t${i}`, input: `${i}.ts` },
            at: `2026-10-25T09:${String(i % 60).padStart(2, "0")}:00.000Z`,
          }
        : { role: i % 2 ? ("assistant" as const) : ("user" as const), text: `row ${i}`, at: `2026-10-25T09:${String(i % 60).padStart(2, "0")}:00.000Z` },
    );
  const texts = (t: ThreadModel) => rowsOf(t).map((r) => r.text);

  test("an older page goes in front, and the rows since the last page stay after it", () => {
    const all = thread(30);
    const t = new ThreadModel();
    t.load(all.slice(20), 20);
    t.own({ role: "user", text: "just sent", at: "2026-10-25T10:00:00.000Z" }, "just sent");
    expect(t.firstPosition).toBe(20);
    t.prepend(all.slice(10, 20), 10);
    expect(t.firstPosition).toBe(10);
    t.prepend(all.slice(0, 10), 0);
    expect(t.firstPosition).toBe(0);
    expect(texts(t)).toEqual([...all.map((r) => r.text), "just sent"]);
  });

  test("a page that overlaps what is loaded adds only the rows before it", () => {
    const all = thread(20);
    const t = new ThreadModel();
    t.load(all.slice(10), 10);
    t.prepend(all.slice(5, 15), 5);
    expect(texts(t)).toEqual(all.slice(5).map((r) => r.text));
  });

  test("opening again: the newest page keeps the older pages in front, and unchanged rows keep their objects", () => {
    const all = thread(30);
    const t = new ThreadModel();
    t.load(all.slice(20), 20);
    t.prepend(all.slice(10, 20), 10);
    const was = rowsOf(t);
    const now = [...thread(32)];
    now[24] = { ...now[24], tool: { name: "Read", id: "t24", input: "24.ts", output: "done" } };
    t.load(now.slice(22), 22);
    const after = rowsOf(t);
    expect(after.map((r) => r.text)).toEqual(now.slice(10).map((r) => r.text));
    expect(t.firstPosition).toBe(10);
    for (const i of [10, 15, 22, 23, 29]) expect(after[i - 10], `row ${i}`).toBe(was[i - 10]);
    expect(after[24 - 10]).not.toBe(was[24 - 10]);
    expect(after[24 - 10].tool?.output).toBe("done");
  });
});

describe("a history page arriving", () => {
  const t1001 = "2026-10-09T10:01:00.000Z";
  const t1002 = "2026-10-09T10:02:00.000Z";
  const t1003 = "2026-10-09T10:03:00.000Z";
  const call7 = { role: "tool" as const, text: "Bash · ls", tool: { name: "Bash", id: "c7", input: "ls" } };

  test("rows the page holds lend it their times and go; a row that arrived after the page's newest stays after it", () => {
    const t = new ThreadModel();
    t.apply({ kind: "call", name: "Bash", args: { command: "ls" }, id: "c7", at: t1001 });
    t.apply({ kind: "assistant", text: "a2", at: t1003 });
    t.load(
      [
        { role: "user", text: "u1", at: "2026-10-09T10:00:00.000Z" },
        { role: "assistant", text: "a1", at: t1002 },
        { ...call7, at: null },
      ],
      0,
    );
    expect(rowsOf(t).map((r) => [r.text, r.at])).toEqual([
      ["u1", "2026-10-09T10:00:00.000Z"],
      ["a1", t1002],
      ["Bash · ls", t1001],
      ["a2", t1003],
    ]);
  });

  test("a row the daemon never echoes (the answers to a question) goes once the page is newer than it", () => {
    const t = new ThreadModel();
    t.own({ role: "user", text: "yes · ship it", at: t1001 });
    t.load([{ role: "assistant", text: "shipping", at: t1002 }], 0);
    expect(rowsOf(t).map((r) => r.text)).toEqual(["shipping"]);
  });

  test("a queued message and a running command stay after the page, in order", () => {
    const t = new ThreadModel();
    t.beginCommand("/compact", t1001);
    t.queue({ role: "user", text: "and also", at: t1001 });
    t.load(
      [
        { role: "user", text: "and also", at: "2026-10-09T09:00:00.000Z" },
        { role: "assistant", text: "a1", at: t1002 },
      ],
      0,
    );
    expect(rowsOf(t).map((r) => [r.text, r.queued === true])).toEqual([
      ["and also", false],
      ["a1", false],
      ["/compact", false],
      ["and also", true],
    ]);
  });

  test("a page with no times keeps only what is pending, and takes the times the thread knew", () => {
    const t = new ThreadModel();
    t.apply({ kind: "user", raw: "ok", at: t1001 });
    t.apply({ kind: "assistant", text: "unseen by the page", at: t1003 });
    t.queue({ role: "user", text: "later", at: t1003 });
    t.load(
      [
        { role: "user", text: "ok" },
        { role: "assistant", text: "earlier" },
      ],
      0,
    );
    expect(rowsOf(t).map((r) => [r.text, r.at])).toEqual([
      ["ok", t1001],
      ["earlier", undefined],
      ["later", t1003],
    ]);
  });

  test("rows are paired from the end: an older repeat does not take the newest one's time; a second load keeps the times", () => {
    const t = new ThreadModel();
    t.apply({ kind: "user", raw: "ok", at: t1001 });
    t.apply({ kind: "assistant", text: "done", at: t1002 });
    t.load(
      [
        { role: "user", text: "ok" },
        { role: "assistant", text: "earlier" },
        { role: "user", text: "ok" },
        { role: "assistant", text: "done" },
      ],
      0,
    );
    expect(rowsOf(t).map((r) => r.at)).toEqual([undefined, undefined, t1001, t1002]);
    t.load(
      [
        { role: "user", text: "ok" },
        { role: "assistant", text: "done" },
      ],
      0,
    );
    expect(rowsOf(t).map((r) => r.at)).toEqual([t1001, t1002]);
    t.load(
      [
        { role: "user", text: "ok", at: "2026-10-09T09:59:59Z" },
        { role: "assistant", text: "done" },
      ],
      0,
    );
    expect(rowsOf(t).map((r) => r.at)).toEqual(["2026-10-09T09:59:59Z", t1002]);
  });

  test("a message you repeat while the page is stale stays: it pairs only with a row newer than the last page", () => {
    const t = new ThreadModel();
    const page = [
      { role: "user" as const, text: "yes", at: "2026-10-09T10:00:00.000Z" },
      { role: "assistant" as const, text: "done A", at: "2026-10-09T10:00:05.000Z" },
    ];
    t.load(page, 0);
    t.own({ role: "user", text: "yes", at: "2026-10-09T10:05:00.000Z" }, "yes");
    t.load(page, 0);
    expect(rowsOf(t).map((r) => [r.text, r.at])).toEqual([
      ["yes", "2026-10-09T10:00:00.000Z"],
      ["done A", "2026-10-09T10:00:05.000Z"],
      ["yes", "2026-10-09T10:05:00.000Z"],
    ]);
    t.load([...page, { role: "user", text: "yes", at: "2026-10-09T10:05:01.000Z" }], 0);
    expect(rowsOf(t).map((r) => r.text)).toEqual(["yes", "done A", "yes"]);
  });

  test("a picture you sent pairs with the page's [image] row, whatever the sending device's clock says", () => {
    const t = new ThreadModel();
    t.own({ role: "user", text: "look", images: ["data:image/png;base64,x"], at: "2026-10-09T10:09:00.000Z" }, "look");
    t.load([{ role: "user", text: "look\n[image]", at: "2026-10-09T10:00:00.000Z" }], 0);
    expect(rowsOf(t).map((r) => r.text)).toEqual(["look\n[image]"]);
  });

  test("an approval that arrives after the page took its call belongs to that call", () => {
    const t = new ThreadModel();
    t.apply({ kind: "call", name: "Bash", args: { command: "ls" }, id: "c7", at: "2026-10-09T10:01:00.000Z" });
    t.load([{ ...call7, at: "2026-10-09T10:01:00.000Z" }], 0);
    t.apply({ kind: "approval", name: "Bash", args: { command: "ls" }, id: "approval-1", at: "2026-10-09T10:01:01.000Z" });
    expect(tools(t.rows()).length).toBe(1);
  });

  test("an empty page leaves the live rows alone; a result for a call the page took lands on the page's row", () => {
    const t = new ThreadModel();
    t.apply({ kind: "user", raw: "first message", at: t1001 });
    t.load([], 0);
    expect(rowsOf(t).map((r) => r.text)).toEqual(["first message"]);
    t.apply({ kind: "call", name: "Bash", args: { command: "ls" }, id: "c7", at: t1001 });
    t.load([{ ...call7, at: t1002 }], 0);
    t.apply({ kind: "result", id: "c7", output: "a.ts", failed: false });
    expect(t.rows()).toMatchObject([{ text: "Bash · ls", tool: { output: "a.ts" } }]);
  });
});

describe("a message sent from a suggestion (plan 049, KTD6)", () => {
  const sent = `${suggestedMark({ from_agent: "friday", from_chat: "data", title: "Fix the flaky upload test" })}\n\nThe upload test sleeps.`;
  const chip = {
    role: "event",
    text: "suggested in another chat",
    summary: "Fix the flaky upload test",
    link: { agent_id: "friday", conversation_id: "data" },
  };

  test("live, its event row links back to the chat the suggestion was made in", () => {
    const l = emptyLive();
    push(l, user(sent));
    expect(l.thread.rows()).toMatchObject([chip, { role: "user", text: "The upload test sleeps." }]);
  });

  test("from a history page, the reloaded row keeps the link", () => {
    const page: HistoryRow[] = leanPage(foldSteps([user(sent, at0), said("On it.", at0)]), 0);
    const t = new ThreadModel();
    t.load(page, 0);
    expect(rowsOf(t)).toMatchObject([chip, { role: "user", text: "The upload test sleeps." }, { role: "assistant", text: "On it." }]);
  });

  test("no other event row carries a link", () => {
    expect(foldSteps([user('<skill_content name="unslop">\n# Unslop\n</skill_content>')])[0]).not.toHaveProperty("link");
  });
});

describe("a subagent completion row", () => {
  const long = `The test sleeps.\n\nIt waits for a lock.\nThe CI box is slower.\n\n${"More detail. ".repeat(100).trim()}`;
  const subagentNotif = `<task-notification>\n<kind>subagent</kind>\n<task-id>kestrel</task-id>\n<chat-id>data~subagent~kestrel</chat-id>\n<status>completed</status>\n<summary>The test sleeps.</summary>\n<result>${long}</result>\n</task-notification>`;
  const row = {
    role: "event",
    text: "subagent kestrel completed",
    summary: "The test sleeps.",
    subagent_chat: "data~subagent~kestrel",
    event: "subagent",
  };

  test("live, it is a row of its own after the person's words, which stay their bubble", () => {
    const l = emptyLive();
    push(l, user(`${subagentNotif}\n\nThen fix it.`));
    expect(l.thread.rows()).toMatchObject([
      { role: "user", text: "Then fix it." },
      { ...row, detail: long },
    ]);
    expect(l.thread.rows()).toHaveLength(2);
  });

  test("alone, it leaves no bubble of the person's", () => {
    const l = emptyLive();
    push(l, user(subagentNotif));
    expect(l.thread.rows()).toMatchObject([row]);
    expect(l.thread.rows()).toHaveLength(1);
  });

  test("from a history page, the reloaded row keeps its subagent chat and loads its whole result later", () => {
    const page: HistoryRow[] = leanPage(foldSteps([user(subagentNotif, at0), said("Fixed.", at0)]), 0);
    const t = new ThreadModel();
    t.load(page, 0);
    expect(rowsOf(t)).toMatchObject([
      { ...row, detail: null, row: 0 },
      { role: "assistant", text: "Fixed." },
    ]);
  });
});

describe("rows from one message, placed by who they are for (plan 2026-11-24-1736, KTD2)", () => {
  const workerDone = `<task-notification>\n<kind>subagent</kind>\n<task-id>kestrel</task-id>\n<chat-id>c~subagent~kestrel</chat-id>\n<status>completed</status>\n<summary>Looks right.</summary>\n<result>Looks right.</result>\n</task-notification>`;
  const order = (rows: TranscriptRow[] | undefined) => (rows ?? []).map((r) => r.event ?? r.role);

  test("your words, then what the agent was told", () => {
    const l = emptyLive();
    push(l, user(`${workerDone}\n\nship it`));
    expect(order(l.thread.rows())).toEqual(["user", "subagent"]);
  });

  test("the echo of your own send keeps your words before what the agent was told", () => {
    const l = emptyLive();
    l.thread.own({ role: "user", text: "ship it" }, ownSendKey("ship it"));
    push(l, user(`${workerDone}\n\nship it`));
    expect(order(l.thread.rows())).toEqual(["user", "subagent"]);
    expect(rowsOf(l.thread).filter((r) => r.role === "user")).toHaveLength(1);
  });

  test("a suggestion's chip comes before the words it was sent with", () => {
    const l = emptyLive();
    push(l, user(workerDone));
    expect(order(l.thread.rows())).toEqual(["subagent"]);
    const s = emptyLive();
    push(s, user(`${suggestedMark({ from_agent: "f", from_chat: "d", title: "T" })}\n\nship it\n\n${workerDone}`));
    expect(rowsOf(s.thread).map((r) => r.event ?? r.text)).toEqual(["suggested in another chat", "ship it", "subagent"]);
  });

  test("an echo with no row shown for it (a queued send) keeps the agent notification", () => {
    const l = emptyLive();
    l.thread.expectEcho(ownSendKey("ship it"));
    push(l, user(`${workerDone}\n\nship it`));
    expect(order(l.thread.rows())).toEqual(["subagent"]);
  });

  test("history folds the same message to the same order", () => {
    expect(order(foldSteps([user(`${workerDone}\n\nship it`, at0)]))).toEqual(["user", "subagent"]);
  });

  test("a command's row says it is one", () => {
    const l = emptyLive();
    applyChatEvent(l, { kind: "command", phase: "start", input: "/compact" });
    expect(rowsOf(l.thread)[0]).toMatchObject({ role: "event", text: "/compact", event: "command" });
    applyChatEvent(l, { kind: "command", phase: "end", input: "/doctor", output: "ok", success: true });
    expect(rowsOf(l.thread)[1]).toMatchObject({ text: "/doctor", event: "command" });
  });
});

describe("an imported skill's text is its call's result (plan 2026-11-24-1736, KTD4)", () => {
  test("the Skill call takes the whole text, past the step cap, and no event row is left", () => {
    const body = `# Plan\n${"x".repeat(6000)}`;
    const rows = foldSteps([
      call("Skill", "s1", { skill: "ce-plan" }),
      result("s1", "Launching skill: ce-plan"),
      user(`<skill_content name="ce-plan">\n${body}\n</skill_content>`),
    ]);
    expect(rows.map((r) => r.role)).toEqual(["tool"]);
    expect(rows[0].tool?.output).toBe(body);
  });

  test("a Skill call that already has a real result keeps it, and the text stays a row of its own", () => {
    const rows = foldSteps([
      call("Skill", "s1", { skill: "ce-plan" }),
      result("s1", "Loaded it already."),
      user('<skill_content name="ce-plan">\n# Plan\n</skill_content>'),
    ]);
    expect(rows.map((r) => r.role)).toEqual(["tool", "event"]);
    expect(rows[0].tool?.output).toBe("Loaded it already.");
  });

  test("a skill's text with no call for it stays a row of its own", () => {
    const rows = foldSteps([call("Skill", "s1", { skill: "other" }), user('<skill_content name="ce-plan">\n# Plan\n</skill_content>')]);
    expect(rows.map((r) => r.role)).toEqual(["tool", "event"]);
  });
});

describe("an unreachable model's row (plan 2026-11-24-1736, R7)", () => {
  const failed = (message: string): Step => ({ kind: "failed", message, at: null });

  test("goes once the agent goes on with a step, as it does with words", () => {
    expect(foldSteps([user("go"), failed("timed out"), call("Bash", "c1")]).map((r) => r.role)).toEqual(["user", "tool"]);
    expect(foldSteps([user("go"), failed("timed out"), said("Done.")]).map((r) => r.role)).toEqual(["user", "assistant"]);
  });

  test("stays, counting its tries, when nothing follows", () => {
    const rows = foldSteps([user("go"), failed("timed out"), failed("timed out")]);
    expect(rows.map((r) => r.role)).toEqual(["user", "event"]);
    expect(rows[1].summary).toBe("2 tries");
  });
});

describe("every source makes the same thread", () => {
  const report = '<attachment kind="file" local_path="/tmp/r.pdf" name="r.pdf" />';
  const dates = [
    "2026-10-09T10:00:00.000Z",
    "2026-10-09T10:00:01.000Z",
    "2026-10-09T10:00:02.000Z",
    "2026-10-09T10:00:03.000Z",
    "2026-10-09T10:00:04.000Z",
    "2026-10-09T10:00:05.000Z",
  ];
  const args = '{"command":"rm -rf build","description":"Clean the build"}';

  test("the history and the live stream fold to equal rows", () => {
    const fromHistory = foldSteps([
      user(`read this ${report}`, dates[0]),
      said("On it.", dates[1]),
      call("Bash", "c1", args, dates[1]),
      approval("Bash", "c1", args, dates[1]),
      result("c1", "permission denied", true),
      user('<skill_content name="unslop">\n# Unslop\n</skill_content>', dates[3]),
      said("Two parts,\none reply.", dates[4]),
    ]);

    const l = emptyLive();
    push(l, user(`read this ${report}`), dates[0]);
    push(l, piece("On "), dates[1]);
    push(l, piece("it."), dates[1]);
    push(l, call("Bash", "c1", args.slice(0, 12)), dates[1]);
    push(l, call("Bash", "c1", args.slice(12)), dates[1]);
    push(l, approval("Bash", "approval-1", args), dates[1]);
    push(l, result("c1", "permission denied", true), dates[2]);
    push(l, user('<skill_content name="unslop">\n# Unslop\n</skill_content>'), dates[3]);
    push(l, piece("Two parts,\none reply."), dates[4]);
    applyChatEvent(l, { kind: "turn_end" }, dates[5]);
    const live = l.thread.rows();

    expect(live).toEqual(fromHistory);
    expect(fromHistory.map((r) => `${r.role}:${r.text}`)).toEqual([
      "user:read this",
      "assistant:On it.",
      "tool:Bash · rm -rf build",
      "event:skill loaded",
      "assistant:Two parts,\none reply.",
    ]);
    expect(fromHistory[0].files).toEqual([{ path: "/tmp/r.pdf", name: "r.pdf" }]);
    expect(fromHistory[2].tool).toEqual({
      name: "Bash",
      id: "c1",
      input: "rm -rf build",
      description: "Clean the build",
      output: "permission denied",
      failed: true,
      error: "permission denied",
    });
  });
});

describe("rows keep their identity until they change", () => {
  test("live rows keep their identity between updates; a row that changed is a new object", () => {
    const l = emptyLive();
    push(l, user("go"), "2026-09-23T09:00:00.000Z");
    l.thread.beginCommand("/reload", "2026-09-23T09:00:01.000Z");
    push(l, piece("Let "), "2026-09-23T09:00:02.000Z");
    const first = rowsOf(l.thread);
    push(l, piece("me"), "2026-09-23T09:00:03.000Z");
    const second = rowsOf(l.thread);
    expect(second.length).toBe(3);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
    expect(second[2]).not.toBe(first[2]);
    expect(second[2].text).toBe("Let me");
    expect(rowsOf(l.thread)[2]).toBe(second[2]);
    l.thread.finishCommand("/reload", true, "reloaded", "2026-09-23T09:00:04.000Z");
    const third = rowsOf(l.thread);
    expect(third[0]).toBe(first[0]);
    expect(third[1]).not.toBe(first[1]);
    expect(third[1].summary).toBe("reloaded");
  });

  test("the rows are one array until something changes, and a new one after each kind of change", () => {
    const t = new ThreadModel();
    expect(t.rows()).toBeUndefined();
    t.load([{ role: "user", text: "go", at: "2026-09-23T09:00:00.000Z" }], 0);
    const loaded = rowsOf(t);
    expect(rowsOf(t)).toBe(loaded);
    const changes: Array<[string, () => void]> = [
      ["a streamed piece", () => t.apply({ kind: "assistant", text: "Let ", at: "2026-09-23T09:00:01.000Z", chunk: true })],
      ["another piece", () => t.apply({ kind: "assistant", text: "me", at: null, chunk: true })],
      ["a call, which settles the reply", () => t.apply({ kind: "call", name: "Read", args: { path: "a.ts" }, id: "r1", at: "2026-09-23T09:00:02.000Z" })],
      ["its result", () => t.apply({ kind: "result", id: "r1", output: "a", failed: false })],
      [
        "a page",
        () =>
          t.load(
            [
              { role: "user", text: "go", at: "2026-09-23T09:00:00.000Z" },
              { role: "assistant", text: "Let me", at: "2026-09-23T09:00:01.000Z" },
            ],
            0,
          ),
      ],
      [
        "a result onto the page's call",
        () => (
          t.load([{ role: "tool", text: "Read", tool: { name: "Read", id: "r2" } }], 0),
          t.apply({ kind: "result", id: "r2", output: "b", failed: false })
        ),
      ],
    ];
    let before = rowsOf(t);
    for (const [what, change] of changes) {
      change();
      const after = rowsOf(t);
      expect(after, what).not.toBe(before);
      expect(rowsOf(t), `${what}, read again`).toBe(after);
      before = after;
    }
    t.apply({ kind: "assistant", text: "", at: null, chunk: true });
    expect(rowsOf(t)).toBe(before);
  });

  test("a result landing on a call makes only that row new; the page's rows stay the same objects", () => {
    const t = new ThreadModel();
    t.load([{ role: "user", text: "go", at: "2026-09-23T09:00:00.000Z" }], 0);
    t.apply({ kind: "call", name: "Read", args: { path: "a.ts" }, id: "r1", at: "2026-09-23T09:00:01.000Z" });
    t.apply({ kind: "call", name: "Read", args: { path: "b.ts" }, id: "r2", at: "2026-09-23T09:00:02.000Z" });
    const before = rowsOf(t);
    t.apply({ kind: "result", id: "r1", output: "a", failed: false });
    const after = rowsOf(t);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[2]).toBe(before[2]);
  });

  test("a history page sends finished tool rows lean, with their position; a call still waiting and every other row go whole (plan 041)", () => {
    const long = `cd /repo && ${"grep -rn thing ".repeat(40)}\nsecond line`;
    const rows: TranscriptRow[] = [
      { role: "user", text: "look" },
      { role: "tool", text: long, tool: { name: long, id: "c1", input: long, output: "x".repeat(4000), description: "Search the repo" } },
      { role: "tool", text: "Bash · false", tool: { name: "Bash", id: "c2", input: "false", failed: true, error: "exit 1" } },
      { role: "tool", text: "Bash · sleep 9", tool: { name: "Bash", id: "c3", input: "sleep 9" } },
      { role: "event", text: "background task", detail: "the whole result" },
    ];
    const lean = leanPage(rows, 40);
    expect(lean[0]).toBe(rows[0]);
    expect(lean[1].tool).toEqual({ name: lean[1].text, id: "c1", description: "Search the repo", row: 41 });
    expect(lean[1].text.length).toBeLessThanOrEqual(LEAN_LINE_MAX + 1);
    expect(lean[1].text.endsWith("…")).toBe(true);
    expect(lean[2].tool).toEqual({ name: "Bash", id: "c2", failed: true, error: "exit 1", row: 42 });
    expect(lean[2].text).toBe("Bash · false");
    expect(lean[3]).toBe(rows[3]);
    expect(lean[4]).toBe(rows[4]);
  });
  test("a history page sends an event's long detail lean, with its position; a short one goes whole (plan 043)", () => {
    const rows: TranscriptRow[] = [
      { role: "event", text: "background task", summary: "done", detail: "x".repeat(LEAN_DETAIL_MAX + 1) },
      { role: "event", text: "skill loaded", summary: "plan", detail: "y".repeat(LEAN_DETAIL_MAX) },
      { role: "event", text: "moved to this Mac", summary: null, detail: null },
    ];
    const lean = leanPage(rows, 12);
    expect(lean[0]).toEqual({ role: "event", text: "background task", summary: "done", detail: null, row: 12 });
    expect(lean[1]).toBe(rows[1]);
    expect(lean[2]).toBe(rows[2]);
  });
  test("a lean row in a loaded page is a finished call: a live approval for that tool does not take it (plan 041)", () => {
    const t = new ThreadModel();
    t.load(leanPage([{ role: "tool", text: "Bash · ls", tool: { name: "Bash", id: "c1", input: "ls", output: "a\nb" } }], 0), 0);
    t.apply({ kind: "approval", name: "Bash", args: { command: "rm x" }, id: "p2", at: null });
    const shown = tools(t.rows());
    expect(shown).toHaveLength(2);
    expect(shown[0].tool).toMatchObject({ id: "c1", row: 0 });
    expect(shown[1].tool).toMatchObject({ name: "Bash", id: "p2" });
  });
});

describe("in-place harness switch dividers (Covers AE5)", () => {
  const t0 = "2026-12-04T10:00:00.000Z";
  const t1 = "2026-12-04T10:01:00.000Z";
  const t2 = "2026-12-04T10:02:00.000Z";

  test("pending_switch renders a transient divider, updates in place on A -> B -> C, and disappears on A -> B -> A", () => {
    const l = emptyLive();
    // Suppressed while history is unloaded and tail is empty so initial loading is not masked.
    applyChatEvent(l, { kind: "device", pending_switch: { from: "Claude Code", to: "Muse", at: t1 } });
    expect(l.thread.rows()).toBeUndefined();

    l.thread.load([{ role: "user", text: "hi", at: t0 }], 0);
    expect(rowsOf(l.thread)).toMatchObject([
      { role: "user", text: "hi" },
      { role: "event", text: "Switched from Claude Code to Muse", event: "switched", at: t1 },
    ]);

    // A -> B -> C coalesces in place.
    applyChatEvent(l, { kind: "device", pending_switch: { from: "Claude Code", to: "Antigravity", at: t2 } });
    expect(rowsOf(l.thread)).toMatchObject([
      { role: "user", text: "hi" },
      { role: "event", text: "Switched from Claude Code to Antigravity", event: "switched", at: t2 },
    ]);

    // A -> B -> A cancels cleanly.
    applyChatEvent(l, { kind: "device", pending_switch: null });
    expect(rowsOf(l.thread).map((r) => r.text)).toEqual(["hi"]);
  });

  test("both transient pending divider and arriving committed divider anchor before an un-echoed optimistic user message", () => {
    const l = emptyLive();
    l.thread.load([{ role: "user", text: "earlier", at: t0 }], 0);
    applyChatEvent(l, { kind: "device", pending_switch: { from: "Claude Code", to: "Muse", at: t1 } });
    l.thread.own({ role: "user", text: "continue", at: t2 }, ownSendKey("continue"));
    expect(rowsOf(l.thread).map((r) => `${r.event ?? r.role}:${r.text}`)).toEqual([
      "user:earlier",
      "switched:Switched from Claude Code to Muse",
      "user:continue",
    ]);

    // Committed divider arrives before the user echo and clears pending_switch.
    push(l, user(switchedMark("Claude Code", "Muse")), t2);
    applyChatEvent(l, { kind: "device", pending_switch: null });
    push(l, user("continue"), t2);
    expect(rowsOf(l.thread).map((r) => `${r.event ?? r.role}:${r.text}`)).toEqual([
      "user:earlier",
      "switched:Switched from Claude Code to Muse",
      "user:continue",
    ]);
  });

  test("repeated switches with different summaries do not mis-deduplicate on history load", () => {
    const t = new ThreadModel();
    const s1 = switchedMark("loki", "Custom ACP", false);
    const s2 = switchedMark("loki", "Custom ACP", true);
    const page = foldSteps([user(s1, t0), user("a", t0), user(s2, t1), user("b", t1)]);
    t.apply(user(s2, t1));
    t.load(page, 0);
    const events = rowsOf(t).filter((r) => r.event === "switched");
    expect(events).toHaveLength(2);
    expect(events[0].summary).toBeNull();
    expect(events[1].summary).toBeTruthy();
  });
});

describe("image filenames and tool-result images in ThreadModel", () => {
  test("pairs loki-image names onto user rows without breaking echo deduplication", () => {
    const raw = 'See attached\n\n<loki-image index="0" name="Screenshot 2026-12-21.png" />';
    const rows = foldSteps([{ kind: "user", raw, at: at0, images: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png"] }]);
    expect(rows).toMatchObject([
      {
        role: "user",
        text: "See attached",
        images: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png"],
        image_names: ["Screenshot 2026-12-21.png"],
      },
    ]);

    const l = emptyLive();
    l.thread.own({ role: "user", text: "See attached", images: ["data:image/png;base64,xx"], at: at0 }, ownSendKey("See attached"));
    push(l, { kind: "user", raw, at: at0, images: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png"] });
    expect(rowsOf(l.thread).filter((r) => r.role === "user")).toHaveLength(1);
  });

  test("attaches cached images from tool result steps onto tool rows", () => {
    const rows = foldSteps([
      { kind: "call", name: "read", args: { path: "screen.png" }, id: "c1", at: at0 },
      { kind: "result", id: "c1", output: "ok", failed: false, images: ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png"] },
    ]);
    expect(rows[0].tool?.images).toEqual(["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png"]);
  });
});
