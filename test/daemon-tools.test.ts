import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, MemoryStorage, type ToolExecutionApi } from "@earendil-works/pi-durable";
import { AgentStore } from "../daemon/kernel/index.ts";
import { readOnlyExtension } from "../daemon/read-only-gate.ts";
import { skillsExtension, skillsOf } from "../daemon/skills.ts";
import { subagentExtension } from "../daemon/subagents.ts";
import { createAgent } from "../daemon/store/agents.ts";
import { memoryRoot } from "../daemon/memory.ts";
import { SCRIPT_FILE_TOOLS } from "../daemon/scripts.ts";
import { must } from "./fixtures/must.ts";

const ctx = BACKGROUND_CONTEXT;

async function chatWith(cwd: string, extensions: Array<ReturnType<typeof readOnlyExtension>>, agent?: { id: string; name: string }) {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  for (const e of extensions) registry.install(e);
  const store = await AgentStore.open({ storage: new MemoryStorage() }, { models, registry }, ctx);
  if (agent) await store.setAgent(agent, ctx);
  const chat = await store.createChat("c", { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id }, cwd } }, ctx);
  const sent: string[] = [];
  const reply = (m: ReturnType<typeof fauxAssistantMessage>) => (c: { systemPrompt?: string; messages: unknown[] }) => (sent.push(JSON.stringify(c)), m);
  const results = async () => (await store.entries(chat, ctx)).filter((e) => e.kind === "pi.tool-result").map((e) => JSON.stringify(e.model));
  return { faux, store, chat, sent, reply, results };
}

