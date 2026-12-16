import { createContext } from "react";

export interface OutsideAttachmentPick {
  attachment_id: string;
  message_id?: string | null;
  part?: string | null;
  name: string;
  mime_type?: string | null;
  size?: number | null;
  link?: string | null;
}

export const OpenOutsideAttachment = createContext<((pick: OutsideAttachmentPick) => void) | null>(null);
