import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const sessions = new Map();
let nextSession = 1;
let nextRequest = 1;
const waiting = new Map();
const cancels = new Map();
let costSoFar = 0;
let signedIn = !process.env.FAKE_ACP_AUTH;
const signedOut = (msg) => send({ id: msg.id, error: { code: -32000, message: "Authentication required" } });
const logRpc = (msg) => {
  if (process.env.FAKE_ACP_LOG && msg.method) appendFileSync(process.env.FAKE_ACP_LOG, `${JSON.stringify({ method: msg.method, params: msg.params })}\n`);
};

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const update = (sessionId, u) => send({ method: "session/update", params: { sessionId, update: u } });
const say = (sessionId, text) => update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = `agent-${nextRequest++}`;
    waiting.set(id, resolve);
    send({ id, method, params });
  });

const MODES = process.env.FAKE_ACP_MODES
  ? JSON.parse(process.env.FAKE_ACP_MODES)
  : {
      currentModeId: "default",
      availableModes: [
        { id: "default", name: "Default" },
        { id: "plan", name: "Plan" },
      ],
    };
const modelOption = (value) => ({
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: value,
  options: [
    { value: "default", name: "Default" },
    { value: "sonnet", name: "Sonnet" },
  ],
});

// Outside (Claude Code): Claude's adapter offers effort levels that change with the model, and "ultra" is one loki
// has no word for.
const LEVELS = { default: ["low", "medium", "high"], sonnet: ["low", "high", "max", "ultra"] };
const effortOption = (s) => ({
  id: "effort",
  name: "Effort",
  category: "thought_level",
  type: "select",
  currentValue: s.effort,
  options: [{ value: "default", name: "Default" }, ...LEVELS[s.model].map((l) => ({ value: l, name: l }))],
});
const options = (s) => [modelOption(s.model), effortOption(s)];

function open(sessionId, params) {
  const prompt = params.systemPrompt?.content?.map((c) => c.text).join("\n") ?? null;
  const servers = (params.mcpServers ?? []).map((m) => `${m.name} ${m.url ?? m.command}`).join(", ") || "none";
  const allowed = params._meta?.claudeCode?.options?.allowedTools?.join(", ") || "none";
  const s = { mode: MODES.currentModeId, model: "default", effort: "default", systemPrompt: prompt, firstPrompt: null, servers, allowed };
  sessions.set(sessionId, s);
  return { modes: { ...MODES }, configOptions: options(s) };
}

