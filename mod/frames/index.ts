import type { Scope } from "../../core/chat-scope.ts";
import type { PushFrame } from "../../core/frames.ts";
import { accountFrames, type AccountsDeps } from "./accounts.ts";
import { chatFrames, type ChatDeps } from "./chat.ts";
import type { FrameHandlers } from "./context.ts";
import { goalsFrames, type GoalsDeps } from "./goals.ts";
import { learnFrames, type LearnDeps } from "./learn.ts";
import {
  agentsFrames,
  chatMetaFrame,
  chatsFrames,
  daemonFrames,
  foldersFrames,
  historyFrames,
  lanFrames,
  linkFrames,
  mcpServerFrames,
  replyFrames,
  seenFrame,
  seenFrames,
  suggestionFrames,
  usageFrames,
  type AgentsDeps,
  type ChatsDeps,
  type DaemonDeps,
  type FoldersDeps,
  type HistoryDeps,
  type LanDeps,
  type LinkDeps,
  type McpServerDeps,
  type ReplyDeps,
  type SeenDeps,
  type SuggestionDeps,
  type UsageDeps,
} from "./misc.ts";
import { peersFrames, type PeersDeps } from "./peers.ts";

export { chatMetaFrame, seenChatFrame, seenFrame, sortChats, type RestartAnswer } from "./misc.ts";

export type ModuleDeps = ChatsDeps &
  SeenDeps &
  HistoryDeps &
  FoldersDeps &
  LearnDeps &
  GoalsDeps &
  AgentsDeps &
  LanDeps &
  PeersDeps &
  ChatDeps &
  SuggestionDeps &
  ReplyDeps &
  LinkDeps &
  UsageDeps &
  AccountsDeps &
  McpServerDeps &
  DaemonDeps;

export function frameModules(deps: ModuleDeps): FrameHandlers[] {
  return [
    chatsFrames(deps),
    seenFrames(deps),
    historyFrames(deps),
    foldersFrames(deps),
    learnFrames(deps),
    goalsFrames(deps),
    agentsFrames(deps),
    lanFrames(deps),
    peersFrames(deps),
    chatFrames(deps),
    suggestionFrames(deps),
    replyFrames(deps),
    linkFrames(deps),
    usageFrames(deps),
    accountFrames(deps),
    mcpServerFrames(deps),
    daemonFrames(deps),
  ];
}

export function welcomeFrames(deps: ModuleDeps): (scope: Scope) => PushFrame[] {
  return (scope) => [
    chatMetaFrame(deps, scope),
    ...(deps.listChats ? [{ type: "chats" as const, chats: deps.listChats() }] : []),
    ...(deps.seen ? [seenFrame(deps)] : []),
    ...(deps.recentModels ? [{ type: "models_recent" as const, recent: deps.recentModels.read() }] : []),
    ...(deps.usualModels ? [{ type: "models_usual" as const, usual: deps.usualModels.read() }] : []),
    ...(deps.peers ? [{ type: "peers" as const, ...deps.peers.view() }] : []),
    ...(deps.daemon?.restartDue() ? [{ type: "restart_due" as const, file: deps.daemon.restartDue() }] : []),
  ];
}
