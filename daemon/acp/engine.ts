import type { Context } from "@earendil-works/chord/context";
import type { ChatEvent } from "../../core/attention/model.ts";
import type { ChatState, PayloadOf } from "../../core/frames.ts";
import type { Delivery, Engine, EngineChat } from "../engine.ts";
import type { ChatEngine } from "../kernel/index.ts";
import { acpHandle } from "./agents.ts";
import type { AcpChats } from "./chats.ts";

export class AcpEngine implements Engine {
  private readonly deps: {
    acp: AcpChats;
    context: Context;
    push: (agentId: string, conversationId: string, events: ChatEvent[]) => void;
  };

  constructor(deps: AcpEngine["deps"]) {
    this.deps = deps;
  }

  async open(c: EngineChat, mode: string | null): Promise<ChatState> {
    if (mode !== null) await this.deps.acp.setMode(c.agentId, c.conversationId, mode);
    return this.deps.acp.state(c.agentId, c.conversationId);
  }

  busy(c: EngineChat): Promise<boolean> {
    return Promise.resolve(this.deps.acp.busy(c.agentId, c.conversationId));
  }

  send(c: EngineChat, p: PayloadOf<"chat_send">): Promise<void> {
    this.deps.acp.send(p, engineOf(c));
    return Promise.resolve();
  }

  deliver(c: EngineChat, text: string): Promise<Delivery> {
    return Promise.resolve(this.deps.acp.deliver(c.agentId, c.conversationId, text, engineOf(c)));
  }

  abort(c: EngineChat): Promise<void> {
    this.deps.acp.abort(c.agentId, c.conversationId);
    return Promise.resolve();
  }

  async folder(c: EngineChat, cwd: string): Promise<ChatState> {
    const engine = engineOf(c);
    if (engine.session_id) {
      const page = await c.chat.entries({ order: "ascending" }, 50, undefined, this.deps.context);
      const started = page.items.some((e) => e.kind === "pi.user" || e.kind === "pi.assistant");
      if (started) throw new Error("this chat runs on an ACP agent in the folder it started in; start a new chat for another folder");
      await this.deps.acp.leave(c.agentId, c.conversationId);
      const cleared: ChatEngine = { ...engine, session_id: null };
      await c.store.updateChat(c.conversationId, { engine: cleared }, this.deps.context);
      await c.chat.configure({ cwd }, this.deps.context);
      this.deps.push(c.agentId, c.conversationId, [{ kind: "device", cwd }]);
      this.deps.acp.warm(c.agentId, c.conversationId, cleared);
      return this.deps.acp.state(c.agentId, c.conversationId);
    }
    await c.chat.configure({ cwd }, this.deps.context);
    this.deps.push(c.agentId, c.conversationId, [{ kind: "device", cwd }]);
    return this.deps.acp.state(c.agentId, c.conversationId);
  }

  async setModel(c: EngineChat, p: PayloadOf<"chat_model">, started: boolean): Promise<void> {
    const wanted = acpHandle(p.handle);
    if (!wanted) throw new Error(`not an ACP model: ${p.handle}`);
    const sameAgent = c.engine?.agent === wanted.agent;
    const next: ChatEngine = {
      kind: "acp",
      agent: wanted.agent,
      model: wanted.model,
      effort: p.reasoning_effort,
      session_id: sameAgent ? (c.engine?.session_id ?? null) : null,
      ...(sameAgent && c.engine?.cost_so_far !== undefined ? { cost_so_far: c.engine.cost_so_far } : {}),
    };
    if (sameAgent) await this.deps.acp.setModel(c.agentId, c.conversationId, wanted.model, p.reasoning_effort);
    await c.store.updateChat(c.conversationId, { engine: next }, this.deps.context);
    const view = this.deps.acp.view(next);
    this.deps.push(c.agentId, c.conversationId, [{ kind: "device", engine: view }]);
    if (!started) this.deps.acp.warm(c.agentId, c.conversationId, next);
  }

  async leave(c: EngineChat): Promise<void> {
    await this.deps.acp.leave(c.agentId, c.conversationId);
  }

  closeSession(agentId: string, conversationId: string, engine: ChatEngine): Promise<void> {
    return this.deps.acp.closeSession(agentId, conversationId, engine);
  }

  command(c: EngineChat, p: PayloadOf<"chat_command">): Promise<{ success: boolean; output: string }> {
    const typed = `/${p.command}${p.args?.trim() ? ` ${p.args.trim()}` : ""}`;
    this.deps.acp.deliver(c.agentId, c.conversationId, typed, engineOf(c));
    return Promise.resolve({ success: true, output: `sent ${typed} to the agent` });
  }
}

function engineOf(c: EngineChat): ChatEngine {
  if (!c.engine) throw new Error(`chat ${c.conversationId} does not run on an ACP agent`);
  return c.engine;
}
