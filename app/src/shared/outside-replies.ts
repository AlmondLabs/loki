import { useCallback, useSyncExternalStore } from "react";
import { createKeyedListeners } from "../../../core/listeners.ts";

export function createOutsideReplies() {
  const store = new Map<string, string>();
  const listeners = createKeyedListeners();
  return {
    get: (id: string): string => store.get(id) ?? "",
    set(id: string, text: string) {
      if ((store.get(id) ?? "") === text) return;
      if (text) store.set(id, text);
      else store.delete(id);
      listeners.emit(id);
    },
    subscribe: listeners.subscribe,
    size: (): number => store.size,
  };
}

export type OutsideReplies = ReturnType<typeof createOutsideReplies>;

export const outsideReplies = createOutsideReplies();

export function useOutsideReply(id: string | null, store: OutsideReplies = outsideReplies): [string, (text: string) => void] {
  const read = () => (id ? store.get(id) : "");
  const text = useSyncExternalStore(
    useCallback((fn: () => void) => (id ? store.subscribe(id, fn) : () => {}), [id, store]),
    read,
    read,
  );
  const set = useCallback((t: string) => id && store.set(id, t), [id, store]);
  return [text, set];
}
