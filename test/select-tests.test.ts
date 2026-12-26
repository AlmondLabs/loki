import { describe, expect, test } from "bun:test";
import { affectedTests, bunTestArgs, selectTests, treeReaders } from "../scripts/select-tests.ts";

const tests = new Map([
  ["test/pure.test.ts", 'import { x } from "../core/x.ts";'],
  ["test/tokens.test.ts", 'const css = readFileSync(join(import.meta.dirname, "..", "app"), "utf8");'],
  ["test/build.test.ts", 'readFileSync(new URL("../scripts/build-mod.ts", import.meta.url));'],
]);

describe("which tests a PR runs", () => {
  test("TypeScript edits and additions under the code folders: those files and every test that reads the tree", () => {
    const s = selectTests(
      [
        { status: "M", path: "core/x.ts" },
        { status: "A", path: "app/src/y.tsx" },
      ],
      tests,
    );
    expect(s).toEqual({ all: false, files: ["app/src/y.tsx", "core/x.ts", "test/build.test.ts", "test/tokens.test.ts"] });
  });

  test("resolves transitive reverse imports and @/ aliases when sources are provided", () => {
    const sources = new Map([
      ["core/a.ts", "export const a = 1;"],
      ["core/b.ts", 'import { a } from "./a.ts";\nexport const b = a;'],
      ["app/src/ui/card.tsx", 'import { b } from "../../../core/b";\nexport const Card = () => b;'],
      ["app/src/screen.tsx", 'import { Card } from "@/ui/card";\nexport const Screen = Card;'],
      ["test/card.test.ts", 'import { Screen } from "../app/src/screen.tsx";'],
      ["test/unrelated.test.ts", 'import { z } from "../core/z.ts";'],
      ["test/tokens.test.ts", 'const css = readFileSync(join(import.meta.dirname, "..", "app"), "utf8");'],
    ]);
    expect(affectedTests(["core/a.ts"], sources)).toEqual(["test/card.test.ts"]);
    expect(selectTests([{ status: "M", path: "core/a.ts" }], tests, sources)).toEqual({
      all: false,
      files: ["test/build.test.ts", "test/card.test.ts", "test/tokens.test.ts"],
    });
  });

  test("docs and test fixture modules keep selection incremental", () => {
    const s = selectTests(
      [
        { status: "A", path: "docs/plans/2026-11-28-plan.md" },
        { status: "M", path: "docs/manual.md" },
        { status: "D", path: "docs/old.md" },
        { status: "M", path: "README.md" },
        { status: "M", path: "core/x.ts" },
        { status: "M", path: "test/fixtures/fake-mcp.mjs" },
      ],
      tests,
    );
    expect(s).toEqual({ all: false, files: ["core/x.ts", "test/build.test.ts", "test/fixtures/fake-mcp.mjs", "test/tokens.test.ts"] });
  });

  test("anything else runs the whole suite: a stylesheet, a config, the lockfile, a workflow, a deletion, a rename", () => {
    for (const change of [
      { status: "M", path: "app/src/kit/tokens.css" },
      { status: "M", path: "bunfig.toml" },
      { status: "M", path: "bun.lock" },
      { status: "M", path: ".github/workflows/ci.yml" },
      { status: "D", path: "core/x.ts" },
      { status: "R", path: "core/y.ts" },
    ])
      expect(selectTests([{ status: "M", path: "core/x.ts" }, change], tests).all, change.path).toBe(true);
  });

  test("a test reads the tree when it names a path from its own folder or the working folder", () => {
    expect(treeReaders(tests)).toEqual(["test/tokens.test.ts", "test/build.test.ts"]);
    expect(treeReaders(new Map([["test/c.test.ts", "process.cwd()"]]))).toEqual(["test/c.test.ts"]);
  });
});

test("a shard flag reaches bun test whether the selection is everything or the files the diff reaches", () => {
  expect(bunTestArgs({ all: true, why: "" }, ["--shard=1/2"])).toEqual(["test", "--parallel", "--timeout=20000", "--shard=1/2", "test/"]);
  expect(bunTestArgs({ all: false, files: ["test/a.test.ts"] }, ["--shard=2/2"])).toEqual([
    "test",
    "--parallel",
    "--timeout=20000",
    "--pass-with-no-tests",
    "--shard=2/2",
    "test/a.test.ts",
  ]);
});
