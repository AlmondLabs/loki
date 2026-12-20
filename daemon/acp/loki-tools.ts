import type { Context } from "@earendil-works/chord/context";
import type * as acp from "@agentclientprotocol/sdk/unstable";
import { fromJsonSchema, McpServer, type CallToolResult as ServedResult } from "@modelcontextprotocol/server";
import { randomUUID } from "node:crypto";
import type { CodemodeSandboxBase } from "@earendil-works/pi-codemode";
import type { ChatTool, ChatToolResult } from "../chat-tools.ts";
import { effectivePermissionMode, type PermissionMode } from "../../core/chat-links.ts";
import { ACP_SCRIPT_TOOL, runAcpScript, scriptToolDescription } from "./scripts.ts";
import type { StoreManager } from "../kernel/stores.ts";
import { messageOf } from "../../core/errors.ts";
import { LoopbackMcpHttp } from "../mcp/proxy.ts";
import type { ScriptNamespace } from "../scripts.ts";

export const LOKI_TOOLS_SERVER = "loki";

interface ChatKey {
  agentId: string;
  conversationId: string;
  only?: ReadonlySet<string>;
  acpAgentId?: string;
}

export interface AcpScripts {
  sandbox: CodemodeSandboxBase;
  timeoutMs: number;
  strangerText: (tool: string) => boolean;
  extraNamespaces?: (agentId: string) => readonly ScriptNamespace[];
  unavailableNote?: (agentId: string) => string | null;
  ask: (
    agentId: string,
    conversationId: string,
    input: { code: string; first_call: { tool: string; input: unknown; destructive?: boolean } },
    signal: AbortSignal,
  ) => Promise<{ allow: boolean; message?: string }>;
}

export class LokiTools {
  private readonly deps: { tools: () => ChatTool[]; stores: StoreManager; context: Context; version: string; scripts?: AcpScripts };
  private readonly chats = new Map<string, ChatKey>();
  private readonly keys = new Map<string, string>();
  private readonly called = new Map<string, string[]>();
  private readonly http: LoopbackMcpHttp<ChatKey>;

  constructor(deps: LokiTools["deps"]) {
    this.deps = deps;
    this.http = new LoopbackMcpHttp({
      resolve: (token) => this.chats.get(token),
      server: (chat) => this.server(chat),
      noPortError: "loki's tool endpoint has no port",
    });
  }

  async start(): Promise<void> {
    await this.http.start();
  }

  async stop(): Promise<void> {
    await this.http.stop();
  }

  serverFor(agentId: string, conversationId: string, only?: readonly string[], acpAgentId = ""): acp.McpServer | null {
    const url = this.http.url();
    if (!url) return null;
    const slot = slotKey(agentId, conversationId, acpAgentId);
    let key = this.keys.get(slot);
    if (!key) {
      key = randomUUID();
      this.keys.set(slot, key);
    }
    this.chats.set(key, { agentId, conversationId, ...(only ? { only: new Set(only) } : {}), ...(acpAgentId ? { acpAgentId } : {}) });
    return { type: "http", name: LOKI_TOOLS_SERVER, url, headers: [{ name: "authorization", value: `Bearer ${key}` }] };
  }

  takeCalls(agentId: string, conversationId: string): string[] {
    const chat = chatKey(agentId, conversationId);
    const calls = this.called.get(chat) ?? [];
    this.called.delete(chat);
    return calls;
  }

  forgetChatAgent(agentId: string, conversationId: string, acpAgentId: string): void {
    const slot = slotKey(agentId, conversationId, acpAgentId);
    const key = this.keys.get(slot);
    this.keys.delete(slot);
    if (key) this.chats.delete(key);
  }

  forgetChat(agentId: string, conversationId: string): void {
    const prefix = `${chatKey(agentId, conversationId)}\u0000`;
    for (const [slot, key] of [...this.keys]) {
      if (!slot.startsWith(prefix)) continue;
      this.keys.delete(slot);
      this.chats.delete(key);
    }
    this.called.delete(chatKey(agentId, conversationId));
  }

  forgetAgent(agentId: string): void {
    const prefix = `${agentId}\u0000`;
    for (const [slot, key] of [...this.keys]) {
      if (!slot.startsWith(prefix)) continue;
      this.keys.delete(slot);
      this.chats.delete(key);
    }
    for (const chat of [...this.called.keys()]) {
      if (chat.startsWith(prefix)) this.called.delete(chat);
    }
  }

  static named(tools: readonly string[]): string[] {
    return tools.map((t) => `mcp__${LOKI_TOOLS_SERVER}__${t}`);
  }

  readOnly(agentId?: string): string[] {
    const forChat = this.deps.tools().filter((t) => !t.deferred && (!t.forAgent || (agentId !== undefined && t.forAgent(agentId))));
    const served = forChat.filter((t) => t.kind === "read" && (!t.callers || t.callers.includes("model")));
    const scriptOnly = forChat.filter((t) => t.callers?.includes("tools") === true && !t.callers.includes("model"));
    const extra = agentId && this.deps.scripts?.extraNamespaces ? this.deps.scripts.extraNamespaces(agentId) : [];
    const withScript = this.deps.scripts && (scriptOnly.length > 0 || extra.length > 0) ? [ACP_SCRIPT_TOOL] : [];
    return LokiTools.named([...withScript, ...served.map((t) => t.name)]);
  }

