import type { Context } from "@earendil-works/chord/context";
import type { Conversation } from "@earendil-works/pi-durable";
import { entrySteps, type ImageNamer } from "../core/attention/pi-steps.ts";
import { foldSteps } from "../core/attention/thread.ts";
import type { ChatState, PayloadOf, PendingSwitchView } from "../core/frames.ts";
import type { ChatHistory } from "./history-tools.ts";
import type { AgentStore, ChatEngine, PendingSwitch } from "./kernel/index.ts";

export interface EngineChat {
  agentId: string;
  conversationId: string;
  store: AgentStore;
  chat: Conversation;
  engine: ChatEngine | null;
}

export interface Delivery {
  outcome: Promise<{ status: "done" | "unanswered"; reason?: string }>;
}

export interface Engine {
  open(c: EngineChat, mode: string | null): Promise<ChatState>;
  busy(c: EngineChat): Promise<boolean>;
  send(c: EngineChat, p: PayloadOf<"chat_send">): Promise<void>;
  deliver(c: EngineChat, text: string, whenBusy: "steer" | "followUp"): Promise<Delivery | null>;
  abort(c: EngineChat): Promise<void>;
  folder(c: EngineChat, cwd: string): Promise<ChatState>;
  setModel(c: EngineChat, p: PayloadOf<"chat_model">, started: boolean): Promise<void>;
  leave(c: EngineChat): Promise<void>;
  command(c: EngineChat, p: PayloadOf<"chat_command">): Promise<{ success: boolean; output: string }>;
}

export interface SwitchCheck {
  busy: boolean;
  ineligible?: boolean;
}

export function engineSwitchRefused(current: ChatEngine | null, wanted: string | null, check: SwitchCheck): string | null {
  const moves = wanted !== null ? current?.agent !== wanted : current !== null;
  if (!moves) return null;
  if (check.ineligible) return "this chat cannot switch harnesses";
  if (check.busy) return "stop the turn or answer the prompt before switching harnesses";
  return null;
}

export function pendingSwitchView(ps: PendingSwitch | null | undefined): PendingSwitchView | null {
  return ps && !ps.divider_committed ? { from: ps.from_name, to: ps.to_name, at: ps.at } : null;
}

export async function priorThreadRowCount(p: {
  history?: ChatHistory;
  store: AgentStore;
  chat: Conversation;
  agentId: string;
  conversationId: string;
  context: Context;
  nameImage?: ImageNamer;
}): Promise<number> {
  if (p.history) {
    await p.history.ensureLoaded?.(p.conversationId, p.agentId);
    return p.history.thread(p.conversationId, p.agentId).length;
  }
  const entries = await p.store.entries(p.chat, p.context);
  return foldSteps(entries.flatMap((e) => entrySteps(e, p.nameImage))).length;
}

export function lokiSwitchReminder(fromName: string, priorCount: number): string {
  const range =
    priorCount > 0
      ? `All ${priorCount} earlier thread rows (#0 to #${priorCount - 1}) are stored in full and are not in your active context. Use \`codemode\` with \`tools.history_read({ from, to })\` (for example the last few rows) or \`tools.history_search({ query })\` if you need details from earlier in the conversation.`
      : "No earlier thread rows were recorded before this switch.";
  return `<system-reminder>\nThis conversation switched from ${fromName} to loki. ${range}\n</system-reminder>`;
}

export function acpSwitchReminder(fromName: string, toName: string, priorCount: number, withLokiTools: boolean): string {
  if (!withLokiTools) {
    return `<system-reminder>\nThis conversation switched from ${fromName} to ${toName}. Earlier turns of this conversation are not searchable by this harness because loki's HTTP MCP tools could not be attached. Ask the person if you need prior details.\n</system-reminder>`;
  }
  const range =
    priorCount > 0
      ? `All ${priorCount} earlier thread rows (#0 to #${priorCount - 1}) are stored in full and are not in your active context. Use \`mcp__loki__script\` with \`tools.history_read({ from, to })\` (for example the last few rows) or \`tools.history_search({ query })\` if you need details from earlier in the conversation.`
      : "No earlier thread rows were recorded before this switch.";
  return `<system-reminder>\nThis conversation switched from ${fromName} to ${toName}. ${range}\n</system-reminder>`;
}
