import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentPrompt } from "../daemon/acp/prompt.ts";
import { memoryRoot, memorySection } from "../daemon/memory.ts";
import { PoliciesStore } from "../daemon/policies-store.ts";
import { createAgent } from "../daemon/store/agents.ts";
import { must } from "./fixtures/must.ts";

describe("an agent's prompt for an ACP agent (plan 020, KD5)", () => {
  test("who it is, its memory with the rest by full path and not to edit, and its skills by path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-acp-prompt-"));
    const globalSkills = join(dir, "global-skills");
    try {
      const id = await createAgent(dir, { name: "Ada", persona: "I keep the garden notes." });
      const root = memoryRoot(dir, id);
      mkdirSync(join(root, "notes"), { recursive: true });
      writeFileSync(join(root, "notes", "roses.md"), "prune in March\n");
      mkdirSync(join(root, "skills", "pruning"), { recursive: true });
      writeFileSync(join(root, "skills", "pruning", "SKILL.md"), "---\nname: pruning\ndescription: how to prune roses\n---\nCut above a bud.\n");
      const policies = new PoliciesStore(dir);
      await policies.upsert({
        agentId: id,
        layer: "shared",
        id: "concise-replies",
        directive: "Keep replies short and direct.",
        scope: "always",
        author: { name: "Ada", email: "ada@loki.local" },
      });
      const prompt = must(agentPrompt(dir, id, "Ada", false, globalSkills, undefined, policies));
      expect(prompt).toMatch(/^You are Ada, an agent of theirs in loki/);
      expect(prompt).toContain("<policies>");
      expect(prompt).toContain("[concise-replies] Keep replies short and direct.");
      expect(prompt).toContain("I keep the garden notes.");
      expect(prompt).toContain(`- ${join(root, "notes", "roses.md")}`);
      expect(prompt).toContain("do not edit them");
      expect(prompt).not.toContain("memory_read");
      expect(prompt).toContain(`- pruning: how to prune roses (${join(root, "skills", "pruning", "SKILL.md")})`);
      expect(memorySection(root)).toContain("read one with memory_read");
      expect(prompt).toContain("<loki-replies>");
      expect(agentPrompt(dir, "agent-nobody", null, false, globalSkills)).toContain("<loki-replies>");
      const withTools = must(agentPrompt(dir, id, "Ada", true, globalSkills, undefined, policies));
      expect(withTools).toContain("mcp__loki__script");
      expect(withTools).toContain("searchTools and describeTool");
      expect(withTools).toContain("never edit memory files directly");
      expect(withTools).toContain("read one with memory_read in a script");
      expect(withTools).not.toContain("do not edit them");
      expect(withTools).toContain("suggest work for another chat");
      expect(prompt).not.toContain("suggest work for another chat");
      expect(withTools).toContain("history_search, history_read");
      expect(prompt).not.toContain("history_search");
      expect(agentPrompt(dir, "agent-nobody", null, true, globalSkills)).toContain("mcp__loki__script");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