async function prompt(params) {
  const id = params.sessionId;
  const s = sessions.get(id);
  const text = params.prompt
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("\n");
  s.firstPrompt ??= text;
  const usage = { inputTokens: 100, outputTokens: 20, cachedReadTokens: 50, cachedWriteTokens: 10, totalTokens: 180 };
  if (text.includes("crash")) {
    say(id, "about to stop");
    setTimeout(() => process.exit(3), 20);
    return new Promise(() => {});
  }
  if (text.includes("prompt?")) {
    say(id, `system: ${s.systemPrompt ?? "none"} | first: ${s.firstPrompt}`);
    return { stopReason: "end_turn" };
  }
  if (text.includes("signin")) {
    const answer = await ask("elicitation/create", {
      mode: "url",
      sessionId: id,
      message: "Authenticate with MCP server notion",
      url: "https://signin.example.com/authorize?state=1",
      elicitationId: "sign-in-1",
    });
    say(id, `sign-in ${answer.action}`);
    return { stopReason: "end_turn" };
  }
  if (text.includes("mcp?")) {
    say(id, `mcp: ${s.servers} | allowed: ${s.allowed}`);
    return { stopReason: "end_turn" };
  }
  if (text.includes("effort?")) {
    say(id, `model ${s.model}, effort ${s.effort}`);
    return { stopReason: "end_turn" };
  }
  if (text.includes("mode?")) {
    say(id, `mode ${s.mode}, model ${s.model}`);
    return { stopReason: "end_turn" };
  }
  if (text.includes("deaf")) {
    say(id, "working");
    return new Promise(() => {});
  }
  if (text.includes("wait")) {
    say(id, "working");
    return new Promise((resolve) => cancels.set(id, () => resolve({ stopReason: "cancelled" })));
  }
  if (text.includes("compaction")) {
    update(id, { sessionUpdate: "compaction_update", compactionId: "cmp-1", status: "in_progress" });
    update(id, { sessionUpdate: "compaction_summary_chunk", compactionId: "cmp-1", content: { type: "text", text: "Earlier: agreed on " } });
    update(id, { sessionUpdate: "compaction_summary_chunk", compactionId: "cmp-1", content: { type: "text", text: "the plan." } });
    update(id, { sessionUpdate: "compaction_update", compactionId: "cmp-1", status: "completed" });
    say(id, "compacted");
    return { stopReason: "end_turn" };
  }
  if (text.includes("notice-error")) {
    update(id, { sessionUpdate: "notice", severity: "error", title: "Rate limit", description: "Slow down" });
    say(id, "after notice");
    return { stopReason: "end_turn" };
  }
  if (text.includes("delete-file")) {
    update(id, {
      sessionUpdate: "tool_call",
      toolCallId: "call-del",
      title: "Delete old.txt",
      kind: "edit",
      status: "completed",
      rawInput: { path: "old.txt" },
      content: [{ type: "diff", path: "old.txt", oldText: "old\n", newText: "" }],
    });
    say(id, "deleted");
    return { stopReason: "end_turn" };
  }
  if (text.includes("resource-tool")) {
    update(id, {
      sessionUpdate: "tool_call",
      toolCallId: "call-res",
      title: "Read doc",
      kind: "read",
      status: "completed",
      rawInput: { path: "doc.md" },
      content: [
        { type: "content", content: { type: "resource_link", uri: "file:///doc.md", name: "doc.md", title: "Doc" } },
        { type: "content", content: { type: "resource", resource: { uri: "file:///body.txt", text: "resource body" } } },
      ],
    });
    say(id, "read");
    return { stopReason: "end_turn" };
  }
  if (text.includes("config-sync")) {
    s.model = "sonnet";
    s.mode = "plan";
    update(id, {
      sessionUpdate: "config_option_update",
      configOptions: [
        ...options(s),
        {
          id: "mode",
          name: "Mode",
          category: "mode",
          type: "select",
          currentValue: "plan",
          options: [
            { value: "default", name: "Default" },
            { value: "plan", name: "Plan" },
          ],
        },
      ],
    });
    say(id, "synced");
    return { stopReason: "end_turn" };
  }
  if (text.includes("thoughts")) {
    say(id, "thoughtful");
    return { stopReason: "end_turn", usage: { ...usage, thoughtTokens: 42 } };
  }
  if (text.includes("write")) {
    update(id, { sessionUpdate: "tool_call", toolCallId: "call-w", title: "Preparing file…", kind: "edit", status: "pending" });
    update(id, { sessionUpdate: "tool_call_update", toolCallId: "call-w", title: "Write a.txt", rawInput: { path: "a.txt", content: "a\n" } });
    update(id, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-w",
      status: "completed",
      content: [{ type: "diff", path: "a.txt", oldText: null, newText: "a\n" }],
    });
    say(id, "written");
    return { stopReason: "end_turn" };
  }
  if (text.includes("think")) {
    update(id, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "The table has a date " } });
    update(id, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "column; group by week." } });
    update(id, {
      sessionUpdate: "tool_call",
      toolCallId: "call-t",
      title: "Read signups.csv",
      kind: "read",
      status: "pending",
      rawInput: { path: "signups.csv" },
    });
    update(id, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-t",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "date,count" } }],
    });
    update(id, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Twelve weeks of data." } });
    say(id, "grouped");
    return { stopReason: "end_turn" };
  }
  if (text.includes("plan")) {
    update(id, {
      sessionUpdate: "plan",
      entries: [
        { content: "read the file", priority: "high", status: "completed" },
        { content: "change it", priority: "high", status: "pending" },
      ],
    });
    say(id, "planned");
    return { stopReason: "end_turn" };
  }
  if (text.includes("long story")) {
    for (let i = 1; i <= 12; i++)
      say(
        id,
        `Part ${i}. The seed swap began with a shoebox of envelopes on a folding table, and each spring it grew by another table, another town and another dozen kinds of bean.\n\n`,
      );
    return { stopReason: "end_turn" };
  }
  if (text.includes("edit")) {
    say(id, "Let me edit it.");
    const toolCall = { toolCallId: "call-1", title: "Edit notes.txt", kind: "edit", status: "pending", rawInput: { path: "notes.txt" } };
    update(id, { sessionUpdate: "tool_call", ...toolCall });
    const answer = await ask("session/request_permission", {
      sessionId: id,
      toolCall,
      options: [
        { optionId: "yes", name: "Allow", kind: "allow_once" },
        { optionId: "always", name: "Always allow", kind: "allow_always" },
        { optionId: "no", name: "Reject", kind: "reject_once" },
      ],
    });
    const allowed = answer.outcome?.outcome === "selected" && answer.outcome.optionId !== "no";
    if (allowed) {
      update(id, {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-1",
        status: "completed",
        content: [{ type: "diff", path: "notes.txt", oldText: "old", newText: "new" }],
      });
      say(id, `edited (${answer.outcome.optionId})`);
    } else {
      update(id, { sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "failed", rawOutput: "refused" });
      say(id, answer.outcome?.outcome === "cancelled" ? "cancelled" : "not edited");
    }
    return { stopReason: answer.outcome?.outcome === "cancelled" ? "cancelled" : "end_turn" };
  }
  say(id, "Hi ");
  say(id, "there");
  costSoFar += 0.25;
  update(id, {
    sessionUpdate: "usage_update",
    used: 180,
    size: 200000,
    cost: { amount: costSoFar, currency: "USD" },
    _meta: { "_claude/model": "fake-sonnet" },
  });
  return { stopReason: "end_turn", usage };
}

