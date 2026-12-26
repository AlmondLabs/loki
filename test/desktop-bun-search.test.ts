import { posix, win32 } from "node:path";
import { describe, expect, test } from "bun:test";
import type { PageOs } from "../desktop/env.ts";
import { binDirs, BUN_MIN, cliBinDirs, compareVersions, findBun, parseVersion, type BunHost } from "../desktop/bun-search.ts";

function fakeHost(os: PageOs, opts: { home?: string; path?: string; env?: Record<string, string>; files?: Record<string, string> } = {}) {
  const p = os === "windows" ? win32 : posix;
  const home = opts.home ?? (os === "windows" ? "C:\\Users\\someone" : os === "macos" ? "/Users/someone" : "/home/someone");
  const files = new Map<string, string>(Object.entries(opts.files ?? {}));
  const host: BunHost = {
    os,
    home,
    root: os === "windows" ? "" : "/",
    path: opts.path,
    env: opts.env ?? {},
    version: (bin) => Promise.resolve(parseVersion(files.get(bin) ?? "")),
    isFile: (file) => files.has(file),
    list: (dir) => {
      const prefix = dir.endsWith(p.sep) ? dir : dir + p.sep;
      return [...new Set([...files.keys()].filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length).split(p.sep)[0] ?? ""))];
    },
  };
  const bun = (dir: string, version: string, bunx = true) => {
    files.set(p.join(dir, os === "windows" ? "bun.exe" : "bun"), version);
    if (bunx) files.set(p.join(dir, os === "windows" ? "bunx.exe" : "bunx"), "");
  };
  return { host, home, p, bun };
}

describe("versions", () => {
  test("parse and compare against the floor", () => {
    expect(parseVersion("1.5.0\n")).toEqual([1, 5, 0]);
    expect(parseVersion("v1.5.2 (some tool)")).toEqual([1, 5, 2]);
    expect(parseVersion("nope")).toBeNull();
    expect(compareVersions([1, 5, 0], BUN_MIN)).toBe(0);
    expect(compareVersions([1, 4, 5], BUN_MIN)).toBeLessThan(0);
    expect(compareVersions([1, 5, 2], BUN_MIN)).toBeGreaterThan(0);
  });
});

