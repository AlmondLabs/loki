import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquire, clearStale, daemonLockHolder, isLockCommand, parsePsProc, parseWindowsProc, START_SKEW_MS, type InspectResult } from "../daemon/lock.ts";

function dir() {
  return mkdtempSync(join(tmpdir(), "loki-lock-"));
}

describe("daemon lock", () => {
  test("the first taker holds it, a second is told who holds it, and release frees it", () => {
    const d = dir();
    try {
      const file = join(d, "daemon.lock");
      const first = acquire(file);
      expect("release" in first).toBe(true);
      expect(readFileSync(file, "utf8")).toBe(String(process.pid));
      expect(acquire(file, process.pid + 1_000_000)).toEqual({ heldBy: process.pid });
      (first as { release(): void }).release();
      expect(existsSync(file)).toBe(false);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("a lock left by a process that is gone is taken over", () => {
    const d = dir();
    try {
      const file = join(d, "daemon.lock");
      writeFileSync(file, "999999999");
      const lock = acquire(file);
      expect("release" in lock).toBe(true);
      expect(readFileSync(file, "utf8")).toBe(String(process.pid));
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("a lock file with no pid in it is taken over", () => {
    const d = dir();
    try {
      const file = join(d, "daemon.lock");
      writeFileSync(file, "");
      expect("release" in acquire(file)).toBe(true);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("release leaves a lock that someone else has since taken", () => {
    const d = dir();
    try {
      const file = join(d, "daemon.lock");
      const lock = acquire(file) as { release(): void };
      writeFileSync(file, "12345");
      lock.release();
      expect(readFileSync(file, "utf8")).toBe("12345");
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("daemons starting at once on a leftover: exactly one wins", async () => {
    const d = dir();
    try {
      const file = join(d, "daemon.lock");
      // Outside (Node): an import specifier is a URL, and a Windows path such as C:\\… is not one.
      const lock = new URL("../daemon/lock.ts", import.meta.url).href;
      for (let round = 0; round < 3; round++) {
        writeFileSync(file, "999999999");
        const at = Date.now() + 1500;
        const script = `import { acquire } from ${JSON.stringify(lock)}; while (Date.now() < ${at}); const l = acquire(${JSON.stringify(file)}); console.log("release" in l ? "won" : "held"); setTimeout(() => {}, 3000);`;
        const children: Array<ReturnType<typeof spawn>> = [];
        const runs = Array.from(
          { length: 12 },
          () =>
            new Promise<string>((resolve) => {
              const c = spawn(process.execPath, ["-e", script]);
              children.push(c);
              let out = "";
              let err = "";
              c.stderr.on("data", (b: Buffer) => (err += b.toString()));
              c.stdout.on("data", (b: Buffer) => {
                out += b.toString();
                if (out.includes("\n")) resolve(out.trim());
              });
              c.on("exit", () => resolve(out.trim() || `exited: ${err.trim().split("\n")[0]}`));
            }),
        );
        const results = await Promise.all(runs);
        for (const c of children) c.kill();
        await Promise.all(children.map((c) => new Promise((r) => (c.exitCode !== null || c.signalCode !== null ? r(null) : c.once("exit", r)))));
        expect(
          results.filter((r) => r === "won"),
          results.join(","),
        ).toHaveLength(1);
      }
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  }, 30_000);

  test("acquire takes over a live pid when isHolder reports it is not the lock owner", () => {
    const d = dir();
    try {
      const file = join(d, "daemon.lock");
      writeFileSync(file, String(process.pid));
      const lock = acquire(file, process.pid + 1_000_000, { isHolder: () => false });
      expect("release" in lock).toBe(true);
      expect(readFileSync(file, "utf8")).toBe(String(process.pid + 1_000_000));
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });

  test("daemonLockHolder distinguishes real holders from recycled, unrelated, dead, or unknown processes", () => {
    const baseOpts = { dir: "/home/x/.loki", tokenFile: "/home/x/.loki/token", windows: false };
    const lockMtime = 100_000;

    let inspected = false;
    const deadOrEperm = daemonLockHolder({
      ...baseOpts,
      ownAlive: () => false,
      inspect: () => {
        inspected = true;
        return { kind: "alive", proc: { started: lockMtime - 1000, command: "node daemon.mjs --loki-daemon --dir /home/x/.loki" } };
      },
    });
    expect(deadOrEperm(3016, lockMtime)).toBe(false);
    expect(inspected).toBe(false);

    const check = (result: InspectResult) => daemonLockHolder({ ...baseOpts, ownAlive: () => true, inspect: () => result })(3016, lockMtime);
    expect(check({ kind: "gone" })).toBe(false);
    expect(check({ kind: "unknown" })).toBe(true);
    expect(
      check({
        kind: "alive",
        proc: { started: lockMtime + START_SKEW_MS + 1, command: "node daemon.mjs --loki-daemon --dir /home/x/.loki" },
      }),
    ).toBe(false);
    expect(
      check({
        kind: "alive",
        proc: { started: lockMtime - 1000, command: "/System/Library/Frameworks/AudioToolbox.framework/XPCServices/AudioComponentRegistrar.xpc" },
      }),
    ).toBe(false);
    expect(check({ kind: "alive", proc: { started: lockMtime - 1000, command: "/Applications/Safari.app/Contents/MacOS/Safari" } })).toBe(false);
    expect(
      check({
        kind: "alive",
        proc: { started: lockMtime - 1000, command: "node /other/.loki/daemon/daemon.mjs --loki-daemon --dir /other/.loki" },
      }),
    ).toBe(false);
    expect(
      check({
        kind: "alive",
        proc: { started: lockMtime - 1000, command: "node /home/x/.loki/daemon/daemon.mjs --loki-daemon --dir /home/x/.loki --token-file /home/x/.loki/token" },
      }),
    ).toBe(true);
    expect(
      check({
        kind: "alive",
        proc: { started: lockMtime - 1000, command: "bun /src/loki/daemon/main.ts --dir /home/x/.loki" },
      }),
    ).toBe(true);
    expect(
      check({
        kind: "alive",
        proc: { started: lockMtime - 1000, command: "bun scripts/shrink-images.ts --apply" },
      }),
    ).toBe(true);
  });

  test("isLockCommand matches Unix paths with spaces and --dir=, and quoted Windows paths case-insensitively", () => {
    expect(
      isLockCommand("bun /src/daemon/main.ts --loki-daemon --dir /Users/some one/.loki --token-file /Users/some one/.loki/token", {
        dir: "/Users/some one/.loki",
        tokenFile: "/Users/some one/.loki/token",
        windows: false,
      }),
    ).toBe(true);
    expect(
      isLockCommand("bun /src/daemon/main.ts --loki-daemon --dir=/home/x/.loki/", {
        dir: "/home/x/.loki",
        windows: false,
      }),
    ).toBe(true);
    expect(
      isLockCommand("bun /src/daemon/main.ts --loki-daemon --dir=/home/x/.loki-other", {
        dir: "/home/x/.loki",
        windows: false,
      }),
    ).toBe(false);
    expect(
      isLockCommand('"C:\\Program Files\\bun\\bun.exe" "C:\\Users\\some one\\.loki\\daemon\\daemon.mjs" --loki-daemon --dir "C:\\Users\\some one\\.loki"', {
        dir: "c:/users/some one/.loki/",
        windows: true,
      }),
    ).toBe(true);
    expect(
      isLockCommand('"C:\\Program Files\\bun\\bun.exe" "C:\\src\\scripts\\shrink-images.ts" --apply', {
        dir: "C:\\Users\\x\\.loki",
        windows: true,
      }),
    ).toBe(true);
    expect(
      isLockCommand('"C:\\Program Files\\bun\\bun.exe" "C:\\src\\scripts\\shrink-images.ts" --dir "C:\\other\\.loki"', {
        dir: "C:\\Users\\x\\.loki",
        windows: true,
      }),
    ).toBe(false);
  });

  test("parsePsProc and parseWindowsProc parse single-process output", () => {
    expect(parsePsProc("Tue Nov  5 10:00:09 2026     /usr/local/bin/bun daemon.mjs --loki-daemon\n")).toEqual({
      started: new Date(2026, 10, 5, 10, 0, 9).getTime(),
      command: "/usr/local/bin/bun daemon.mjs --loki-daemon",
    });
    expect(parsePsProc("")).toBeNull();
    expect(parsePsProc("not a ps line")).toBeNull();
    expect(parseWindowsProc(JSON.stringify({ CommandLine: "bun.exe daemon.mjs", Started: 1_795_500_000_000 }))).toEqual({
      started: 1_795_500_000_000,
      command: "bun.exe daemon.mjs",
    });
    expect(parseWindowsProc(JSON.stringify([{ CommandLine: null, Started: null }]))).toEqual({
      started: null,
      command: "",
    });
    expect(parseWindowsProc("not json")).toBeNull();
  });

  test("clearStale removes the lock only when its pid matches", () => {
    const d = dir();
    try {
      const file = join(d, "daemon.lock");
      writeFileSync(file, "3016");
      expect(clearStale(file, 9999)).toBe(false);
      expect(readFileSync(file, "utf8")).toBe("3016");
      expect(clearStale(file, 3016)).toBe(true);
      expect(existsSync(file)).toBe(false);
      expect(clearStale(file, 3016)).toBe(false);
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  });
});
