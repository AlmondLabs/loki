import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface Linter {
  name: string;
  bin: string;
  args: string[];
}

export const WORKFLOW_FILE = /^\.github\/.*\.yml$/;

export function linters(extraArgs: readonly string[], files?: readonly string[]): Linter[] {
  const bun = "bun";
  const workflows = (args: string[]): Linter => ({
    name: "workflows",
    bin: bun,
    args: [join(dirname(fileURLToPath(import.meta.url)), "workflow-comments.ts"), ...args],
  });
  if (files) {
    const code = files.filter((f) => !WORKFLOW_FILE.test(f));
    const yaml = files.filter((f) => WORKFLOW_FILE.test(f));
    return [
      ...(code.length > 0
        ? [
            { name: "lint", bin: bun, args: ["lint", "--no-script", "--config", ".oxlintrc.json", "--no-error-on-unmatched-pattern", ...code] },
            {
              name: "eslint",
              bin: bun,
              args: ["lint", "--no-script", "--config", "eslint.config.mjs", "--no-warn-ignored", "--no-error-on-unmatched-pattern", ...extraArgs, ...code],
            },
          ]
        : []),
      ...(yaml.length > 0 ? [workflows(yaml)] : []),
    ];
  }
  return [
    { name: "lint", bin: bun, args: ["lint", "--no-script", "--config", ".oxlintrc.json"] },
    { name: "eslint", bin: bun, args: ["lint", "--no-script", "--config", "eslint.config.mjs", ...extraArgs] },
    workflows([]),
  ];
}

export async function lintAll(list: readonly Linter[], run: (l: Linter) => Promise<number>): Promise<number> {
  const codes = await Promise.all(list.map(run));
  return codes.find((c) => c !== 0) ?? 0;
}

function runLinter(l: Linter): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(l.bin, l.args, { stdio: "inherit" });
    child.on("error", () => resolve(1));
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await lintAll(linters(process.argv.slice(2)), runLinter);
}
