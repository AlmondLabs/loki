import type * as acp from "@agentclientprotocol/sdk/unstable";
import { extractProgrammaticTitle } from "../../core/harness.ts";
import { isRecord } from "../tool-kinds.ts";
import { LOKI_TOOLS_SERVER } from "./loki-tools.ts";

export interface AcpToolCallRef {
  name?: string | null;
  title?: string | null;
  _meta?: Record<string, unknown> | null;
}

/** Harness-specific ACP wire adaptations isolated behind one interface. */
export interface AcpAdapter {
  capabilities(init: acp.InitializeResponse): acp.AgentCapabilities;
  sessionMeta(opts: { allowedTools: readonly string[]; pass: boolean }): Record<string, unknown> | undefined;
  permissionMeta(opts: { allow: boolean; denyMessage: string }): Record<string, unknown> | undefined;
  toolNameOf(call: AcpToolCallRef, mcpServers?: readonly string[]): string | undefined;
  usageModelOf(update: { _meta?: Record<string, unknown> | null }): string | null;
}

const MCP_CANONICAL_RE = /^mcp__(.+?)__(.+)$/;

export function mcpServerFromTool(toolName: string): string | undefined {
  return MCP_CANONICAL_RE.exec(toolName)?.[1];
}

export function normalizeMcpToolName(raw: string, mcpServers?: readonly string[]): string {
  if (raw.startsWith("mcp__") || !raw.startsWith("mcp_")) return raw;
  const servers = [...new Set([LOKI_TOOLS_SERVER, ...(mcpServers ?? [])].filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const server of servers) {
    const prefix = `mcp_${server}_`;
    if (raw.startsWith(prefix) && raw.length > prefix.length) {
      return `mcp__${server}__${raw.slice(prefix.length)}`;
    }
  }
  for (const server of servers) {
    const safe = server.replace(/[^A-Za-z0-9_]+/g, "_");
    if (safe === server) continue;
    const prefix = `mcp_${safe}_`;
    if (raw.startsWith(prefix) && raw.length > prefix.length) {
      return `mcp__${server}__${raw.slice(prefix.length)}`;
    }
  }
  return raw;
}

function isAntigravityInit(init: acp.InitializeResponse): boolean {
  const meta = init.agentCapabilities?._meta;
  if (isRecord(meta) && isRecord(meta.antigravity)) return true;
  return init.agentInfo?.name === "Antigravity ACP Server";
}

export function normalizeCapabilities(init: acp.InitializeResponse, agentId?: string): acp.AgentCapabilities {
  const caps = init.agentCapabilities ?? {};
  // Outside (Antigravity): `agy acp` connects to HTTP MCP servers in `session/new` even though `initialize` omits
  // `mcpCapabilities`; treat omitted `http` as supported while respecting an explicit `false`.
  if (caps.mcpCapabilities?.http === undefined && (agentId === "agy" || isAntigravityInit(init))) {
    return { ...caps, mcpCapabilities: { ...caps.mcpCapabilities, http: true } };
  }
  return caps;
}

function claudeToolMetaName(call: AcpToolCallRef): string | undefined {
  const meta = call._meta;
  if (!isRecord(meta) || !isRecord(meta.claudeCode)) return undefined;
  const raw = meta.claudeCode.toolName;
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

function standardToolNameOf(call: AcpToolCallRef, mcpServers?: readonly string[]): string | undefined {
  const raw = (typeof call.name === "string" && call.name.trim() ? call.name.trim() : undefined) ?? extractProgrammaticTitle(call.title);
  return raw ? normalizeMcpToolName(raw, mcpServers) : undefined;
}

const OPENCODE_BUILTIN_TOOLS: ReadonlySet<string> = new Set([
  "bash",
  "read",
  "write",
  "edit",
  "patch",
  "glob",
  "grep",
  "list",
  "webfetch",
  "websearch",
  "todowrite",
  "todoread",
  "task",
  "question",
  "skill",
  "codesearch",
  "lsp",
  "batch",
  "execute",
]);

export function normalizeOpenCodeMcpToolName(raw: string, mcpServers?: readonly string[]): string {
  const prefixed = normalizeMcpToolName(raw, mcpServers);
  if (prefixed.startsWith("mcp__")) return prefixed;
  if (OPENCODE_BUILTIN_TOOLS.has(raw) || raw === "apply_patch") return raw;
  const servers = [...new Set([LOKI_TOOLS_SERVER, ...(mcpServers ?? [])].filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const server of servers) {
    const prefix = `${server}_`;
    if (raw.startsWith(prefix) && raw.length > prefix.length) {
      return `mcp__${server}__${raw.slice(prefix.length)}`;
    }
  }
  for (const server of servers) {
    const safe = server.replace(/[^A-Za-z0-9_]+/g, "_");
    if (safe === server) continue;
    const prefix = `${safe}_`;
    if (raw.startsWith(prefix) && raw.length > prefix.length) {
      return `mcp__${server}__${raw.slice(prefix.length)}`;
    }
  }
  return raw;
}

function openCodeToolNameOf(call: AcpToolCallRef, mcpServers?: readonly string[]): string | undefined {
  const trimmedTitle = typeof call.title === "string" ? call.title.trim() : "";
  const raw =
    (typeof call.name === "string" && call.name.trim() ? call.name.trim() : undefined) ??
    extractProgrammaticTitle(call.title) ??
    (OPENCODE_BUILTIN_TOOLS.has(trimmedTitle) ? trimmedTitle : undefined);
  return raw ? normalizeOpenCodeMcpToolName(raw, mcpServers) : undefined;
}

const CLAUDE_COMPAT_ADAPTER: AcpAdapter = {
  capabilities: (init) => normalizeCapabilities(init),
  sessionMeta: ({ allowedTools, pass }) => {
    const options = pass ? { ...(allowedTools.length ? { allowedTools } : {}), permissionMode: "default" } : allowedTools.length ? { allowedTools } : null;
    return options ? { claudeCode: { options } } : undefined;
  },
  permissionMeta: ({ allow, denyMessage }) => (!allow && denyMessage ? { claudeCode: { denyMessage } } : undefined),
  toolNameOf: (call, mcpServers) => {
    const raw =
      (typeof call.name === "string" && call.name.trim() ? call.name.trim() : undefined) ?? claudeToolMetaName(call) ?? extractProgrammaticTitle(call.title);
    return raw ? normalizeMcpToolName(raw, mcpServers) : undefined;
  },
  usageModelOf: (update) => {
    const model = update._meta?.["_claude/model"];
    return typeof model === "string" && model ? model : null;
  },
};

const AGY_ADAPTER: AcpAdapter = {
  capabilities: (init) => normalizeCapabilities(init, "agy"),
  sessionMeta: () => undefined,
  permissionMeta: () => undefined,
  toolNameOf: standardToolNameOf,
  usageModelOf: () => null,
};

const STRICT_SPEC_ADAPTER: AcpAdapter = {
  capabilities: (init) => init.agentCapabilities ?? {},
  sessionMeta: () => undefined,
  permissionMeta: () => undefined,
  toolNameOf: standardToolNameOf,
  usageModelOf: () => null,
};

const OPENCODE_ADAPTER: AcpAdapter = {
  capabilities: (init) => init.agentCapabilities ?? {},
  sessionMeta: () => undefined,
  permissionMeta: () => undefined,
  toolNameOf: openCodeToolNameOf,
  usageModelOf: () => null,
};

export function adapterFor(agentId: string): AcpAdapter {
  if (agentId === "agy") return AGY_ADAPTER;
  if (agentId === "cursor" || agentId === "muse") return STRICT_SPEC_ADAPTER;
  if (agentId === "opencode") return OPENCODE_ADAPTER;
  return CLAUDE_COMPAT_ADAPTER;
}
