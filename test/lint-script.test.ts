import { describe, expect, test } from "bun:test";
import { lintAll, linters, type Linter } from "../scripts/lint.ts";

describe("bun run lint", () => {
  test("runs bun lint on .oxlintrc.json and eslint.config.mjs plus the workflow comment check, passing extra args to the ESLint config run", () => {
    const list = linters(["--quiet"]);
    expect(list.map((l) => l.name)).toEqual(["lint", "eslint", "workflows"]);
    expect(list[0]?.args).toEqual(["lint", "--no-script", "--config", ".oxlintrc.json"]);
    expect(list[1]?.args).toEqual(["lint", "--no-script", "--config", "eslint.config.mjs", "--quiet"]);
  });

  test("given files, sends code to both bun lint configs and workflows to the workflow check, and skips a linter with nothing to check", () => {
    const both = linters([], ["core/a.ts", ".github/workflows/ci.yml"]);
    expect(both.map((l) => [l.name, l.args.at(-1)])).toEqual([
      ["lint", "core/a.ts"],
      ["eslint", "core/a.ts"],
      ["workflows", ".github/workflows/ci.yml"],
    ]);
    expect(linters([], [".github/workflows/ci.yml"]).map((l) => l.name)).toEqual(["workflows"]);
    expect(linters([], ["core/a.ts"]).map((l) => l.name)).toEqual(["lint", "eslint"]);
  });

  test("starts every linter before any ends, and fails when one fails", async () => {
    const started: string[] = [];
    const finish = new Map<string, (code: number) => void>();
    const run = (l: Linter) => new Promise<number>((resolve) => (finish.set(l.name, resolve), started.push(l.name)));
    const list = linters([]);
    const done = lintAll(list, run);
    expect(started).toEqual(["lint", "eslint", "workflows"]);
    finish.get("lint")?.(0);
    finish.get("eslint")?.(1);
    finish.get("workflows")?.(0);
    expect(await done).toBe(1);
    expect(await lintAll(list, () => Promise.resolve(0))).toBe(0);
  });
});