describe("file tools", () => {
  test("find and grep live only on read-only subagents and are excluded from normal chats and codemode", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-tools-"));
    try {
      mkdirSync(join(dir, "src"));
      mkdirSync(join(dir, "node_modules"));
      writeFileSync(join(dir, "src", "a.ts"), "export const answer = 42;\n");
      writeFileSync(join(dir, "README.md"), "# hello\n");
      writeFileSync(join(dir, "node_modules", "x.ts"), "answer");
      expect(SCRIPT_FILE_TOOLS.has("find")).toBe(false);
      expect(SCRIPT_FILE_TOOLS.has("grep")).toBe(false);
      const extension = readOnlyExtension(dir);
      const api = { agent: () => Promise.resolve({ cwd: dir }) } as unknown as ToolExecutionApi;
      const run = async (name: string, args: Record<string, unknown>) => {
        const tool = must(
          extension.tools?.find((t) => t.name === name),
          name,
        );
        return JSON.stringify(await tool.execute(args, api, ctx));
      };
      expect(await run("find", { max_depth: 1 })).toContain("README.md\\nsrc/");
      const find = await run("find", { pattern: "**/*.ts" });
      expect(find).toContain("src/a.ts");
      expect(find).not.toContain("node_modules");
      const grep = await run("grep", { pattern: "answer" });
      expect(grep).toContain("a.ts:1:export const answer = 42;");
      expect(grep).not.toContain("node_modules");
      const t = await chatWith(dir, [extension]);
      t.faux.setResponses([t.reply(fauxAssistantMessage("hi"))]);
      await (await t.chat.submit({ type: "input", content: "look" }, ctx)).wait(ctx);
      expect(t.sent[0]).not.toContain('"name":"find"');
      expect(t.sent[0]).not.toContain('"name":"grep"');
      expect(t.sent[0]).not.toContain('"name":"ls"');
      expect(extension.tools?.map((tool) => tool.name).sort()).toEqual(["find", "grep"]);
      await t.store.close(ctx);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const ripgrepInstalled = spawnSync("rg", ["--version"]).status === 0;
const unreadableFolderHolds = process.platform !== "win32" && process.getuid?.() !== 0;
const ripgrep = ripgrepInstalled && unreadableFolderHolds;

describe("grep when ripgrep cannot search all of the folder", () => {
  test.skipIf(!ripgrep)("a folder it may not read still answers with what it found elsewhere, and says so", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-grep-"));
    const locked = join(dir, "locked");
    try {
      mkdirSync(locked);
      writeFileSync(join(dir, "a.ts"), "export const answer = 42;\n");
      writeFileSync(join(locked, "b.ts"), "answer");
      chmodSync(locked, 0o000);
      const tool = must(
        readOnlyExtension(dir).tools?.find((t) => t.name === "grep"),
        "grep",
      );
      const api = { agent: () => Promise.resolve({ cwd: dir }) } as unknown as ToolExecutionApi;
      const out = JSON.stringify(await tool.execute({ pattern: "answer" }, api, ctx));
      expect(out).toContain("a.ts:1:export const answer = 42;");
      expect(out).toContain("some of it could not be searched");
      await expect(tool.execute({ pattern: "(" }, api, ctx)).rejects.toThrow();
    } finally {
      chmodSync(locked, 0o700);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("skills and project instructions", () => {
  test("the agent's own skills and the global ones are listed under their folders, read with read; the folder's AGENTS.md is a section", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-skills-"));
    try {
      const agentId = await createAgent(dir, { name: "Ada" });
      const own = join(memoryRoot(dir, agentId), "skills", "tea");
      mkdirSync(own, { recursive: true });
      writeFileSync(join(own, "SKILL.md"), "---\ndescription: brew tea properly\n---\n# Tea\nSteep three minutes.\n");
      const shared = join(dir, "shared", "unslop");
      mkdirSync(shared, { recursive: true });
      writeFileSync(join(shared, "SKILL.md"), "---\ndescription: write plainly\n---\n");
      const globalDir = join(dir, "global");
      mkdirSync(globalDir);
      symlinkSync(shared, join(globalDir, "unslop"));
      const project = join(dir, "project");
      mkdirSync(project);
      writeFileSync(join(project, "AGENTS.md"), "Use bun, never npm.\n");
      expect(skillsOf(dir, agentId, globalDir).map((s) => [s.name, s.description])).toEqual([
        ["tea", "brew tea properly"],
        ["unslop", "write plainly"],
      ]);
      const t = await chatWith(project, [skillsExtension(dir, globalDir)], { id: agentId, name: "Ada" });
      t.faux.setResponses([t.reply(fauxAssistantMessage("ok"))]);
      await (await t.chat.submit({ type: "input", content: "tea please" }, ctx)).wait(ctx);
      const sent = (text: string) => JSON.stringify(text).slice(1, -1);
      expect(t.sent[0]).toContain(sent(`Your own, each at ${join(memoryRoot(dir, agentId), "skills", "<name>", "SKILL.md")}:\n- tea: brew tea properly`));
      expect(t.sent[0]).toContain(sent(`Global, each at ${join(globalDir, "<name>", "SKILL.md")}:\n- unslop: write plainly`));
      expect(t.sent[0]).toContain("Use bun, never npm.");
      expect(t.sent[0]).not.toContain("Skill tool");
      await t.store.close(ctx);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("subagents", () => {
  test("a helper runs the task in its own conversation, uses optional cwd, and returns its final answer (skipping tool-turn preambles)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-sub-"));
    const subDir = join(dir, "packages", "sub");
    mkdirSync(subDir, { recursive: true });
    writeFileSync(join(subDir, "note.txt"), "inside sub\n");
    try {
      const files = { name: "test.files", tools: readOnlyExtension(dir).tools };
      const t = await chatWith(dir, [files, subagentExtension()]);
      t.faux.setResponses([
        t.reply(
          fauxAssistantMessage(fauxToolCall("subagent", { description: "inspect sub", prompt: "Inspect note.txt.", cwd: "packages/sub" }), {
            stopReason: "toolUse",
          }),
        ),
        t.reply(
          fauxAssistantMessage([{ type: "text", text: "Let me search note.txt first." }, fauxToolCall("grep", { pattern: "inside" })], {
            stopReason: "toolUse",
          }),
        ),
        t.reply(fauxAssistantMessage("Final answer: inside sub")),
        t.reply(fauxAssistantMessage("The helper checked it.")),
      ]);
      await (await t.chat.submit({ type: "input", content: "delegate" }, ctx)).wait(ctx);
      expect((await t.results())[0]).toContain("Final answer: inside sub");
      expect((await t.results())[0]).not.toContain("Let me search note.txt first.");
      expect(t.sent[0]).toContain('"name":"subagent"');
      expect(t.sent[1]).toContain("Inspect note.txt.");
      expect(t.sent[1]).not.toContain('"name":"subagent"');
      expect(t.sent[1]).not.toContain("delegate");
      expect(t.sent[2]).toContain("inside sub");
      await t.store.close(ctx);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
