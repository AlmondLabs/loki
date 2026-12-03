import { createContext } from "react";
import type { Replies } from "../../../core/frames.ts";

export interface DocumentTarget {
  path: string;
  anchor?: string | null;
  label?: string | null;
}

export type ChatFileResult = { ok: true; file: Replies["chat_file"] } | { ok: false; error: string };

export const OpenDocument = createContext<((target: DocumentTarget) => void) | null>(null);
export const OpenChatDocument = createContext<((agentId: string, conversationId: string, target: DocumentTarget) => void) | null>(null);
