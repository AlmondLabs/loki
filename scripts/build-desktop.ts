import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

export const DESKTOP_OUT = "desktop/dist";

export async function buildDesktop(outdir = join(root, DESKTOP_OUT)): Promise<void> {
  const result = await Bun.build({
    entrypoints: [join(root, "desktop", "main.ts"), join(root, "desktop", "preload.ts")],
    outdir,
    naming: "[name].cjs",
    target: "node",
    format: "cjs",
    external: ["electron"],
    minify: true,
    sourcemap: "linked",
  });
  if (!result.success) {
    throw new Error(`build:desktop failed:\n${result.logs.map((l) => `${l.level}: ${l.message}`).join("\n")}`);
  }
}

export function stageApp(): void {
  const out = join(root, DESKTOP_OUT);
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string; description: string; license: string };
  writeFileSync(
    join(out, "package.json"),
    `${JSON.stringify({ name: "loki", productName: "loki", version: pkg.version, description: pkg.description, license: pkg.license, main: "main.cjs" }, null, 2)}\n`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildDesktop();
  if (process.argv.includes("--stage")) stageApp();
}
