import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const sessions = new Map();
let nextSession = 1;
let nextRequest = 1;
const waiting = new Map();
const cancels = new Map();
const heldSetModes = [];
let activePrompts = 0;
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
  const permissionMode = params._meta?.claudeCode?.options?.permissionMode ?? "none";
  const s = {
    mode: MODES.currentModeId,
    model: process.env.FAKE_ACP_MODELS_ONLY ? "anthropic/claude-sonnet-4-5" : "default",
    effort: "default",
    systemPrompt: prompt,
    firstPrompt: null,
    servers,
    allowed,
    permissionMode,
  };
  sessions.set(sessionId, s);
  if (process.env.FAKE_ACP_MODELS_ONLY) {
    return {
      modes: { ...MODES },
      models: {
        currentModelId: s.model,
        availableModels: [
          { modelId: "anthropic/claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
          { modelId: "openai/gpt-5", name: "GPT-5" },
        ],
      },
    };
  }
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
  if (text.includes("perm-mode?")) {
    say(id, `permissionMode: ${s.permissionMode}, mode: ${s.mode}`);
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
  if (text.includes("cancel-rpc-error")) {
    say(id, "working");
    return new Promise((resolve) => cancels.set(id, () => resolve({ __rpcError: { code: -32800, message: "Request cancelled" } })));
  }
  if (text.includes("transient-error")) {
    process.stderr.write("transient stderr line\n");
    return { __rpcError: { code: -32603, message: "temporary error" } };
  }
  if (text.includes("parallel-tools")) {
    say(id, "First text");
    update(id, { sessionUpdate: "tool_call", toolCallId: "call-a", title: "Tool A", kind: "read", status: "in_progress", rawInput: { path: "a.txt" } });
    say(id, "Second text");
    update(id, { sessionUpdate: "tool_call", toolCallId: "call-b", title: "Tool B", kind: "read", status: "in_progress", rawInput: { path: "b.txt" } });
    update(id, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-b",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "B done" } }],
    });
    update(id, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-a",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "A done" } }],
    });
    say(id, "All done");
    return { stopReason: "end_turn" };
  }
  if (text.includes("zero-arg-tool")) {
    update(id, { sessionUpdate: "tool_call", toolCallId: "call-z", title: "Zero arg tool", kind: "read", status: "in_progress", rawInput: {} });
    await new Promise((r) => setTimeout(r, 30));
    update(id, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-z",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "ok" } }],
    });
    say(id, "zero done");
    return { stopReason: "end_turn" };
  }
  if (text.includes("thought-only")) {
    update(id, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Silent reasoning." } });
    return { stopReason: "end_turn" };
  }
  if (text.includes("empty-config-update")) {
    update(id, { sessionUpdate: "config_option_update", configOptions: [] });
    update(id, { sessionUpdate: "available_commands_update", availableCommands: [] });
    say(id, "kept cache");
    return { stopReason: "end_turn" };
  }
  if (text.includes("multi-perm")) {
    const toolCall = { toolCallId: "call-plan", title: "Ready to code?", kind: "switch_mode", status: "pending", rawInput: { plan: "step 1" } };
    update(id, { sessionUpdate: "tool_call", ...toolCall });
    const answer = await ask("session/request_permission", {
      sessionId: id,
      toolCall,
      options: [
        { optionId: "bypass", name: "Yes, bypass permissions", kind: "allow_always" },
        { optionId: "accept-edits", name: "Yes, auto-accept edits", kind: "allow_always" },
        { optionId: "manual", name: "Yes, manually approve", kind: "allow_once" },
        { optionId: "no", name: "No, keep planning", kind: "reject_once" },
      ],
    });
    if (answer.outcome?.outcome === "selected" && answer.outcome.optionId !== "no") {
      update(id, { sessionUpdate: "tool_call_update", toolCallId: "call-plan", status: "completed", rawOutput: answer.outcome.optionId });
      say(id, `selected ${answer.outcome.optionId}`);
    } else {
      const deny = answer._meta?.claudeCode?.denyMessage ?? "";
      update(id, { sessionUpdate: "tool_call_update", toolCallId: "call-plan", status: "failed", rawOutput: deny || "denied" });
      say(id, deny ? `denied: ${deny}` : "denied");
    }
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
  if (text.includes("token-usage")) {
    update(id, {
      sessionUpdate: "token_usage",
      model: "fake-sonnet",
      usage: { inputTokens: 60, outputTokens: 15, cachedReadTokens: 25, cachedWriteTokens: 5, thoughtTokens: 10, totalTokens: 75 },
    });
    update(id, {
      sessionUpdate: "token_usage",
      model: "fake-sonnet",
      usage: { inputTokens: 40, outputTokens: 5, cachedReadTokens: 10, cachedWriteTokens: 2, thoughtTokens: 4, totalTokens: 45 },
    });
    say(id, "counted");
    return { stopReason: "end_turn" };
  }
  if (text.includes("opencode-todowrite")) {
    update(id, {
      sessionUpdate: "tool_call",
      toolCallId: "call-oc-todo",
      title: "todowrite",
      kind: "other",
      status: "in_progress",
      rawInput: { todos: [{ id: "1", content: "Check plan", status: "in_progress", priority: "high" }] },
    });
    update(id, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-oc-todo",
      title: "1 todo",
      status: "completed",
      rawInput: null,
      rawOutput: "ok",
    });
    say(id, "todos updated");
    return { stopReason: "end_turn" };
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
  if (text.includes("update-steps-tool")) {
    update(id, {
      sessionUpdate: "tool_call",
      toolCallId: "call-steps",
      title: "Run update_steps",
      name: "update_steps",
      kind: "other",
      status: "in_progress",
      rawInput: {
        steps: [
          { title: "Verify PR #2575", status: "done" },
          { title: "Deploy hotfix", status: "in_progress" },
          { title: "Check logs", status: "skipped" },
          { title: "Smoke test", status: "failed" },
          { title: "Promote to prod", status: "pending" },
        ],
      },
    });
    update(id, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-steps",
      status: "completed",
      rawInput: null,
      rawOutput: "done",
    });
    say(id, "steps updated");
    return { stopReason: "end_turn" };
  }
  if (text.includes("plan-quirks")) {
    say(id, "Before plan.");
    update(id, { sessionUpdate: "plan", entries: [] });
    update(id, {
      sessionUpdate: "plan",
      entries: [
        { content: "Line one\nLine two", priority: "high", status: "completed" },
        { content: "Wait step", priority: "low", status: "pending" },
      ],
    });
    say(id, "After first plan.");
    update(id, {
      sessionUpdate: "plan_update",
      plan: {
        type: "items",
        planId: "p1",
        entries: [{ content: "Updated item", priority: "medium", status: "in_progress" }],
      },
    });
    update(id, { sessionUpdate: "plan_removed", planId: "p1" });
    say(id, "Done planning.");
    return { stopReason: "end_turn" };
  }
  if (text.includes("tool-edge-cases")) {
    update(id, {
      sessionUpdate: "tool_call",
      toolCallId: "call-null",
      title: "Run read_file",
      name: "read_file",
      kind: "read",
      status: "in_progress",
      rawInput: { Path: "/tmp/a.txt" },
      content: [{ type: "content", content: { type: "text", text: "interim output" } }],
    });
    update(id, {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-null",
      status: "completed",
      rawInput: null,
      rawOutput: "final raw output",
    });
    update(id, {
      sessionUpdate: "tool_call",
      toolCallId: "call-loc",
      title: "Read via location",
      kind: "read",
      status: "completed",
      locations: [{ path: "/tmp/loc.txt" }],
      rawInput: {},
    });
    update(id, {
      sessionUpdate: "tool_call",
      toolCallId: "call-unfinished",
      title: "Interrupted step",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "sleep 10" },
    });
    say(id, "edges done");
    return { stopReason: "end_turn" };
  }
  if (text.includes("text-thought-tool")) {
    say(id, "Intro words.");
    update(id, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Need to check file." } });
    update(id, {
      sessionUpdate: "tool_call",
      toolCallId: "call-tt",
      title: "Read file",
      name: "read_file",
      kind: "read",
      status: "completed",
      rawInput: { Path: "b.txt" },
      content: [{ type: "content", content: { type: "text", text: "ok" } }],
    });
    say(id, "Finished.");
    return { stopReason: "end_turn" };
  }
  if (text.includes("form-elicit")) {
    const answer = await ask("elicitation/create", {
      mode: "form",
      sessionId: id,
      message: "Configure deployment",
      requestedSchema: {
        type: "object",
        properties: {
          env: {
            type: "string",
            title: "Environment",
            oneOf: [
              { const: "stg", title: "Staging" },
              { const: "prod", title: "Production" },
            ],
          },
          targets: {
            type: "array",
            title: "Regions",
            items: {
              anyOf: [
                { const: "us-east", title: "US East" },
                { const: "eu-west", title: "EU West" },
              ],
            },
          },
          confirm: { type: "boolean", title: "Proceed?" },
          retries: { type: "integer", title: "Retries" },
          note: { type: "string", title: "Release note" },
        },
        required: ["env"],
      },
    });
    say(id, `form ${answer.action}: ${JSON.stringify(answer.content ?? {})}`);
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
  const askOnceTool = async (callId, title, kind, rawInput) => {
    const toolCall = { toolCallId: callId, title, kind, status: "pending", rawInput };
    update(id, { sessionUpdate: "tool_call", ...toolCall });
    const answer = await ask("session/request_permission", {
      sessionId: id,
      toolCall,
      options: [
        { optionId: "yes", name: "Allow", kind: "allow_once" },
        { optionId: "no", name: "Deny", kind: "reject_once" },
      ],
    });
    const allowed = answer.outcome?.outcome === "selected" && answer.outcome.optionId === "yes";
    update(id, { sessionUpdate: "tool_call_update", toolCallId: callId, status: allowed ? "completed" : "failed", rawOutput: allowed ? "ok" : "denied" });
    say(id, allowed ? `allowed ${title}` : `denied ${title}`);
    return { stopReason: "end_turn" };
  };
  if (text.includes("agy-mcp-read")) return askOnceTool("call-agy-read", "Run mcp_fmt-outline_list_documents", "other", { query: "CRM" });
  if (text.includes("agy-mcp-create")) return askOnceTool("call-agy-create", "Run mcp_fmt-outline_create_document", "other", { title: "Spec" });
  if (text.includes("agy-loki-ask")) return askOnceTool("call-agy-ask", "Run mcp_loki_user_ask", "other", { questions: [] });
  if (text.includes("agy-pass-mem")) return askOnceTool("call-agy-mem", "Run mcp_loki_memory_write", "other", { path: "note.md", content: "hi" });
  if (text.includes("agy-prose-once")) return askOnceTool("call-agy-prose", "Edit notes.txt", "edit", { path: "notes.txt" });
  if (text.includes("opencode-mcp-read")) return askOnceTool("call-oc-loki-read", "loki_memory_read", "other", { path: "note.md" });
  if (text.includes("opencode-ext-mcp-read")) return askOnceTool("call-oc-ext-read", "fmt-outline_list_documents", "other", { query: "CRM" });
  if (text.includes("opencode-loki-ask")) return askOnceTool("call-oc-ask", "loki_user_ask", "other", { questions: [] });
  if (text.includes("opencode-loki-script")) return askOnceTool("call-oc-script", "loki_script", "other", { code: "return 1" });
  if (text.includes("opencode-ext-dir")) return askOnceTool("call-oc-ext", "external_directory", "other", { path: "/etc/hosts" });
  if (text.includes("opencode-pass-mem")) return askOnceTool("call-oc-mem", "loki_memory_write", "other", { path: "note.md", content: "hi" });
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
    case "initialize": {
      const antigravity = Boolean(process.env.FAKE_ACP_ANTIGRAVITY);
      const mcpCapabilities = antigravity
        ? process.env.FAKE_ACP_EXPLICIT_NO_HTTP_MCP
          ? { http: false }
          : undefined
        : process.env.FAKE_ACP_NO_HTTP_MCP
          ? {}
          : { http: true };
      return ok({
        protocolVersion: process.env.FAKE_ACP_PROTOCOL_VERSION ? Number(process.env.FAKE_ACP_PROTOCOL_VERSION) : 1,
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: process.env.FAKE_ACP_NO_IMAGE ? {} : { image: true },
          ...(mcpCapabilities ? { mcpCapabilities } : {}),
          ...(antigravity ? { _meta: { antigravity: { tier: true, systemPrompt: { append: true }, autoReview: true } } } : {}),
          sessionCapabilities: {
            ...(process.env.FAKE_ACP_NO_SYSTEM_PROMPT ? {} : { systemPrompt: { mode: { append: {} } } }),
            ...(process.env.FAKE_ACP_RESUME ? { resume: {}, close: {} } : {}),
          },
        },
        agentInfo: antigravity ? { name: "Antigravity ACP Server", version: "1.5.25" } : { name: "fake-acp", version: "1" },
        authMethods: process.env.FAKE_ACP_AUTH ? [{ id: process.env.FAKE_ACP_AUTH, name: "Fake login" }] : [],
      });
    }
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
      if (process.env.FAKE_ACP_EARLY_CONFIG) {
        update(sessionId, {
          sessionUpdate: "config_option_update",
          configOptions: [
            ...options({ model: "default", effort: "default" }),
            {
              id: "mode",
              name: "Mode",
              category: "mode",
              type: "select",
              currentValue: MODES.currentModeId,
              options: MODES.availableModes.map((m) => ({ value: m.id, name: m.name })),
            },
          ],
        });
        update(sessionId, { sessionUpdate: "current_mode_update", currentModeId: MODES.currentModeId });
      }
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
      if (process.env.FAKE_ACP_ELICIT_ON_RESUME) {
        const answer = await ask("elicitation/create", {
          mode: "url",
          sessionId: p.sessionId,
          message: "Authenticate on resume",
          url: "https://signin.example.com/resume",
          elicitationId: "sign-in-resume",
        });
        if (answer.action !== "accept") return send({ id: msg.id, error: { code: -32000, message: "elicitation declined" } });
      }
      if (process.env.FAKE_ACP_RESUMED_COST) costSoFar = Number(process.env.FAKE_ACP_RESUMED_COST);
      if (process.env.FAKE_ACP_EMIT_BASELINE_COST) {
        costSoFar = Number(process.env.FAKE_ACP_EMIT_BASELINE_COST);
        update(p.sessionId, { sessionUpdate: "usage_update", used: 0, size: 200000, cost: { amount: costSoFar, currency: "USD" } });
      }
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
    case "session/prompt": {
      if (p.prompt.some((b) => b.type === "text" && b.text.includes("auth")))
        return send({ id: msg.id, error: { code: -32000, message: "Authentication required" } });
      activePrompts++;
      try {
        const result = await prompt(p);
        if (result?.__rpcError) return send({ id: msg.id, error: result.__rpcError });
        return ok(result);
      } finally {
        activePrompts--;
        while (heldSetModes.length) {
          const resume = heldSetModes.shift();
          setTimeout(resume, 20);
        }
      }
    }
    case "session/cancel":
      cancels.get(p.sessionId)?.();
      cancels.delete(p.sessionId);
      return;
    case "session/set_mode":
      if (process.env.FAKE_ACP_FAIL_SET_MODE) return send({ id: msg.id, error: { code: -32000, message: "mode change refused" } });
      if (process.env.FAKE_ACP_FAIL_SET_MODE_BUSY && activePrompts > 0) {
        return send({ id: msg.id, error: { code: -32000, message: "busy right now" } });
      }
      if (process.env.FAKE_ACP_HANG_SET_MODE_BUSY && activePrompts > 0) {
        heldSetModes.push(() => {
          sessions.get(p.sessionId).mode = p.modeId;
          update(p.sessionId, { sessionUpdate: "current_mode_update", currentModeId: p.modeId });
          ok({});
        });
        return;
      }
      sessions.get(p.sessionId).mode = p.modeId;
      update(p.sessionId, { sessionUpdate: "current_mode_update", currentModeId: p.modeId });
      return ok({});
    case "session/set_config_option": {
      if (process.env.FAKE_ACP_FAIL_SET_CONFIG) return send({ id: msg.id, error: { code: -32000, message: "config change refused" } });
      const s = sessions.get(p.sessionId);
      // Outside (Claude Code): Claude's adapter starts a new model on its default effort.
      if (p.configId === "model") Object.assign(s, { model: p.value, effort: "default" });
      else s.effort = p.value;
      return ok({ configOptions: options(s) });
    }
    case "session/set_model": {
      const s = sessions.get(p.sessionId);
      s.model = p.modelId;
      return ok({});
    }
    default:
      if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: `no method ${msg.method}` } });
  }
}

process.stderr.write("fake-acp: ready\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim()) void handle(JSON.parse(line));
});