  private server(chat: ChatKey): McpServer {
    const server = new McpServer({ name: LOKI_TOOLS_SERVER, version: this.deps.version });
    const forChat = this.deps.tools().filter((t) => (chat.only ? chat.only.has(t.name) : !t.deferred) && (!t.forAgent || t.forAgent(chat.agentId)));
    const served = chat.only ? forChat : forChat.filter((t) => !t.callers || t.callers.includes("model"));
    const scriptOnly = chat.only ? [] : forChat.filter((t) => t.callers?.includes("tools") === true && !t.callers.includes("model"));
    const scripts = this.deps.scripts;
    const extraNamespaces = scripts?.extraNamespaces ? scripts.extraNamespaces(chat.agentId) : [];
    const hasScript = Boolean(scripts && (scriptOnly.length > 0 || extraNamespaces.length > 0) && (!chat.only || chat.only.has(ACP_SCRIPT_TOOL)));
    if (scripts && hasScript)
      server.registerTool(
        ACP_SCRIPT_TOOL,
        {
          description: scriptToolDescription(scriptOnly, extraNamespaces),
          inputSchema: schema({ type: "object", properties: { code: { type: "string" } }, required: ["code"] }),
          annotations: { readOnlyHint: true },
        },
        async (args, ctx): Promise<ServedResult> => {
          try {
            const signal = ctx.mcpReq.signal;
            const mode = await this.scriptMode(chat);
            const out = await runAcpScript(typeof args.code === "string" ? args.code : "", {
              sandbox: scripts.sandbox,
              tools: scriptOnly,
              run: (tool, toolArgs) => this.runAs(chat, tool, toolArgs, signal),
              ask: (input) => scripts.ask(chat.agentId, chat.conversationId, input, signal),
              strangerText: scripts.strangerText,
              extraNamespaces,
              unavailableNote: scripts.unavailableNote ? scripts.unavailableNote(chat.agentId) : null,
              mode,
              signal,
              timeoutMs: scripts.timeoutMs,
            });
            return { content: [{ type: "text", text: out.text }], ...(out.isError ? { isError: true } : {}) };
          } catch (e) {
            return failed(e);
          }
        },
      );
    for (const tool of served)
      server.registerTool(
        tool.name,
        { description: tool.description, inputSchema: schema(tool.parameters), annotations: { readOnlyHint: tool.kind === "read" } },
        async (args, ctx): Promise<ServedResult> => {
          try {
            const content = (await this.runAs(chat, tool, args, ctx.mcpReq.signal)).output ?? [];
            if (chat.only) {
              const key = chatKey(chat.agentId, chat.conversationId);
              this.called.set(key, [...(this.called.get(key) ?? []), tool.name]);
            }
            return { content };
          } catch (e) {
            return failed(e);
          }
        },
      );
    return server;
  }

  private async scriptMode(chat: ChatKey): Promise<PermissionMode> {
    const store = await this.deps.stores.get(chat.agentId);
    const conversation = await store.chat(chat.conversationId, this.deps.context);
    if (!conversation) return "standard";
    const info = await store.chatInfo(conversation.id, this.deps.context);
    if (info?.pending_switch?.mode_level) return info.pending_switch.mode_level;
    if (!info?.mode) return "standard";
    return effectivePermissionMode(info.mode, info.engine?.kind === "acp");
  }

  private async runAs(chat: ChatKey, tool: ChatTool, args: Record<string, unknown>, signal: AbortSignal): Promise<ChatToolResult> {
    const store = await this.deps.stores.get(chat.agentId);
    const conversation = await store.chat(chat.conversationId, this.deps.context);
    if (!conversation) throw new Error("this chat is no longer here");
    if (chat.acpAgentId) {
      const info = await store.chatInfo(conversation.id, this.deps.context);
      if (info?.engine?.kind !== "acp" || info.engine.agent !== chat.acpAgentId) {
        throw new Error("this harness is no longer active on this chat");
      }
    }
    const settings = await store.agentSettings(conversation.id, this.deps.context);
    const cwd = settings && "cwd" in settings && typeof settings.cwd === "string" ? settings.cwd : undefined;
    const call = {
      read: store.harness,
      conversationId: conversation.id,
      callId: randomUUID(),
      signal,
      output: () => {},
      ...(cwd === undefined ? {} : { cwd }),
    };
    return tool.run(args, call, this.deps.context);
  }
}

const chatKey = (agentId: string, conversationId: string) => `${agentId}\u0000${conversationId}`;
const slotKey = (agentId: string, conversationId: string, acpAgentId: string) => `${agentId}\u0000${conversationId}\u0000${acpAgentId}`;

const schema = (parameters: object) => fromJsonSchema<Record<string, unknown>>(parameters);

const failed = (e: unknown): ServedResult => ({ content: [{ type: "text", text: messageOf(e) }], isError: true });