async function handle(msg) {
  if (msg.id !== undefined && msg.method === undefined) {
    waiting.get(msg.id)?.(msg.result ?? {});
    waiting.delete(msg.id);
    return;
  }
  const ok = (result) => send({ id: msg.id, result });
  const p = msg.params ?? {};
  logRpc(msg);
  switch (msg.method) {
    case "initialize":
      return ok({
        protocolVersion: process.env.FAKE_ACP_PROTOCOL_VERSION ? Number(process.env.FAKE_ACP_PROTOCOL_VERSION) : 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: process.env.FAKE_ACP_NO_IMAGE ? {} : { image: true },
          mcpCapabilities: process.env.FAKE_ACP_NO_HTTP_MCP ? {} : { http: true },
          sessionCapabilities: {
            ...(process.env.FAKE_ACP_NO_SYSTEM_PROMPT ? {} : { systemPrompt: { mode: { append: {} } } }),
            ...(process.env.FAKE_ACP_RESUME ? { resume: {}, close: {} } : {}),
          },
        },
        agentInfo: { name: "fake-acp", version: "1" },
        authMethods: process.env.FAKE_ACP_AUTH ? [{ id: process.env.FAKE_ACP_AUTH, name: "Fake login" }] : [],
      });
    case "authenticate":
      if (p.methodId !== process.env.FAKE_ACP_AUTH) return send({ id: msg.id, error: { code: -32602, message: `no sign-in method ${p.methodId}` } });
      signedIn = true;
      return ok({});
    case "session/new": {
      if (!signedIn) return signedOut(msg);
      if (process.env.FAKE_ACP_HANG_FIRST_SESSION && nextSession === 1) {
        nextSession++;
        process.stderr.write("fake-acp: holding the first session\n");
        return;
      }
      const sessionId = `s-${process.pid}-${nextSession++}`;
      if (process.env.FAKE_ACP_ELICIT_ON_NEW && nextSession === 2) {
        const answer = await ask("elicitation/create", {
          mode: "url",
          sessionId,
          message: "Authenticate before session",
          url: "https://signin.example.com/new",
          elicitationId: "sign-in-new",
        });
        if (answer.action !== "accept") return send({ id: msg.id, error: { code: -32000, message: "elicitation declined" } });
      }
      ok({ sessionId, ...open(sessionId, p) });
      // Outside (Claude Code): Claude's adapter sends the session's commands after the session.
      update(sessionId, {
        sessionUpdate: "available_commands_update",
        availableCommands: [{ name: "review", description: "review the changes", input: { hint: "[branch]" } }],
      });
      return;
    }
    case "session/resume": {
      if (!signedIn) return signedOut(msg);
      if (p.sessionId === "gone") return send({ id: msg.id, error: { code: -32002, message: "no such session" } });
      if (process.env.FAKE_ACP_RESUMED_COST) costSoFar = Number(process.env.FAKE_ACP_RESUMED_COST);
      return ok(open(p.sessionId, p));
    }
    case "session/close":
      sessions.delete(p.sessionId);
      return ok({});
    case "session/load": {
      if (!signedIn) return signedOut(msg);
      if (p.sessionId === "gone") return send({ id: msg.id, error: { code: -32002, message: "no such session" } });
      // Outside (ACP): the agent replays a loaded session's history, which a client that keeps its own copy drops.
      update(p.sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text: "replayed question" } });
      update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "replayed answer" } });
      return ok(open(p.sessionId, p));
    }
    case "session/prompt":
      if (p.prompt.some((b) => b.type === "text" && b.text.includes("auth")))
        return send({ id: msg.id, error: { code: -32000, message: "Authentication required" } });
      return ok(await prompt(p));
    case "session/cancel":
      cancels.get(p.sessionId)?.();
      cancels.delete(p.sessionId);
      return;
    case "session/set_mode":
      if (process.env.FAKE_ACP_FAIL_SET_MODE) return send({ id: msg.id, error: { code: -32000, message: "mode change refused" } });
      sessions.get(p.sessionId).mode = p.modeId;
      update(p.sessionId, { sessionUpdate: "current_mode_update", currentModeId: p.modeId });
      return ok({});
    case "session/set_config_option": {
      const s = sessions.get(p.sessionId);
      // Outside (Claude Code): Claude's adapter starts a new model on its default effort.
      if (p.configId === "model") Object.assign(s, { model: p.value, effort: "default" });
      else s.effort = p.value;
      return ok({ configOptions: options(s) });
    }
    default:
      if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: `no method ${msg.method}` } });
  }
}

process.stderr.write("fake-acp: ready\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim()) void handle(JSON.parse(line));
});
