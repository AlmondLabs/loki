import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { buildDesktop } from "../scripts/build-desktop.ts";

describe("the release bundle's build", () => {
  const src = readFileSync(new URL("../scripts/build-mod.ts", import.meta.url), "utf8");

  test("bundles the daemon and worker for Bun with Bun.build", () => {
    expect(src).toContain("Bun.build(");
    expect(src).toContain('target: "bun"');
    expect(src).toContain('format: "esm"');
    expect(src).toContain('entrypoints: [here("../daemon/main.ts")]');
    expect(src).toContain('naming: "daemon.mjs"');
  });

  test("the script sandbox's worker and QuickJS wasm ship beside the daemon, where daemon/scripts.ts and the package look", () => {
    expect(src).toContain('naming: "codemode-worker.mjs"');
    expect(src).toContain('packageDir("@earendil-works/pi-codemode", root)');
    expect(src).toContain('join(codemode, "dist/runtime/worker.js")');
    expect(src).toMatch(/\["package\.json", "quickjs\.wasm"\]/);
    expect(src).toContain("`${out}/daemon/node_modules/quickjs-wasi/${file}`");
    expect(readFileSync(new URL("../daemon/scripts.ts", import.meta.url), "utf8")).toContain('new URL("./codemode-worker.mjs", import.meta.url)');
  });

  test("finds a dependency's own dependencies from that dependency, so a pnpm install builds too", () => {
    expect(src).toContain('packageDir("quickjs-wasi", codemode)');
    expect(src).toContain("findPackageDir(name, keyring)");
    expect(src).not.toMatch(/here\(`?["']?\.\.\/node_modules\//);
  });

  test("the mod takes ws from one module, the package Bun.build inlines", () => {
    const ws = readFileSync(new URL("../mod/ws.ts", import.meta.url), "utf8");
    expect(ws).toContain('export { WebSocket, WebSocketServer } from "ws";');
    for (const f of readdirSync(new URL("../mod/", import.meta.url)).filter((n) => n.endsWith(".ts") && n !== "ws.ts")) {
      expect(readFileSync(new URL(`../mod/${f}`, import.meta.url), "utf8"), f).not.toMatch(/from "ws"/);
    }
    expect(readFileSync(new URL("../mod/server.ts", import.meta.url), "utf8")).toContain('from "./ws.ts"');
  });
});

describe("the desktop bundle", () => {
  test("main.cjs and preload.cjs do not inline __dirname or the build checkout path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-desktop-bundle-"));
    const root = join(import.meta.dirname, "..");
    const rootSlash = root.split("\\").join("/");
    try {
      await buildDesktop(dir);
      for (const file of ["main.cjs", "preload.cjs"]) {
        const text = readFileSync(join(dir, file), "utf8");
        expect(text.length, file).toBeGreaterThan(0);
        expect(text, `${file} var __dirname`).not.toContain("var __dirname");
        expect(text, `${file} root`).not.toContain(root);
        expect(text, `${file} rootSlash`).not.toContain(rootSlash);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("main.cjs resolves its checkout path from its runtime location when require.main is missing and app.getAppPath() is relative", async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "loki-desktop-runtime-")));
    const expectedCheckout = join(base, "checkout");
    const bundleDir = join(expectedCheckout, "desktop", "dist");
    const fakeHome = join(base, "home");
    const fakeAppData = join(base, "appdata");
    const stubDir = join(bundleDir, "node_modules", "electron");
    try {
      mkdirSync(stubDir, { recursive: true });
      mkdirSync(fakeHome, { recursive: true });
      mkdirSync(fakeAppData, { recursive: true });
      await buildDesktop(bundleDir);
      writeFileSync(join(stubDir, "package.json"), JSON.stringify({ name: "electron", main: "index.cjs" }));
      writeFileSync(
        join(stubDir, "index.cjs"),
        [
          `const fakeAppData = ${JSON.stringify(fakeAppData)};`,
          "module.exports = {",
          "  app: {",
          "    isPackaged: false,",
          '    getAppPath: () => ".",',
          "    getPath: () => fakeAppData,",
          "    setPath: (name, value) => {",
          '      if (name === "userData") console.log(JSON.stringify({ userData: value }));',
          "    },",
          "    commandLine: { appendSwitch: () => {} },",
          "    requestSingleInstanceLock: () => false,",
          "    quit: () => {},",
          "  },",
          "  protocol: { registerSchemesAsPrivileged: () => {} },",
          "};",
        ].join("\n"),
      );
      const run = spawnSync(process.execPath, ["-e", `await import(${JSON.stringify(pathToFileURL(join(bundleDir, "main.cjs")).href)})`], {
        cwd: tmpdir(),
        env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
        encoding: "utf8",
      });
      expect(run.status, run.stderr).toBe(0);
      const line = run.stdout
        .trim()
        .split("\n")
        .find((entry) => entry.startsWith("{"));
      expect(line, run.stdout + run.stderr).toBeTruthy();
      const parsed = JSON.parse(line ?? "{}") as { userData?: string };
      const expectedKey = createHash("sha256").update(expectedCheckout).digest("hex").slice(0, 12);
      expect(parsed.userData).toBe(join(fakeAppData, "loki-dev", expectedKey));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("preload.cjs only requires electron and runs inside a sandboxed preload", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-desktop-preload-"));
    try {
      await buildDesktop(dir);
      const text = readFileSync(join(dir, "preload.cjs"), "utf8");
      const requires = [...text.matchAll(/\brequire\((["'])([^"']+)\1\)/g)].map((m) => m[2]);
      expect(requires).toEqual(["electron"]);

      const exposed = new Map<string, unknown>();
      const fakeGlobals = { token: "t", modPort: 41414, desk: null, os: "macos" };
      const sandboxElectron = {
        contextBridge: {
          exposeInMainWorld: (key: string, value: unknown) => {
            exposed.set(key, value);
          },
        },
        ipcRenderer: {
          sendSync: (channel: string) => (channel === "loki:globals" ? fakeGlobals : null),
          invoke: () => Promise.resolve(null),
          on: () => {},
        },
      };
      const sandboxRequire = (id: string) => {
        if (id === "electron") return sandboxElectron;
        throw new Error(`module not found: ${id}`);
      };
      runInNewContext(text, { require: sandboxRequire, exports: {}, module: { exports: {} } });
      expect(exposed.get("__LOKI__")).toEqual(fakeGlobals);
      const desktop = exposed.get("lokiDesktop") as { invoke?: unknown; listen?: unknown } | undefined;
      expect(typeof desktop?.invoke).toBe("function");
      expect(typeof desktop?.listen).toBe("function");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the daemon bundle", () => {
  test("bundles daemon/main.ts with built-in mod code", async () => {
    const result = await Bun.build({
      entrypoints: [join(import.meta.dirname, "..", "daemon", "main.ts")],
      target: "bun",
      format: "esm",
      packages: "external",
      metafile: true,
    });
    expect(result.success).toBe(true);
    const inputs = Object.keys(result.metafile?.inputs ?? {}).map((f) => f.split("\\").join("/"));
    expect(inputs.some((f) => f.endsWith("mod/index.ts"))).toBe(true);
    expect(inputs.some((f) => f.endsWith("mod/peer-memory.ts"))).toBe(true);
  });
});

// Outside (pi-ai): pi-ai loads each sign-in flow through a variable path a bundler cannot follow, so a bundled daemon
// looks beside the bundle for files that are not there unless the flows are registered first.
describe("sign-in flows in a bundle", () => {
  test("load from a bundle once registered, as daemon/main.ts does before anything asks", async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { pathToFileURL } = await import("node:url");
    expect(readFileSync(new URL("../daemon/main.ts", import.meta.url), "utf8")).toMatch(/registerBunOAuthFlows\(\);\s*const models = builtinModels/);
    const dir = mkdtempSync(join(tmpdir(), "loki-oauth-bundle-"));
    try {
      const entry = join(dir, "entry.ts");
      // Outside (pi-ai): the loader the providers call is internal to pi-ai, so it is imported by its file, the one the
      // helper registers into.
      const bunOauth = join(import.meta.dirname, "..", "node_modules", "@earendil-works", "pi-ai", "dist", "bun-oauth.js");
      const loader = join(import.meta.dirname, "..", "node_modules", "@earendil-works", "pi-ai", "dist", "auth", "oauth", "load.js");
      writeFileSync(
        entry,
        `import { registerBunOAuthFlows } from ${JSON.stringify(bunOauth)};\nimport { loadOpenAIChatGPTOAuth } from ${JSON.stringify(loader)};\nregisterBunOAuthFlows();\nexport const flow = await loadOpenAIChatGPTOAuth();\n`,
      );
      const outdir = join(dir, "out");
      const result = await Bun.build({
        entrypoints: [entry],
        outdir,
        naming: "bundle.mjs",
        target: "bun",
        format: "esm",
      });
      expect(result.success).toBe(true);
      const mod = (await import(pathToFileURL(join(outdir, "bundle.mjs")).href)) as { flow: unknown };
      expect(mod.flow).toBeTruthy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
