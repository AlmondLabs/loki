import type { Scope } from "../../core/chat-scope.ts";
import type { PayloadOf, PushFrame, ReplyOf, RequestName, SendName } from "../../core/frames.ts";
import type { Client } from "../server.ts";
import { messageOf } from "../../core/errors.ts";

export interface FrameContext {
  client: Client;
  push(frame: PushFrame): void;
  broadcast(frame: PushFrame, scope?: Scope): void;
}

export type Outcome<R> = { ok: true; reply: R; afterReply?: () => void } | { ok: false; message: string };
export const reply = <R>(r: R): Outcome<R> => ({ ok: true, reply: r });
export const fail = (message: string): { ok: false; message: string } => ({ ok: false, message });
export const errorMessage = (err: unknown): string => messageOf(err);

export async function trying<R>(work: () => R | Promise<R>): Promise<Outcome<R>> {
  try {
    return reply(await work());
  } catch (err) {
    return fail(errorMessage(err));
  }
}

export const guard = <D, R>(dep: D | undefined, off: string, work: (d: D) => Maybe<R>): Maybe<Outcome<R>> => (dep ? trying(() => work(dep)) : fail(off));

export function unavailable(names: readonly RequestName[], message: string): FrameHandlers {
  const off = () => fail(message);
  return Object.fromEntries(names.map((n) => [n, off]));
}

type Maybe<T> = T | Promise<T>;
export type RequestHandler<N extends RequestName> = (payload: PayloadOf<N>, ctx: FrameContext) => Maybe<Outcome<ReplyOf<N>>>;
export type SendHandler<N extends SendName> = (payload: PayloadOf<N>, ctx: FrameContext) => Maybe<void>;

export type FrameHandlers = { [N in RequestName]?: RequestHandler<N> } & { [N in SendName]?: SendHandler<N> };
