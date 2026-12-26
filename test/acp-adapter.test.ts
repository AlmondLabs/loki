import { describe, expect, test } from "bun:test";
import { adapterFor, mcpServerFromTool, normalizeCapabilities, normalizeMcpToolName, normalizeOpenCodeMcpToolName } from "../daemon/acp/adapter.ts";

describe("ACP adapter boundary and MCP tool normalization", () => {
  test("adapterFor isolates Claude Code, Antigravity, and strict-spec agents", () => {
    const claude = adapterFor("claude-code");
    const custom = adapterFor("custom-agent");
    const agy = adapterFor("agy");
    const cursor = adapterFor("cursor");
    const muse = adapterFor("muse");

    expect(claude.sessionMeta({ allowedTools: ["mcp__loki__memory_read"], pass: false })).toEqual({
      claudeCode: { options: { allowedTools: ["mcp__loki__memory_read"] } },
    });
    expect(claude.sessionMeta({ allowedTools: ["mcp__loki__memory_write"], pass: true })).toEqual({
      claudeCode: { options: { allowedTools: ["mcp__loki__memory_write"], permissionMode: "default" } },
    });
    expect(custom.sessionMeta({ allowedTools: [], pass: false })).toBeUndefined();
    expect(agy.sessionMeta({ allowedTools: ["mcp__loki__memory_read"], pass: true })).toBeUndefined();
    expect(cursor.sessionMeta({ allowedTools: ["mcp__loki__memory_read"], pass: false })).toBeUndefined();
    expect(muse.sessionMeta({ allowedTools: ["mcp__loki__memory_read"], pass: true })).toBeUndefined();

    expect(claude.permissionMeta({ allow: false, denyMessage: "Keep layout" })).toEqual({
      claudeCode: { denyMessage: "Keep layout" },
    });
    expect(claude.permissionMeta({ allow: true, denyMessage: "Ignored" })).toBeUndefined();
    expect(agy.permissionMeta({ allow: false, denyMessage: "Keep layout" })).toBeUndefined();
    expect(cursor.permissionMeta({ allow: false, denyMessage: "Keep layout" })).toBeUndefined();

    expect(claude.usageModelOf({ _meta: { "_claude/model": "claude-sonnet-4-5" } })).toBe("claude-sonnet-4-5");
    expect(agy.usageModelOf({ _meta: { "_claude/model": "claude-sonnet-4-5" } })).toBeNull();
    expect(muse.usageModelOf({ _meta: { "_claude/model": "claude-sonnet-4-5" } })).toBeNull();
  });

  test("normalizeCapabilities enables omitted HTTP MCP for Antigravity while respecting explicit false", () => {
    expect(normalizeCapabilities({ protocolVersion: 1 }, "agy").mcpCapabilities?.http).toBe(true);
    expect(normalizeCapabilities({ protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: false } } }, "agy").mcpCapabilities?.http).toBe(false);
    expect(adapterFor("agy").capabilities({ protocolVersion: 1 }).mcpCapabilities?.http).toBe(true);
    expect(adapterFor("cursor").capabilities({ protocolVersion: 1 }).mcpCapabilities?.http).toBeUndefined();
    expect(adapterFor("muse").capabilities({ protocolVersion: 1 }).mcpCapabilities?.http).toBeUndefined();
  });

  test("normalizeMcpToolName and mcpServerFromTool handle underscored and hyphenated MCP names", () => {
    expect(mcpServerFromTool("mcp__fmt-outline__list_documents")).toBe("fmt-outline");
    expect(mcpServerFromTool("read_file")).toBeUndefined();

    expect(normalizeMcpToolName("mcp_loki_memory_read")).toBe("mcp__loki__memory_read");
    expect(normalizeMcpToolName("mcp_fmt-outline_list_documents", ["fmt-outline"])).toBe("mcp__fmt-outline__list_documents");
    expect(normalizeMcpToolName("mcp_fmt_outline_list_documents", ["fmt-outline"])).toBe("mcp__fmt-outline__list_documents");
    expect(normalizeMcpToolName("mcp_fmt_extra_tool", ["fmt", "fmt_extra"])).toBe("mcp__fmt_extra__tool");
    expect(normalizeMcpToolName("mcp__fmt-outline__list_documents", ["fmt-outline"])).toBe("mcp__fmt-outline__list_documents");
    expect(normalizeMcpToolName("update_steps", ["fmt-outline"])).toBe("update_steps");
  });

  test("toolNameOf resolves programmatic names across adapters without mistaking prose titles", () => {
    const agy = adapterFor("agy");
    const claude = adapterFor("claude-code");

    expect(agy.toolNameOf({ name: "read_file", title: "Read file" })).toBe("read_file");
    expect(agy.toolNameOf({ title: "Run update_steps" })).toBe("update_steps");
    expect(agy.toolNameOf({ title: "Run mcp_fmt-outline_list_documents" }, ["fmt-outline"])).toBe("mcp__fmt-outline__list_documents");
    expect(agy.toolNameOf({ title: "Edit notes.txt" }, ["fmt-outline"])).toBeUndefined();
    expect(agy.toolNameOf({ title: "Run tests" }, ["fmt-outline"])).toBeUndefined();
    expect(agy.toolNameOf({ title: "Check CRM repository branch" }, ["fmt-outline"])).toBeUndefined();

    expect(claude.toolNameOf({ title: "Edit notes.txt", _meta: { claudeCode: { toolName: "Edit" } } })).toBe("Edit");
    expect(agy.toolNameOf({ title: "Edit notes.txt", _meta: { claudeCode: { toolName: "Edit" } } })).toBeUndefined();
  });

  test("OPENCODE_ADAPTER isolates OpenCode, normalizes unprefixed MCP names, and preserves single-word built-ins", () => {
    const opencode = adapterFor("opencode");
    expect(opencode.sessionMeta({ allowedTools: ["mcp__loki__memory_read"], pass: true })).toBeUndefined();
    expect(opencode.permissionMeta({ allow: false, denyMessage: "Keep layout" })).toBeUndefined();
    expect(opencode.usageModelOf({ _meta: { "_claude/model": "claude-sonnet-4-5" } })).toBeNull();
    expect(opencode.capabilities({ protocolVersion: 1 }).mcpCapabilities?.http).toBeUndefined();

    expect(normalizeOpenCodeMcpToolName("loki_memory_read")).toBe("mcp__loki__memory_read");
    expect(normalizeOpenCodeMcpToolName("loki_script")).toBe("mcp__loki__script");
    expect(normalizeOpenCodeMcpToolName("fmt-outline_list_documents", ["fmt-outline"])).toBe("mcp__fmt-outline__list_documents");
    expect(normalizeOpenCodeMcpToolName("fmt_outline_list_documents", ["fmt-outline"])).toBe("mcp__fmt-outline__list_documents");
    expect(normalizeOpenCodeMcpToolName("apply_patch", ["apply"])).toBe("apply_patch");

    expect(opencode.toolNameOf({ title: "loki_memory_read" })).toBe("mcp__loki__memory_read");
    expect(opencode.toolNameOf({ title: "loki_script" })).toBe("mcp__loki__script");
    expect(opencode.toolNameOf({ title: "fmt-outline_list_documents" }, ["fmt-outline"])).toBe("mcp__fmt-outline__list_documents");
    expect(opencode.toolNameOf({ title: "fmt_outline_list_documents" }, ["fmt-outline"])).toBe("mcp__fmt-outline__list_documents");
    expect(opencode.toolNameOf({ title: "todowrite" })).toBe("todowrite");
    expect(opencode.toolNameOf({ title: "webfetch" })).toBe("webfetch");
    expect(opencode.toolNameOf({ title: "question" })).toBe("question");
    expect(opencode.toolNameOf({ title: "execute" })).toBe("execute");
    expect(opencode.toolNameOf({ title: "Edit notes.txt" })).toBeUndefined();
    expect(opencode.toolNameOf({ title: "Run tests" })).toBeUndefined();
  });
});
