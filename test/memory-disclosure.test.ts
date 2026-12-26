import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CORE_BUDGET, CORE_RULE, SHARED_BUDGET, coreSize, memorySection, overBudget } from "../daemon/memory.ts";
import { DOCTOR_INSTRUCTIONS, doctorPrompt } from "../daemon/doctor.ts";
import { reflectionJob } from "../daemon/reflection.ts";
import { briefDescription } from "../mod/skills.ts";
import { must } from "./fixtures/must.ts";

function withMemory(files: Record<string, string>, body: (root: string) => void | Promise<void>) {
  return async () => {
    const root = mkdtempSync(join(tmpdir(), "loki-disclosure-"));
    try {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(root, path, ".."), { recursive: true });
        writeFileSync(join(root, path), text);
      }
      await body(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
}

describe("memory beyond the core is listed by when to read it (plan 034)", () => {
  test(
    "a note is listed with its description, else its first heading, else its path; skills are left out",
    withMemory(
      {
        "system/persona.md": "I am careful.\n",
        "gotchas/commands.md": "---\ndescription: commands on this Mac — python3, not python\n---\nUse python3.\n",
        "projects/garden.md": "# The garden project\n\nRoses.\n",
        "reference/plain.md": "just text",
        "reference/long.md": `---\ndescription: ${"w ".repeat(400)}\n---\nlong\n`,
        "skills/pruning/SKILL.md": "---\nname: pruning\ndescription: how to prune\n---\nCut.\n",
      },
      (root) => {
        const text = must(memorySection(root), "the memory section");
        expect(text).toContain("- gotchas/commands.md — commands on this Mac — python3, not python");
        expect(text).toContain("- projects/garden.md — The garden project");
        expect(text).toMatch(/^- reference\/plain\.md$/m);
        expect(text).not.toContain("Use python3.");
        expect(text).not.toContain("skills/pruning");
        expect(text).toMatch(/^- reference\/long\.md — w(?: w)*…$/m);
      },
    ),
  );

  test(
    "the core is measured by its files, biggest first",
    withMemory({ "system/a.md": "x".repeat(300), "system/b.md": "x".repeat(900), "notes/c.md": "x".repeat(5000) }, (root) => {
      expect(coreSize(root)).toEqual({
        bytes: 1200,
        files: [
          { path: "system/b.md", bytes: 900 },
          { path: "system/a.md", bytes: 300 },
        ],
      });
      expect(coreSize(join(root, "nope"))).toBeUndefined();
    }),
  );

  test(
    "binary files are omitted from the listing, and shared notes are included ahead of core files",
    withMemory({ "system/persona.md": "I am careful.\n", "profile.png": "\u0000PNG" }, (root) => {
      const shared = mkdtempSync(join(tmpdir(), "loki-shared-"));
      try {
        writeFileSync(join(shared, "preferences.md"), "Use numbered lists.\n");
        const text = must(memorySection(root, "tools", shared), "the memory section");
        expect(text).toContain('<file path="shared/preferences.md">\nUse numbered lists.\n</file>');
        expect(text.indexOf("shared/preferences.md")).toBeLessThan(text.indexOf("system/persona.md"));
        expect(text).not.toContain("profile.png");
      } finally {
        rmSync(shared, { recursive: true, force: true });
      }
    }),
  );
});

describe("reflection keeps the core within its budget", () => {
  const input = (memoryRoot: string) => ({ agentId: "agent-local-a", agentName: "Ada", memoryRoot, parts: [], material: "you: hi", now: new Date(0) });

  test(
    "within the budget, reflection is not asked to move anything",
    withMemory({ "system/persona.md": "x".repeat(CORE_BUDGET) }, async (root) => {
      expect(overBudget(root)).toBeNull();
      expect(await reflectionJob.prompt(input(root))).not.toContain("over their budget");
    }),
  );

  test(
    "over it, the prompt names the size and the biggest notes",
    withMemory({ "system/persona.md": "x".repeat(2048), "system/gotchas.md": "x".repeat(CORE_BUDGET) }, async (root) => {
      const prompt = must(await reflectionJob.prompt(input(root)), "the prompt");
      expect(prompt).toContain("come to 14 KB, over their budget of 12 KB");
      expect(prompt.indexOf("- system/gotchas.md (12 KB)")).toBeLessThan(prompt.indexOf("- system/persona.md (2 KB)"));
    }),
  );

  test(
    "shared notes over their budget are reported alongside core",
    withMemory({ "system/persona.md": "x".repeat(100) }, (root) => {
      const shared = mkdtempSync(join(tmpdir(), "loki-shared-budget-"));
      try {
        writeFileSync(join(shared, "preferences.md"), "x".repeat(SHARED_BUDGET + 1024));
        const note = must(overBudget(root, shared), "overBudget");
        expect(note).toContain("shared notes (shared/) come to 7 KB, over their budget of 6 KB");
        expect(note).toContain("- shared/preferences.md (7 KB)");
      } finally {
        rmSync(shared, { recursive: true, force: true });
      }
    }),
  );
});

describe("the memory review (/doctor) keeps the core within its budget too", () => {
  const dump = { text: '<file path="system/persona.md">x</file>', files: 1, chars: 40 };

  test("it is told what belongs in the core, as reflection is", () => {
    expect(DOCTOR_INSTRUCTIONS).toContain(CORE_RULE);
  });

  test(
    "over the budget its prompt names the size and the biggest notes; within it, nothing is added",
    withMemory({ "system/gotchas.md": "x".repeat(CORE_BUDGET + 1024) }, (root) => {
      const now = new Date("2026-10-26T00:00:00Z");
      expect(doctorPrompt(dump, now, overBudget(root))).toContain("come to 13 KB, over their budget of 12 KB");
      expect(doctorPrompt(dump, now, overBudget(root))).toContain("- system/gotchas.md (13 KB)");
      expect(doctorPrompt(dump, now, null)).not.toContain("budget");
    }),
  );
});

describe("skills are listed with a short description", () => {
  test("a short description is left whole", () => {
    expect(briefDescription("How to prune roses.")).toBe("How to prune roses.");
  });

  test("a long one is cut at a word to 200 characters, keeping what comes after its first sentence", () => {
    const long = `Prune roses. Use when the person asks about the garden, ${"and more words ".repeat(20)}`;
    const brief = briefDescription(long);
    expect(brief.length).toBeLessThanOrEqual(200);
    expect(brief).toMatch(/^Prune roses\. Use when the person asks about the garden, and more/);
    expect(brief.endsWith("words…") || brief.endsWith("more…") || brief.endsWith("and…")).toBe(true);
  });
});
