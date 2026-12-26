import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatSummary } from "../core/frame-types.ts";
import type { TranscriptRow } from "../core/attention/transcript.ts";
import type { ChatSource } from "../mod/chat-source.ts";
import { LokiMcpServer, MCP_TOKEN_SECRET_KEY } from "../mod/mcp-server.ts";
import { startServer, type LokiServer } from "../mod/server.ts";

interface RpcResponse {
  result?: {
    tools?: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }>;
    content?: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

function memorySecrets() {
  const store = new Map<string, string>();
  return {
    get: (k: string) => Promise.resolve(store.get(k) ?? null),
    set: (k: string, v: string) => {
      store.set(k, v);
      return Promise.resolve();
    },
    store,
  };
}

function summary(overrides: Partial<ChatSummary> & { conversation_id: string; agent_id: string }): ChatSummary {
  return {
    scope: `local:${overrides.agent_id}:${overrides.conversation_id}`,
    title: "Chat",
    status: "live",
    agent_name: overrides.agent_id,
    model: null,
    reasoning_effort: null,
    cwd: "/tmp/work",
    labels: [],
    pinned: false,
    active: false,
    last_active: "2026-12-26T08:00:00.000Z",
    purpose: null,
    ...overrides,
  };
}

const parseJson = (text: string): unknown => JSON.parse(text) as unknown;

function readIdList(text: string, field: "agents" | "chats" | "files", key: "id" | "conversation_id" | "path"): string[] {
  const obj = parseJson(text) as Record<string, Array<Record<string, unknown>>>;
  return (obj[field] ?? []).map((item) => (typeof item[key] === "string" ? item[key] : ""));
}

async function rpc(
  url: string,
  token: string | null,
  method: string,
  params: Record<string, unknown> = {},
  id = 1,
): Promise<{ status: number; body: RpcResponse | null; headers: Headers }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const text = await res.text();
  let body: RpcResponse | null = null;
  if (text) {
    const dataLine = text.split(/\r?\n/).find((line) => line.startsWith("data: "));
    const payload = dataLine ? dataLine.slice("data: ".length) : text;
    try {
      body = parseJson(payload) as RpcResponse;
    } catch {
      body = null;
    }
  }
  return { status: res.status, body, headers: res.headers };
}

async function callTool(url: string, token: string, name: string, args: Record<string, unknown> = {}) {
  const res = await rpc(url, token, "tools/call", { name, arguments: args });
  expect(res.status).toBe(200);
  return {
    text: res.body?.result?.content?.[0]?.text ?? "",
    isError: res.body?.result?.isError === true,
  };
}

