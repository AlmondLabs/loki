import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { changedFiles, checksFor } from "../scripts/pre-push.ts";

const names = (files: string[]) => checksFor(files).map((c) => c.name);

describe("the pre-push hook", () => {
  test("formats, lints and typechecks a push that changes code, linting only the changed files and typechecking the whole project", () => {
    const checks = checksFor(["core/x.ts", "app/src/y.tsx", "docs/z.md"]);
    expect(checks.map((c) => c.name)).toEqual(["format", "lint", "eslint", "types"]);
    expect(checks.find((c) => c.name === "format")).toEqual({
      name: "format",
      bin: "bun",
      args: ["fmt", "--no-script", "--check", "--no-error-on-unmatched-pattern", "core/x.ts", "app/src/y.tsx"],
    });
    expect(checks.find((c) => c.name === "lint")).toEqual({
      name: "lint",
      bin: "bun",
      args: ["lint", "--no-script", "--config", ".oxlintrc.json", "--no-error-on-unmatched-pattern", "core/x.ts", "app/src/y.tsx"],
    });
    expect(checks.find((c) => c.name === "eslint")).toEqual({
      name: "eslint",
      bin: "bun",
      args: ["lint", "--no-script", "--config", "eslint.config.mjs", "--no-warn-ignored", "--no-error-on-unmatched-pattern", "core/x.ts", "app/src/y.tsx"],
    });
    expect(checks.find((c) => c.name === "types")).toEqual({
      name: "types",
      bin: "bun",
      args: ["check", "--no-script", "-p", "tsconfig.json"],
    });
  });

  test("a push of a stylesheet is only formatted, a workflow is formatted and its comments checked, and a push of docs alone checks nothing", () => {
    expect(names(["app/src/kit/tokens.css"])).toEqual(["format"]);
    expect(names([".github/workflows/ci.yml"])).toEqual(["format", "workflows"]);
    expect(names(["docs/manual.md", "app/public/icon.png"])).toEqual([]);
  });

  test("checks what differs from where the branch left main, or every file in a clone without origin/main", () => {
    const git = (args: string[]) => (args[0] === "merge-base" ? "abc\n" : args[0] === "diff" ? `a.ts\nb.ts\n` : "");
    expect(changedFiles(git)).toEqual(["a.ts", "b.ts"]);
    const noMain = (args: string[]) => {
      if (args[0] === "merge-base") throw new Error("no origin/main");
      return "x.ts\ny.css\n";
    };
    expect(changedFiles(noMain)).toEqual(["x.ts", "y.css"]);
  });

  test("bun install points git at the hook, which runs the script", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts.prepare).toBe("git config core.hooksPath .githooks || exit 0");
    expect(readFileSync(join(import.meta.dirname, "..", ".githooks", "pre-push"), "utf8")).toContain("scripts/pre-push.ts");
  });
});
