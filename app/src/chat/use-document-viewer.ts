import { useCallback, useState } from "react";
import type { DocumentTarget } from "./document-context";

export interface DocumentViewerState {
  agentId: string;
  conversationId: string;
  stack: DocumentTarget[];
  index: number;
}

export function useDocumentViewer() {
  const [state, setState] = useState<DocumentViewerState | null>(null);

  const openDocument = useCallback((agentId: string, conversationId: string, target: DocumentTarget) => {
    setState({ agentId, conversationId, stack: [target], index: 0 });
  }, []);

  const navigate = useCallback((target: DocumentTarget) => {
    setState((prev) => {
      if (!prev) return prev;
      const nextStack = [...prev.stack.slice(0, prev.index + 1), target];
      return { ...prev, stack: nextStack, index: nextStack.length - 1 };
    });
  }, []);

  const back = useCallback(() => {
    setState((prev) => (prev && prev.index > 0 ? { ...prev, index: prev.index - 1 } : prev));
  }, []);

  const forward = useCallback(() => {
    setState((prev) => (prev && prev.index < prev.stack.length - 1 ? { ...prev, index: prev.index + 1 } : prev));
  }, []);

  const close = useCallback(() => setState(null), []);

  const current = state ? (state.stack[state.index] ?? null) : null;
  const canBack = state ? state.index > 0 : false;
  const canForward = state ? state.index < state.stack.length - 1 : false;

  return { state, current, canBack, canForward, openDocument, navigate, back, forward, close };
}