describe("where loki looks for Bun", () => {
  test("the Mac looks in PATH, ~/.bun/bin, Homebrew, and Node/CLI tool directories without duplicates", () => {
    const { host, home, p } = fakeHost("macos", { path: "/x/bin:/opt/homebrew/bin" });
    const fnm = (dir: string) => p.join(dir, "aliases", "default", "bin");
    expect(binDirs(host)).toEqual([
      "/x/bin",
      "/opt/homebrew/bin",
      p.join(home, ".bun/bin"),
      "/usr/local/bin",
      p.join(home, ".volta/bin"),
      p.join(home, ".npm-global/bin"),
      p.join(home, ".local/bin"),
      fnm(p.join(home, "Library", "Application Support", "fnm")),
      fnm(p.join(home, ".local", "share", "fnm")),
      fnm(p.join(home, ".fnm")),
    ]);
  });

  test("a Mac with only ~/.bun/bin/bun, opened from Finder with a short PATH, finds it", async () => {
    const { host, home, p, bun } = fakeHost("macos", { path: "/usr/bin:/bin" });
    bun(p.join(home, ".bun/bin"), "1.5.0");
    expect(await findBun(host)).toMatchObject({ found: true, dir: p.join(home, ".bun/bin"), version: [1, 5, 0] });
  });

  test("Windows splits PATH on semicolons, then looks in ~/.bun/bin, scoop, and Node/CLI folders", () => {
    const home = "C:\\Users\\someone";
    const { host } = fakeHost("windows", {
      home,
      path: "C:\\Tools;D:\\bin;",
      env: {
        APPDATA: `${home}\\AppData\\Roaming`,
        LOCALAPPDATA: `${home}\\AppData\\Local`,
        ProgramFiles: "C:\\Program Files",
        NVM_SYMLINK: "C:\\nvm4w\\nodejs",
      },
    });
    const dirs = binDirs(host);
    expect(dirs.slice(0, 5)).toEqual(["C:\\Tools", "D:\\bin", `${home}\\.bun\\bin`, `${home}\\scoop\\shims`, `${home}\\scoop\\apps\\bun\\current`]);
    expect(dirs).toContain(`${home}\\AppData\\Roaming\\npm`);
    expect(dirs).toContain("C:\\Program Files\\nodejs");
    expect(dirs).toContain(`${home}\\AppData\\Local\\Volta\\bin`);
    expect(dirs).toContain("C:\\nvm4w\\nodejs");
    expect(dirs.some((d) => d.includes("homebrew"))).toBe(false);
  });

  test("a Windows Bun is bun.exe; a bare `bun` file is not one", async () => {
    const bunDir = "C:\\Users\\someone\\.bun\\bin";
    const { host, bun } = fakeHost("windows", { path: "", files: { [`${bunDir}\\bun`]: "1.5.0" } });
    expect(await findBun(host)).toEqual({ found: false, old: null });
    bun(bunDir, "1.5.0");
    expect(await findBun(host)).toMatchObject({ found: true, dir: bunDir });
  });

  test("Linux looks in ~/.bun/bin and /usr/bin, and ignores anything under ~/.loki/runtime", async () => {
    const { host, home, p, bun } = fakeHost("linux", { path: "/home/someone/.loki/runtime/bun" });
    bun(p.join(home, ".loki/runtime/bun"), "1.9.0");
    expect(await findBun(host)).toEqual({ found: false, old: null });
    bun(p.join(home, ".bun/bin"), "1.5.0");
    expect(await findBun(host)).toMatchObject({ found: true, dir: p.join(home, ".bun/bin") });
  });

  test("cliBinDirs adds ~/.opencode/bin and filters to existing directories when isDir is given", () => {
    const mac = fakeHost("macos", { path: "/usr/bin:/opt/homebrew/bin" });
    const macDirs = cliBinDirs({
      ...mac.host,
      isDir: (d) => ["/opt/homebrew/bin", mac.p.join(mac.home, ".opencode/bin"), mac.p.join(mac.home, ".bun/bin")].includes(d),
    });
    expect(macDirs).toEqual(["/opt/homebrew/bin", mac.p.join(mac.home, ".bun/bin"), mac.p.join(mac.home, ".opencode/bin")]);
  });
});

describe("which Bun wins", () => {
  test("the newest at or above the floor wins, preferring one with bunx beside it", async () => {
    const { host, home, p, bun } = fakeHost("macos", { path: "" });
    bun("/opt/homebrew/bin", "1.6.0", false);
    bun(p.join(home, ".bun/bin"), "1.5.1", true);
    expect(await findBun(host)).toMatchObject({ found: true, dir: p.join(home, ".bun/bin"), version: [1, 5, 1] });
  });

  test("a Bun without bunx still works when no candidate has both", async () => {
    const { host, p, bun } = fakeHost("macos", { path: "" });
    bun(p.join("/opt/homebrew/bin"), "1.5.0", false);
    expect(await findBun(host)).toMatchObject({ found: true, dir: "/opt/homebrew/bin", version: [1, 5, 0] });
  });

  test("a Bun older than 1.5 is missing, and the newest of the old ones is named", async () => {
    const { host, home, p, bun } = fakeHost("linux", { path: "" });
    bun(p.join(home, ".bun/bin"), "1.2.20");
    bun("/usr/bin", "1.4.5");
    expect(await findBun(host)).toEqual({ found: false, old: { version: [1, 4, 5], at: "/usr/bin/bun" } });
  });

  test("LOKI_BUN_BIN wins when it is new enough, and is passed over when it is not", async () => {
    const mine = "/home/someone/mine/bun";
    const make = (version: string) => {
      const f = fakeHost("linux", { path: "", env: { LOKI_BUN_BIN: mine }, files: { [mine]: version } });
      f.bun("/usr/bin", "1.5.0");
      return f.host;
    };
    expect(await findBun(make("1.5.2"))).toMatchObject({ found: true, bun: mine });
    expect(await findBun(make("1.4.5"))).toMatchObject({ found: true, dir: "/usr/bin" });
  });
});
