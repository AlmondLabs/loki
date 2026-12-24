import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

export interface Change {
  status: string;
  path: string;
}

export type Selection = { all: true; why: string } | { all: false; files: string[] };

const CODE = /^(app\/src|mod|core|daemon|desktop|site\/src|scripts|test|test-node)\/.+\.(ts|tsx|mts|mjs)$/;
const DOCS = /^(docs\/|LICENSE$|\.github\/ISSUE_TEMPLATE\/|[^/]+\.md$)/;
const TRACKED_CODE = /\.(c|m)?[jt]sx?$/;
const TEST_FILE = /^test\/[^/]+\.test\.ts$/;
const IMPORT = /(?:from|import)\s*\(?\s*["']([^"']+)["']/g;
// Outside (bun test): import-graph selection cannot see a test that reads the tree from disk, so such a test runs on every PR.
const READS_TREE = /import\.meta\.dirname|new URL\(\s*["'`]\.\.\/|process\.cwd\(\)/;

const stem = (path: string) => path.replace(/\.(c|m)?[jt]sx?$/, "").replace(/\/index$/, "");

export function treeReaders(tests: ReadonlyMap<string, string>): string[] {
  return [...tests].filter(([, source]) => READS_TREE.test(source)).map(([path]) => path);
}

export function affectedTests(changed: readonly string[], sources: ReadonlyMap<string, string>): string[] {
  const reverse = new Map<string, string[]>();
  for (const [file, text] of sources) {
    for (const m of text.matchAll(IMPORT)) {
      const spec = m[1];
      const target = spec.startsWith("@/") ? `app/src/${spec.slice(2)}` : spec.startsWith(".") ? posix.join(posix.dirname(file), spec) : null;
      if (target === null) continue;
      const key = stem(target);
      const list = reverse.get(key);
      if (list) list.push(file);
      else reverse.set(key, [file]);
    }
  }
  const seen = new Set<string>(changed);
  const queue = [...changed];
  const reached = new Set<string>();
  for (const file of queue) {
    if (TEST_FILE.test(file) && sources.has(file)) reached.add(file);
    for (const importer of reverse.get(stem(file)) ?? []) {
      if (seen.has(importer)) continue;
      seen.add(importer);
      queue.push(importer);
    }
  }
  return [...reached].sort();
}

export function selectTests(changes: readonly Change[], tests: ReadonlyMap<string, string>, sources?: ReadonlyMap<string, string>): Selection {
  const codeChanges: Change[] = [];
  for (const c of changes) {
    if (DOCS.test(c.path)) continue;
    if (c.status !== "M" && c.status !== "A") return { all: true, why: `${c.path} was ${c.status === "D" ? "deleted" : "renamed or copied"}` };
    if (!CODE.test(c.path)) return { all: true, why: `${c.path} is not TypeScript or a test fixture module` };
    codeChanges.push(c);
  }
  const changedPaths = codeChanges.map((c) => c.path);
  const picked = sources ? affectedTests(changedPaths, sources) : changedPaths;
  return { all: false, files: [...new Set([...picked, ...treeReaders(tests)])].sort() };
}

export function bunTestArgs(selection: Selection, flags: readonly string[]): string[] {
  // Outside (bun test): --parallel workers ignore bunfig.toml's timeout and default to 5000ms.
  return selection.all
    ? ["test", "--parallel", "--timeout=20000", ...flags, "test/"]
    : ["test", "--parallel", "--timeout=20000", "--pass-with-no-tests", ...flags, ...selection.files];
}

function changesSince(base: string): Change[] {
  const out = execFileSync("git", ["diff", "--name-status", "--no-renames", base, "HEAD"], { encoding: "utf8" });
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status = "", path = ""] = line.split("\t");
      return { status: status.slice(0, 1), path };
    });
}

function testSources(root: string): Map<string, string> {
  const dir = join(root, "test");
  return new Map(
    readdirSync(dir)
      .filter((n) => n.endsWith(".test.ts"))
      .map((n) => [`test/${n}`, readFileSync(join(dir, n), "utf8")]),
  );
}

function trackedSources(root: string): Map<string, string> {
  const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((f) => TRACKED_CODE.test(f) && existsSync(join(root, f)));
  return new Map(files.map((f) => [f, readFileSync(join(root, f), "utf8")]));
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const given = process.argv.slice(2);
  const base = given.find((a) => !a.startsWith("--")) ?? "HEAD^1";
  const flags = given.filter((a) => a.startsWith("--"));
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const selection = selectTests(changesSince(base), testSources(root), trackedSources(root));
  const args = bunTestArgs(selection, flags);
  console.log(selection.all ? `All tests: ${selection.why}.` : `Tests the diff reaches (${selection.files.length} test files, including tree readers).`);
  process.exitCode = spawnSync("bun", args, { stdio: "inherit", cwd: root }).status ?? 1;
}