describe("exposed read-only loki MCP server", () => {
  const root = mkdtempSync(join(tmpdir(), "loki-mcp-server-test-"));
  const stateFile = join(root, "state", "mcp-server.json");
  const backendDir = join(root, "backend");
  const sharedDir = join(backendDir, "shared-memory");
  const adaMemDir = join(backendDir, "memfs", "ada", "memory");
  const outsideFile = join(root, "secret.txt");

  mkdirSync(sharedDir, { recursive: true });
  mkdirSync(join(adaMemDir, "system"), { recursive: true });
  mkdirSync(join(adaMemDir, ".git"), { recursive: true });
  writeFileSync(join(sharedDir, "prefs.md"), "Line one\nLine two\nLine three\nPrefer concise replies.\n");
  writeFileSync(join(adaMemDir, "system", "persona.md"), "Ada is a systems engineer focusing on Rust and TypeScript.\n");
  writeFileSync(join(adaMemDir, "system", "binary.bin"), Buffer.from([0, 1, 2, 3, 4]));
  writeFileSync(join(adaMemDir, "system", "huge.md"), "x".repeat(520 * 1024));
  writeFileSync(join(adaMemDir, ".hidden.md"), "should not appear");
  writeFileSync(join(adaMemDir, ".git", "HEAD"), "ref: refs/heads/main\n");
  writeFileSync(outsideFile, "TOP SECRET");
  symlinkSync(outsideFile, join(adaMemDir, "escape.md"));

  const rowsByChat = new Map<string, TranscriptRow[]>([
    [
      "ada\0chat-1",
      [
        { role: "user", text: "Hello Ada, check the deploy logs", at: "2026-12-26T08:00:00.000Z" },
        { role: "assistant", text: "Deploy logs show a green rollout.", at: "2026-12-26T08:01:00.000Z" },
      ],
    ],
    [
      "ada\0chat-2",
      [
        { role: "user", text: "Archive notes about migration alpha", at: "2026-12-25T10:00:00.000Z" },
        { role: "assistant", text: "Saved migration alpha summary.", at: "2026-12-25T10:01:00.000Z" },
      ],
    ],
    ["ada\0default", [{ role: "user", text: "Ada default chat", at: "2026-12-26T09:00:00.000Z" }]],
    ["bob\0default", [{ role: "user", text: "Bob default chat", at: "2026-12-26T09:00:00.000Z" }]],
    ["ada\0advisor-chat-1", [{ role: "user", text: "Hidden advisor secret", at: "2026-12-26T09:05:00.000Z" }]],
  ]);

  const fullRowsByChat = new Map<string, TranscriptRow[]>([
    [
      "ada\0chat-1",
      [
        { role: "user", text: "Hello Ada, check the deploy logs", at: "2026-12-26T08:00:00.000Z" },
        { role: "tool", text: "bash", tool: { name: "bash", input: "cat deploy.log", output: "FULL_UNCAPPED_OUTPUT" }, at: "2026-12-26T08:00:30.000Z" },
      ],
    ],
  ]);

  const chats: ChatSummary[] = [
    summary({ conversation_id: "chat-1", agent_id: "ada", agent_name: "Ada", title: "Deploy check", labels: ["ops"], purpose: "Watch deploys" }),
    summary({
      conversation_id: "chat-2",
      agent_id: "ada",
      agent_name: "Ada",
      title: "Migration notes",
      status: "archived",
      last_active: "2026-12-25T10:01:00.000Z",
    }),
    summary({ conversation_id: "default", agent_id: "ada", agent_name: "Ada", title: "Ada main" }),
    summary({ conversation_id: "default", agent_id: "bob", agent_name: "Bob", title: "Bob main" }),
    summary({
      conversation_id: "remote-1",
      agent_id: "ada",
      agent_name: "Ada",
      title: "Studio chat",
      home: "mac-studio",
      home_name: "Mac Studio",
      reachable: true,
    }),
  ];

  const chatSource: ChatSource = {
    list: () => [],
    info: (conversationId, agentId) =>
      rowsByChat.has(`${agentId ?? ""}\0${conversationId}`)
        ? {
            agentId: agentId ?? null,
            title: null,
            lastMessageAt: null,
            archived: false,
            model: null,
            reasoningEffort: null,
            mode: "standard",
            labels: [],
            purpose: null,
            hasDraft: false,
            cwd: null,
          }
        : null,
    agentOf: () => null,
    page: () => ({ rows: [], more: false, start: 0 }),
    row: () => null,
    thread: (conversationId, agentId) => rowsByChat.get(`${agentId ?? ""}\0${conversationId}`) ?? [],
    fullThread: (conversationId, agentId) =>
      Promise.resolve(fullRowsByChat.get(`${agentId}\0${conversationId}`) ?? rowsByChat.get(`${agentId}\0${conversationId}`) ?? []),
    since: (conversationId, agentId, from) => {
      const rows = rowsByChat.get(`${agentId ?? ""}\0${conversationId}`) ?? [];
      return { rows: rows.slice(from), lines: rows.length };
    },
    digest: () => ({ last_role: null, last_assistant_text: null, last_ask: null }),
    folders: () => ({ by_agent: {}, by_conversation: {} }),
  };

  const secrets = memorySecrets();
  let mcpServer: LokiMcpServer | null = null;
  let http: LokiServer | null = null;
  let url = "";
  let token = "";

  afterAll(async () => {
    mcpServer?.stop();
    await http?.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("starts disabled, returns 404 when off, 401 without valid Bearer, and rotates token immediately", async () => {
    http = await startServer({
      port: 0,
      token: "a".repeat(32),
      routes: [(req, res, u) => mcpServer?.route()(req, res, u) ?? false],
    });
    mcpServer = new LokiMcpServer({
      stateFile,
      port: http.port,
      version: "1.0.0",
      secrets,
      chatSource,
      backendDir,
      agents: () => [
        { id: "ada", name: "Ada", description: "Systems engineer", home_mac: null, reachable: true },
        { id: "bob", name: "Bob", description: "Designer", home_mac: "mac-studio", reachable: true },
      ],
      chats: () => chats,
    });
    await mcpServer.init();
    url = `http://127.0.0.1:${http.port}/mcp`;

    expect(await mcpServer.status()).toEqual({ enabled: false, url, token: null });
    expect((await rpc(url, null, "tools/list")).status).toBe(404);

    const enabled = await mcpServer.setEnabled(true);
    expect(enabled.enabled).toBe(true);
    expect(enabled.token).toMatch(/^[a-f0-9]{64}$/);
    expect(secrets.store.get(MCP_TOKEN_SECRET_KEY)).toBe(enabled.token);
    token = enabled.token ?? "";

    const missingAuth = await rpc(url, null, "tools/list");
    expect(missingAuth.status).toBe(401);
    expect(missingAuth.headers.get("www-authenticate")).toBe("Bearer");
    expect((await rpc(url, "wrong-token", "tools/list")).status).toBe(401);

    const init = await rpc(url, token, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "test", version: "1.0.0" },
    });
    expect(init.status).toBe(200);

    const list = await rpc(url, token, "tools/list");
    expect(list.status).toBe(200);
    const tools = list.body?.result?.tools ?? [];
    expect(tools.map((t) => t.name).sort()).toEqual(["agent_list", "chat_list", "chat_read", "chat_search", "memory_list", "memory_read", "memory_search"]);
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);

    const rotated = await mcpServer.rotate();
    expect(rotated.token).toMatch(/^[a-f0-9]{64}$/);
    expect(rotated.token).not.toBe(token);
    expect((await rpc(url, token, "tools/list")).status).toBe(401);
    token = rotated.token ?? "";
    expect((await rpc(url, token, "tools/list")).status).toBe(200);
  });

  test("rejects request bodies larger than 4 MB with 413", async () => {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: "a".repeat(4 * 1024 * 1024 + 16),
    });
    expect(res.status).toBe(413);
  });

  test("lists and filters agents and visible chats across Macs", async () => {
    const allAgents = await callTool(url, token, "agent_list");
    expect(allAgents.isError).toBe(false);
    expect(readIdList(allAgents.text, "agents", "id")).toHaveLength(2);

    const filteredAgents = await callTool(url, token, "agent_list", { filter: "systems" });
    expect(readIdList(filteredAgents.text, "agents", "id")).toEqual(["ada"]);

    const openChats = await callTool(url, token, "chat_list");
    const openIds = readIdList(openChats.text, "chats", "conversation_id");
    expect(openIds).toContain("chat-1");
    expect(openIds).toContain("remote-1");
    expect(openIds).not.toContain("chat-2");
    expect(openIds).not.toContain("advisor-chat-1");

    const withArchived = await callTool(url, token, "chat_list", { agent_id: "ada", include_archived: true });
    expect(readIdList(withArchived.text, "chats", "conversation_id")).toContain("chat-2");

    const byLabel = await callTool(url, token, "chat_list", { label: "OPS" });
    expect(readIdList(byLabel.text, "chats", "conversation_id")).toEqual(["chat-1"]);
  });

  test("reads and searches local transcripts and refuses hidden or remote chats", async () => {
    const read = await callTool(url, token, "chat_read", { conversation_id: "chat-1", from: 0, to: 1 });
    expect(read.isError).toBe(false);
    expect(read.text).toContain("deploy logs");

    const full = await callTool(url, token, "chat_read", { conversation_id: "chat-1", full: true });
    expect(full.isError).toBe(false);
    expect(full.text).toContain("FULL_UNCAPPED_OUTPUT");

    const remote = await callTool(url, token, "chat_read", { conversation_id: "remote-1" });
    expect(remote.isError).toBe(true);
    expect(remote.text).toContain("Mac Studio");

    const hidden = await callTool(url, token, "chat_read", { conversation_id: "advisor-chat-1" });
    expect(hidden.isError).toBe(true);

    const ambiguous = await callTool(url, token, "chat_read", { conversation_id: "default" });
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.text).toContain("agent_id");

    const disambiguated = await callTool(url, token, "chat_read", { conversation_id: "default", agent_id: "bob" });
    expect(disambiguated.isError).toBe(false);
    expect(disambiguated.text).toContain("Bob default chat");

    const searchOne = await callTool(url, token, "chat_search", { conversation_id: "chat-1", query: "green rollout" });
    expect(searchOne.isError).toBe(false);
    expect(searchOne.text).toContain("green rollout");

    const searchAll = await callTool(url, token, "chat_search", { query: "migration alpha", include_archived: true });
    expect(searchAll.isError).toBe(false);
    expect(searchAll.text).toContain("chat-2");
    expect(searchAll.text).not.toContain("advisor-chat-1");

    const emptySearch = await callTool(url, token, "chat_search", {});
    expect(emptySearch.isError).toBe(true);
  });

  test("lists, reads with containment, and searches memory files", async () => {
    const listed = await callTool(url, token, "memory_list", { agent_id: "ada" });
    expect(listed.isError).toBe(false);
    const paths = readIdList(listed.text, "files", "path");
    expect(paths).toContain("shared/prefs.md");
    expect(paths).toContain("ada/system/persona.md");
    expect(paths).not.toContain("ada/system/binary.bin");
    expect(paths).not.toContain("ada/.hidden.md");
    expect(paths).not.toContain("ada/.git/HEAD");

    const readShared = await callTool(url, token, "memory_read", { path: "shared/prefs.md", offset: 2, limit: 2 });
    expect(readShared.isError).toBe(false);
    expect(readShared.text).toContain("lines 2–3 of 4");
    expect(readShared.text).toContain("Line two\nLine three");

    const readAgent = await callTool(url, token, "memory_read", { agent_id: "ada", path: "system/persona.md" });
    expect(readAgent.isError).toBe(false);
    expect(readAgent.text).toContain("systems engineer");

    expect((await callTool(url, token, "memory_read", { agent_id: "ada", path: "../secret.txt" })).isError).toBe(true);
    expect((await callTool(url, token, "memory_read", { path: "ada/escape.md" })).isError).toBe(true);
    expect((await callTool(url, token, "memory_read", { path: "ada/system/binary.bin" })).isError).toBe(true);
    expect((await callTool(url, token, "memory_read", { path: "ada/system/huge.md" })).isError).toBe(true);

    const search = await callTool(url, token, "memory_search", { query: "concise", path_prefix: "shared/" });
    expect(search.isError).toBe(false);
    expect(search.text).toContain("shared/prefs.md");

    const searchAll = await callTool(url, token, "memory_search", { query: "TypeScript" });
    expect(searchAll.isError).toBe(false);
    expect(searchAll.text).toContain("ada/system/persona.md");
  });
});
