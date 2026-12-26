import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import { defineTool, type JsonObject, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { BackgroundTasks, backgroundExtension, shell, wrapBashWithBackground } from "../daemon/background.ts";
import { withStepDescription } from "../daemon/step-description.ts";
import { AgentInfoDoc } from "../daemon/kernel/index.ts";
import { dueBetween, matches, parseCron, Schedules } from "../daemon/schedule.ts";
import { extractHarnessEvents } from "../core/harness.ts";
import { must } from "./fixtures/must.ts";

describe("background tasks", () => {
  test("a task's output is read in pieces; an agent waiting on it when it ends is told by the wait, not a notice", async () => {
    const notices: Array<{ chatId: string; text: string }> = [];
    const tasks = new BackgroundTasks((_a, chatId, text) => notices.push({ chatId, text }));
    const id = tasks.start("agent-a", "c", tmpdir(), "echo first; read go; echo second");
    expect(await tasks.wait(id, "agent-a", "first", 2000)).toContain("first");
    tasks.write(id, "agent-a", "go\n");
    const rest = await tasks.wait(id, "agent-a", undefined, 3000);
    expect(rest).toContain("[exited with 0]");
    expect(rest).toContain("second");
    expect(rest).not.toContain("first");
    await new Promise((r) => setTimeout(r, 50));
    expect(notices).toEqual([]);
  });

  test("a task that ends with no one waiting sends one notice the thread shows as an event", async () => {
    const notices: Array<{ chatId: string; text: string }> = [];
    const tasks = new BackgroundTasks((_a, chatId, text) => notices.push({ chatId, text }));
    const id = tasks.start("agent-a", "c", tmpdir(), "echo done");
    expect(await tasks.wait(id, "agent-a", "done", 2000)).toContain("done");
    const until = Date.now() + 3000;
    while (!notices.length && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
    expect(notices).toHaveLength(1);
    expect(notices[0].chatId).toBe("c");
    const [event] = extractHarnessEvents(notices[0].text);
    expect(event.text).toBe(`background task ${id} completed`);
  });

  const command = `cd . && echo "a<b" && true > /dev/null`;
  const noticeOf = async (description?: string): Promise<string> => {
    const notices: string[] = [];
    const tasks = new BackgroundTasks((_a, _c, text) => notices.push(text));
    tasks.start("agent-a", "c", tmpdir(), command, description);
    const until = Date.now() + 3000;
    while (!notices.length && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
    return must(notices[0], "notice");
  };

  test("a task's notice is titled by its description and carries the whole command, escaped", async () => {
    const notice = await noticeOf("Run the CRM tests");
    expect(notice).toContain("<summary>Run the CRM tests</summary>");
    expect(notice).toContain(`<command>cd . &amp;&amp; echo "a&lt;b" &amp;&amp; true &gt; /dev/null</command>`);
    expect(extractHarnessEvents(notice)[0]).toMatchObject({ summary: "Run the CRM tests", command });
  });

  test("a task started without a description is titled by its trimmed command", async () => {
    const notice = await noticeOf();
    expect(notice).toContain(`<summary>echo "a&lt;b" &amp;&amp; true</summary>`);
    expect(extractHarnessEvents(notice)[0]).toMatchObject({ summary: `echo "a<b" && true`, command });
  });

  test("a task takes input, can be stopped, and another agent cannot reach it", async () => {
    const notices: string[] = [];
    const tasks = new BackgroundTasks((_a, _c, text) => notices.push(text));
    // Outside (zsh): zsh execs a script's last command in place of the shell; the echo after `sleep` keeps it a child
    // that holds the output open, so a stop must end it too, not only the shell.
    const id = tasks.start("agent-a", "c", tmpdir(), "read line; echo got $line; sleep 30; echo after");
    tasks.write(id, "agent-a", "hello\n");
    expect(await tasks.wait(id, "agent-a", "got hello", 2000)).toContain("got hello");
    expect(() => tasks.output(id, "agent-b")).toThrow("no background task");
    tasks.stop(id, "agent-a");
    const until = Date.now() + 3000;
    while (!notices.length && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
    expect(notices[0]).toContain("<status>stopped (SIGTERM)</status>");
    expect(tasks.output(id, "agent-a")).toContain("[stopped (SIGTERM)]");
  });
  test("writing to a task whose input has closed does not take the daemon down", async () => {
    const tasks = new BackgroundTasks(() => {});
    const id = tasks.start("agent-a", "c", tmpdir(), "sleep 30");
    // Outside (Node): an EPIPE from a write arrives as an 'error' on the input stream; with no listener it would be thrown.
    must(must(tasks["tasks"].get(id), "the task").child.stdin, "the task's input").emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    expect(await tasks.wait(id, "agent-a", "EPIPE", 2000)).toContain("EPIPE");
    tasks.stop(id, "agent-a");
  });

  test("a character split across two chunks of output arrives whole", async () => {
    const tasks = new BackgroundTasks(() => {});
    const id = tasks.start("agent-a", "c", tmpdir(), "printf '\\303'; sleep 0.1; printf '\\251\\n'");
    expect(await tasks.wait(id, "agent-a", undefined, 3000)).toContain("é");
  });

  test("finished tasks are forgotten after a while; a running one is kept", async () => {
    const tasks = new BackgroundTasks(() => {});
    const done = tasks.start("agent-a", "c", tmpdir(), "true");
    const running = tasks.start("agent-a", "c", tmpdir(), "sleep 30");
    await tasks.wait(done, "agent-a", undefined, 3000);
    tasks["prune"](Date.now() + 2 * 60 * 60_000);
    expect(() => tasks.output(done, "agent-a")).toThrow("no background task");
    expect(tasks.output(running, "agent-a")).toContain("[running]");
    tasks.stopAll();
  });

  test("startAndWait returns fast output inline without duplicating notice, and auto-backgrounds on timeout with notice on completion", async () => {
    const notices: string[] = [];
    const tasks = new BackgroundTasks((_a, _c, text) => notices.push(text));
    const fast = await tasks.startAndWait("agent-a", "c", tmpdir(), "echo quick", "Quick check", 2000);
    expect(fast).toMatchObject({ finished: true, exitCode: 0, signal: null });
    expect(fast.output).toContain("quick");
    expect(tasks.list("agent-a")).toEqual([]);
    await new Promise((r) => setTimeout(r, 40));
    expect(notices).toEqual([]);

    const slow = await tasks.startAndWait("agent-a", "c", tmpdir(), "echo booted; sleep 0.2; echo finished", "Boot server", 60);
    expect(slow.finished).toBe(false);
    expect(slow.id).toMatch(/^bg-/);
    expect(tasks.list("agent-a").map((t) => t.id)).toEqual([slow.id]);
    const until = Date.now() + 3000;
    while (!notices.length && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(`<task-id>${slow.id}</task-id>`);
    expect(notices[0]).toContain("<status>completed</status>");
  });
});

describe("the background tools (plan 095 + auto-background bash)", () => {
  const api = {
    conversationId: 1,
    snapshot: (doc: unknown) => Promise.resolve(doc === AgentInfoDoc ? { id: "agent-a" } : { id: "c" }),
    agent: () => Promise.resolve({ cwd: tmpdir() }),
  } as unknown as ToolExecutionApi;
  const context = {} as Context;
  const baseBash = defineTool({
    name: "bash",
    description: "Run a shell command",
    parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } as never,
    execute: (args) => Promise.resolve({ output: [{ type: "text", text: `sync:${String((args as { command?: string }).command)}` }] }),
  });
  const bashTool = (tasks: BackgroundTasks) => withStepDescription(wrapBashWithBackground(baseBash, tasks));
  const tool = (tasks: BackgroundTasks, name: string) =>
    must(
      backgroundExtension(tasks).tools?.find((t) => t.name === name),
      name,
    );
  const callWatch = async (tasks: BackgroundTasks, args: Record<string, unknown>): Promise<string> => {
    const result = (await tool(tasks, "background_watch").execute(args, api, context)) as { output: Array<{ text: string }> };
    return result.output.map((o) => o.text).join("");
  };
  const callBash = async (tasks: BackgroundTasks, args: Record<string, unknown>): Promise<string> => {
    const result = (await bashTool(tasks).execute(args, api, context)) as { output: Array<{ text: string }> };
    return result.output.map((o) => o.text).join("");
  };

  test("backgroundExtension exposes background_watch; bash handles background: true and wait_ms, and watch lists/reads/feeds/stops", async () => {
    const notices: string[] = [];
    const tasks = new BackgroundTasks((_a, _c, text) => notices.push(text));
    expect(backgroundExtension(tasks).tools?.map((t) => t.name)).toEqual(["background_watch"]);
    expect(await callWatch(tasks, {})).toBe("No background tasks.");
    expect(await callBash(tasks, { command: "echo hi", description: "Sync echo" })).toBe("sync:echo hi");

    const started = await callBash(tasks, {
      command: "read line; echo got $line; sleep 30; echo after",
      description: "Interactive wait",
      background: true,
    });
    const id = must(/bg-\w+/.exec(started)?.[0], "id");
    expect(await callWatch(tasks, {})).toContain(`${id} [running] Interactive wait`);
    expect(await callWatch(tasks, { task_id: id, timeout_ms: 0 })).toContain("[running]");
    expect(await callWatch(tasks, { task_id: id, input: "hello\n", pattern: "got hello", timeout_ms: 2000 })).toContain("got hello");
    expect(await callWatch(tasks, { task_id: id, stop: true })).toContain("[stopped (SIGTERM)]");
    expect(notices).toEqual([]);
    await expect(callWatch(tasks, { stop: true })).rejects.toThrow("task_id is required");
  });

  test("wrapped bash accepts a missing description in prepareArguments and passes validation", () => {
    const wrapped = bashTool(new BackgroundTasks(() => {}));
    const check = (args: JsonObject): unknown => validateToolArguments(wrapped, { type: "toolCall", id: "call-1", name: "bash", arguments: args });
    expect(() => check({ command: "ls" })).toThrow("description");
    expect(wrapped.prepareArguments?.({ command: "ls" })).toEqual({ command: "ls", description: "" });
    expect(check({ command: "ls", description: "", background: true })).toEqual({ command: "ls", description: "", background: true });
    expect(wrapped.prepareArguments?.({ command: "ls", description: "List files", wait_ms: 500 })).toEqual({
      command: "ls",
      description: "List files",
      wait_ms: 500,
    });
  });

  test("a backgrounded bash task keeps the description it was started with, and an empty one when it had none", async () => {
    const tasks = new BackgroundTasks(() => {});
    const described = must(/bg-\w+/.exec(await callBash(tasks, { command: "true", description: "Do nothing", background: true }))?.[0], "id");
    const bare = tasks.start("agent-a", "c", tmpdir(), "true");
    expect(tasks["tasks"].get(described)?.description).toBe("Do nothing");
    expect(tasks["tasks"].get(bare)?.description).toBe("");
    await tasks.wait(described, "agent-a", undefined, 3000);
    await tasks.wait(bare, "agent-a", undefined, 3000);
  });
});

describe("a stop the task's processes cannot all hear", () => {
  // Outside (Windows): taskkill's tree misses a Git Bash child, which keeps the output open after the shell is gone;
  // here a child outside the task's process group does the same.
  test.skipIf(process.platform === "win32")("a straggler holding the output does not keep a stopped task running", async () => {
    const tasks = new BackgroundTasks(() => {});
    const id = tasks.start("agent-a", "c", tmpdir(), "perl -e '$| = 1; setpgrp(0, 0); print qq(escaped\\n); sleep 5' & wait");
    expect(await tasks.wait(id, "agent-a", "escaped", 2000)).toContain("escaped");
    tasks.stop(id, "agent-a");
    expect(await tasks.wait(id, "agent-a", undefined, 3000)).toContain("[stopped (SIGTERM)]");
  });
});

describe("tasks of an agent that is gone, and tasks at the daemon's exit", () => {
  test("removing an agent stops its tasks and leaves another agent's running", async () => {
    const tasks = new BackgroundTasks(() => {});
    const gone = tasks.start("agent-a", "c", tmpdir(), "echo up; sleep 30; echo after");
    const kept = tasks.start("agent-b", "c", tmpdir(), "echo up; sleep 30; echo after");
    await tasks.wait(gone, "agent-a", "up", 2000);
    await tasks.wait(kept, "agent-b", "up", 2000);
    tasks.stopAgent("agent-a");
    expect(await tasks.wait(gone, "agent-a", undefined, 3000)).toContain("[stopped (SIGTERM)]");
    expect(tasks.output(kept, "agent-b")).not.toContain("[stopped");
    tasks.stopAll();
  });

  test.skipIf(process.platform === "win32")("killAll ends a task that ignores the stop signal", async () => {
    const tasks = new BackgroundTasks(() => {});
    const id = tasks.start("agent-a", "c", tmpdir(), "trap '' TERM; sleep 30 & echo child-started; wait; echo after");
    await tasks.wait(id, "agent-a", "child-started", 2000);
    tasks.killAll();
    const out = await tasks.wait(id, "agent-a", undefined, 3000);
    expect(out).not.toContain("after");
    expect(out).toMatch(/\[(stopped|exited|killed)[^\]]*\]/);
  });
});

describe("a task's shell", () => {
  test("the person's own, else /bin/sh; on Windows Git Bash where Git for Windows puts it, else bash.exe on PATH", () => {
    expect(shell({ SHELL: "/bin/zsh" }, "darwin")).toBe("/bin/zsh");
    expect(shell({}, "linux")).toBe("/bin/sh");
    const gitBash = join("C:\\Program Files", "Git", "bin", "bash.exe");
    expect(shell({ ProgramFiles: "C:\\Program Files" }, "win32", (p) => p === gitBash)).toBe(gitBash);
    expect(shell({ ProgramFiles: "C:\\Program Files", SHELL: "/usr/bin/bash" }, "win32", () => false)).toBe("bash.exe");
  });
});

describe("cron", () => {
  test("fields, ranges, steps and lists; day-of-month or day-of-week when both are given", () => {
    const f = parseCron("*/15 9-17 * * 1-5");
    expect(matches(f, new Date("2026-10-12T09:30:00Z"), "UTC")).toBe(true);
    expect(matches(f, new Date("2026-10-11T09:30:00Z"), "UTC")).toBe(false);
    expect(matches(f, new Date("2026-10-12T09:31:00Z"), "UTC")).toBe(false);
    const either = parseCron("0 9 1 * 0");
    expect(matches(either, new Date("2026-10-01T09:00:00Z"), "UTC")).toBe(true);
    expect(matches(either, new Date("2026-10-11T09:00:00Z"), "UTC")).toBe(true);
    expect(() => parseCron("61 * * * *")).toThrow();
    expect(() => parseCron("* * *")).toThrow("five fields");
  });

  test("a schedule is read in its own timezone", () => {
    expect(matches(parseCron("0 9 * * *"), new Date("2026-10-12T03:30:00Z"), "Asia/Kolkata")).toBe(true);
    expect(matches(parseCron("0 9 * * *"), new Date("2026-10-12T09:00:00Z"), "Asia/Kolkata")).toBe(false);
  });

  test("a slot is due when one falls after the last firing and up to now", () => {
    const daily = parseCron("0 9 * * *");
    expect(dueBetween(daily, "UTC", new Date("2026-10-12T08:00:00Z"), new Date("2026-10-12T09:00:00Z"))).toBe(true);
    expect(dueBetween(daily, "UTC", new Date("2026-10-12T09:00:00Z"), new Date("2026-10-12T09:30:00Z"))).toBe(false);
  });

  test("when the clocks go back, a slot in the repeated hour fires once; a yearly slot still fires a year on", () => {
    const early = parseCron("30 1 * * *");
    const fired = new Date("2026-10-25T00:30:20Z");
    expect(dueBetween(early, "Europe/London", fired, new Date("2026-10-25T01:31:00Z"), fired)).toBe(false);
    expect(dueBetween(early, "Europe/London", fired, new Date("2026-10-26T01:31:00Z"), fired)).toBe(true);
    const yearly = parseCron("30 9 1 1 *");
    const lastYear = new Date("2026-01-01T09:30:00Z");
    expect(dueBetween(yearly, "UTC", lastYear, new Date("2027-01-01T09:31:00Z"), lastYear)).toBe(true);
  });
});

describe("scheduled tasks", () => {
  test("a due task fires once, prefixed so the Inbox knows it; a one-off is then done; slots missed while closed fire once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-crons-"));
    try {
      const fired: string[] = [];
      const schedules = new Schedules(join(dir, "crons.json"), (_a, chatId, text) => {
        fired.push(`${chatId}: ${text}`);
        return Promise.resolve(null);
      });
      const made = new Date("2026-10-10T00:00:00Z");
      schedules.create(
        {
          agent_id: "agent-a",
          conversation_id: "default",
          name: "standup",
          description: null,
          cron: "0 9 * * *",
          timezone: "UTC",
          recurring: true,
          prompt: "post the standup",
        },
        made,
      );
      schedules.create(
        {
          agent_id: "agent-a",
          conversation_id: "c",
          name: "once",
          description: null,
          cron: "30 9 10 10 *",
          timezone: "UTC",
          recurring: false,
          prompt: "remind me",
        },
        made,
      );
      expect(await schedules.tick(new Date("2026-10-10T08:59:00Z"))).toBe(0);
      expect(await schedules.tick(new Date("2026-10-10T09:00:00Z"))).toBe(1);
      expect(fired).toEqual(['default: Scheduled task "standup": post the standup']);
      expect(await schedules.tick(new Date("2026-10-13T12:00:00Z"))).toBe(2);
      expect(fired.slice(1).sort()).toEqual(['c: Scheduled task "once": remind me', 'default: Scheduled task "standup": post the standup']);
      expect(schedules.list().map((t) => [t.name, t.status, t.fire_count])).toEqual([
        ["standup", "active", 2],
        ["once", "done", 1],
      ]);
      expect(schedules.cancel("agent-a", "standup")).toBe(true);
      expect(schedules.cancel("agent-b", "once")).toBe(false);
      expect(await schedules.tick(new Date("2026-10-14T09:00:00Z"))).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a monthly task ticked every minute fires on its day: what a tick looked at is not looked at again", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-crons-"));
    try {
      const fired: string[] = [];
      const schedules = new Schedules(join(dir, "crons.json"), (_a, _c, text) => (fired.push(text), Promise.resolve(null)));
      const base = { agent_id: "agent-a", conversation_id: "c", description: null, recurring: true, prompt: "p" };
      schedules.create({ ...base, name: "rent", cron: "0 9 1 * *", timezone: "Asia/Kolkata" }, new Date("2026-10-02T00:00:00Z"));
      for (const at of ["2026-10-15T00:00:00Z", "2026-10-31T00:00:00Z", "2026-11-01T03:29:00Z"]) expect(await schedules.tick(new Date(at))).toBe(0);
      expect(await schedules.tick(new Date("2026-11-01T03:30:00Z"))).toBe(1);
      expect(await schedules.tick(new Date("2026-11-20T00:00:00Z"))).toBe(0);
      expect(await schedules.tick(new Date("2026-12-01T03:30:00Z"))).toBe(1);
      expect(fired).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an agent that is removed takes its tasks with it; another agent's stay", () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-crons-"));
    try {
      const schedules = new Schedules(join(dir, "crons.json"), () => Promise.resolve(null));
      const base = { conversation_id: "c", description: null, recurring: true, prompt: "p", cron: "0 9 * * *", timezone: "UTC" };
      schedules.create({ ...base, agent_id: "a", name: "one" });
      schedules.create({ ...base, agent_id: "a", name: "two" });
      schedules.create({ ...base, agent_id: "b", name: "theirs" });
      expect(schedules.cancelAgent("a")).toBe(2);
      expect(schedules.cancelAgent("a")).toBe(0);
      expect(schedules.list().map((t) => [t.name, t.status])).toEqual([
        ["one", "cancelled"],
        ["two", "cancelled"],
        ["theirs", "active"],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a bad cron expression or timezone is refused when the task is made", () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-crons-"));
    try {
      const schedules = new Schedules(join(dir, "crons.json"), () => Promise.resolve(null));
      const base = { agent_id: "a", conversation_id: "c", name: "x", description: null, recurring: true, prompt: "p" };
      expect(() => schedules.create({ ...base, cron: "every day", timezone: "UTC" })).toThrow();
      expect(() => schedules.create({ ...base, cron: "0 9 * * *", timezone: "Mars/Olympus" })).toThrow();
      expect(schedules.list()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a task made or cancelled while another fires is kept, and a tick during a slow firing does not fire twice", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-crons-"));
    try {
      const fired: string[] = [];
      let release = () => {};
      const base = { agent_id: "agent-a", conversation_id: "c", description: null, timezone: "UTC", recurring: true };
      const schedules: Schedules = new Schedules(join(dir, "crons.json"), async (_a, _c, text) => {
        fired.push(text);
        schedules.create({ ...base, name: "later", cron: "0 18 * * *", prompt: "evening" }, new Date("2026-10-10T09:00:00Z"));
        schedules.cancel("agent-a", "other");
        await new Promise<void>((r) => (release = r));
        return null;
      });
      const made = new Date("2026-10-10T00:00:00Z");
      schedules.create({ ...base, name: "standup", cron: "0 9 * * *", prompt: "post" }, made);
      schedules.create({ ...base, name: "other", cron: "0 12 * * *", prompt: "noon" }, made);
      const first = schedules.tick(new Date("2026-10-10T09:00:00Z"));
      await new Promise((r) => setTimeout(r, 10));
      expect(await schedules.tick(new Date("2026-10-10T09:00:30Z"))).toBe(0);
      release();
      expect(await first).toBe(1);
      expect(fired).toHaveLength(1);
      expect(schedules.list().map((t) => [t.name, t.status, t.fire_count])).toEqual([
        ["standup", "active", 1],
        ["other", "cancelled", 0],
        ["later", "active", 0],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
