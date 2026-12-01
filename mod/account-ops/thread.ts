import type { OutsideMessage, ReplyHeardBy } from "../../core/frame-types.ts";

export type ThreadMessage = Omit<OutsideMessage, "id" | "mine"> & { id?: string; mine?: boolean };

export const MAIL_HTML_MAX = 512 * 1024;

export type ThreadText = (accountId: string, threadId: string) => Promise<ThreadMessage[]>;

export interface ReplyDestination {
  thread_id: string;
  subject: string;
  to: string[];
  cc: string[];
  place: string | null;
  in_flow: boolean;
  shared_outside: boolean;
  heard_by: ReplyHeardBy | null;
}

export type FlowRecord = (accountId: string, threadId: string) => { sender: string; subject_or_first_line: string } | null;
