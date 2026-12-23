import { useContext, useMemo, type ReactNode } from "react";
import { OpenChatDocument, OpenDocument, type DocumentTarget } from "./document-context";

export function ChatDocumentScope({
  agentId,
  conversationId,
  children,
}: {
  agentId: string | null | undefined;
  conversationId: string | null | undefined;
  children: ReactNode;
}) {
  const openChatDocument = useContext(OpenChatDocument);
  const openDocument = useMemo(
    () => (openChatDocument && agentId && conversationId ? (target: DocumentTarget) => openChatDocument(agentId, conversationId, target) : null),
    [openChatDocument, agentId, conversationId],
  );
  return <OpenDocument.Provider value={openDocument}>{children}</OpenDocument.Provider>;
}
