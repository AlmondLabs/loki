import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpProcess, effectiveCapabilities, quoteWinCmd } from "../daemon/acp/process.ts";
import { commandPath, type AcpAgentConfig } from "../daemon/acp/agents.ts";

const FAKE: AcpAgentConfig = { id: "fake", name: "Fake", command: process.execPath, args: [join(import.meta.dirname, "fixtures", "fake-acp.mjs")] };

const handlers = {
  update: () => {},
  permission: () => Promise.reject(new Error("not asked")),
  elicit: () => Promise.reject(new Error("not asked")),
};

describe("an ACP agent's process", () => {
  test("a process made anew (the agent edited in Settings) never starts at an epoch an old one had", async () => {
    const before = new AcpProcess(FAKE, handlers);
    const after = new AcpProcess(FAKE, handlers);
    try {
      await before.capabilities();
      await after.capabilities();
      expect(after.epoch()).not.toBe(before.epoch());
    } finally {
      await before.close();
      await after.close();
    }
  });

  test("each process has its own epoch from the moment it is made, before it has started", () => {
    expect(new AcpProcess(FAKE, handlers).epoch()).not.toBe(new AcpProcess(FAKE, handlers).epoch());
  });

  test("closing a process and starting it again each give it an epoch it never had", async () => {
    const proc = new AcpProcess(FAKE, handlers);
    try {
      const made = proc.epoch();
      await proc.capabilities();
      const started = proc.epoch();
      await proc.close();
      const closed = proc.epoch();
      await proc.capabilities();
      const again = proc.epoch();
      expect(new Set([made, started, closed, again]).size).toBe(4);
    } finally {
      await proc.close();
    }
  });

  test("an agent that never answers initialize is stopped by close, and gives up after its start time", async () => {
    const silent: AcpAgentConfig = { id: "silent", name: "Silent", command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"] };
    const closed = new AcpProcess(silent, handlers);
    const starting = closed.capabilities();
    await closed.close();
    await expect(starting).rejects.toThrow();
    const slow = new AcpProcess(silent, handlers, 200);
    await expect(slow.capabilities()).rejects.toThrow(/did not start within/);
    await slow.close();
  });

  test.runIf(process.platform === "win32")("on Windows a command is found as the shim Windows runs, not npm's extensionless script", () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-path-"));
    try {
      writeFileSync(join(dir, "npx"), "#!/bin/sh\n");
      writeFileSync(join(dir, "npx.cmd"), "@echo off\r\n");
      expect(commandPath("npx", { PATH: dir, PATHEXT: ".EXE;.CMD" })).toBe(join(dir, "npx.cmd"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test.runIf(process.platform !== "win32")("commandPath ignores non-executable files and directories on POSIX", () => {
    const dir = mkdtempSync(join(tmpdir(), "loki-exec-"));
    try {
      const plain = join(dir, "agy");
      writeFileSync(plain, "#!/bin/sh\n");
      chmodSync(plain, 0o644);
      expect(commandPath("agy", { PATH: dir })).toBeNull();
      chmodSync(plain, 0o755);
      expect(commandPath("agy", { PATH: dir })).toBe(plain);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("initialize rejects protocol version mismatches and missing auth methods", async () => {
    const badProto = new AcpProcess({ ...FAKE, env: { FAKE_ACP_PROTOCOL_VERSION: "99" } }, handlers);
    const badAuth = new AcpProcess({ ...FAKE, auth_method: "missing_method" }, handlers);
    try {
      await expect(badProto.capabilities()).rejects.toThrow(/protocol version 99/);
      await expect(badAuth.capabilities()).rejects.toThrow(/does not offer sign-in method missing_method/);
    } finally {
      await badProto.close();
      await badAuth.close();
    }
  });

  test("strips inherited CLAUDECODE from child env unless explicitly configured", async () => {
    process.env.CLAUDECODE = "1";
    const envScript = "process.stdout.write(JSON.stringify({ id: 0, jsonrpc: '2.0', result: { protocolVersion: 1, agentCapabilities: {} } }) + '\\n')";
    const inspect: AcpAgentConfig = {
      id: "env",
      name: "Env",
      command: process.execPath,
      args: ["-e", `process.stderr.write('CLAUDECODE=' + (process.env.CLAUDECODE ?? 'unset') + '\\n'); process.stdin.once('data', () => { ${envScript} });`],
    };
    const stripped = new AcpProcess(inspect, handlers);
    const explicit = new AcpProcess({ ...inspect, env: { CLAUDECODE: "custom" } }, handlers);
    try {
      await stripped.capabilities();
      expect(stripped.stderr()).toContain("CLAUDECODE=unset");
      await explicit.capabilities();
      expect(explicit.stderr()).toContain("CLAUDECODE=custom");
    } finally {
      await stripped.close();
      await explicit.close();
    }
  });

  test("quoteWinCmd safely quotes spaces, empty args, and cmd metacharacters", () => {
    expect(quoteWinCmd(["C:\\Program Files\\node\\npx.cmd", "-y", "pkg", "", "a&b", 'say "hi"'])).toBe(
      '""C:\\Program Files\\node\\npx.cmd" -y pkg "" "a&b" "say \\"hi\\"""',
    );
  });

  test("failure with a stderr cursor omits earlier stderr while live, and keeps full stderr after crash", async () => {
    const proc = new AcpProcess(FAKE, handlers);
    try {
      await proc.capabilities();
      const cursor = proc.stderrCursor();
      expect(proc.failure(new Error("rpc failed"), cursor).message).toBe("rpc failed");
      await proc.close();
      expect(proc.failure(new Error("crashed"), cursor).message).toContain("fake-acp: ready");
    } finally {
      await proc.close();
    }
  });

  test("effectiveCapabilities enables HTTP MCP for Antigravity when omitted, respects explicit false, and leaves other agents alone", async () => {
    expect(effectiveCapabilities({ protocolVersion: 1, agentCapabilities: { _meta: { antigravity: { tier: true } } } }).mcpCapabilities?.http).toBe(true);
    expect(effectiveCapabilities({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.25" } }).mcpCapabilities?.http).toBe(true);
    expect(
      effectiveCapabilities({
        protocolVersion: 1,
        agentCapabilities: { mcpCapabilities: { http: false }, _meta: { antigravity: { tier: true } } },
      }).mcpCapabilities?.http,
    ).toBe(false);
    expect(
      effectiveCapabilities({ protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "other", version: "1" } }).mcpCapabilities?.http,
    ).toBeUndefined();

    const agyProc = new AcpProcess({ ...FAKE, env: { FAKE_ACP_ANTIGRAVITY: "1" } }, handlers);
    const agyExplicitFalse = new AcpProcess({ ...FAKE, env: { FAKE_ACP_ANTIGRAVITY: "1", FAKE_ACP_EXPLICIT_NO_HTTP_MCP: "1" } }, handlers);
    const otherProc = new AcpProcess({ ...FAKE, env: { FAKE_ACP_NO_HTTP_MCP: "1" } }, handlers);
    try {
      expect((await agyProc.capabilities()).mcpCapabilities?.http).toBe(true);
      expect((await agyExplicitFalse.capabilities()).mcpCapabilities?.http).toBe(false);
      expect((await otherProc.capabilities()).mcpCapabilities?.http).toBeUndefined();
    } finally {
      await agyProc.close();
      await agyExplicitFalse.close();
      await otherProc.close();
    }
  });
});
