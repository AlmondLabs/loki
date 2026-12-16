import { useContext } from "react";
import type { MailFile, OutsideMessage } from "../../../core/frame-types.ts";
import { headerPeople } from "../../../core/mail-header.ts";
import { Chip } from "../components";
import { chatImageUrl } from "./env";
import { OpenOutsideAttachment } from "./outside-attachment-context";
import { previewSize } from "./slack-thread";

export const MAIL_INDENT = 36;

export function senderName(sender: string): string {
  const name = sender
    .replace(/<[^>]*>/g, "")
    .replace(/^"|"$/g, "")
    .replace(/"/g, "")
    .trim();
  return name || sender.replace(/[<>]/g, "").trim() || "someone";
}

export function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .find((l) => l.trim() !== "")
      ?.trim() ?? ""
  );
}

export function snippet(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function addressIn(sender: string): string {
  return headerPeople(sender).at(0)?.address ?? "";
}

function said(list: ReadonlyArray<{ name: string; address: string }>, own: ReadonlySet<string>): string {
  const names = list.map((p) => (own.has(p.address) ? "you" : p.name || p.address));
  if (names.length <= 2) return names.join(", ");
  const more = names.length - 2;
  return `${names.slice(0, 2).join(", ")} and ${more} ${more === 1 ? "other" : "others"}`;
}

export function sentToLine(m: Pick<OutsideMessage, "to" | "cc">, own: readonly string[]): string {
  const mine = new Set(own.map((a) => a.toLowerCase()));
  const to = headerPeople(m.to ?? "");
  const cc = headerPeople(m.cc ?? "");
  return [to.length ? `to ${said(to, mine)}` : "", cc.length ? `cc ${said(cc, mine)}` : ""].filter(Boolean).join(", ");
}

export function mailWhen(at: string, now: Date): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  if (d.toDateString() === now.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const day = `${d.getDate()} ${d.toLocaleString("en-GB", { month: "short" })}`;
  return d.getFullYear() === now.getFullYear() ? day : `${day} ${d.getFullYear()}`;
}

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export function MailFiles({ files, messageId }: { files: readonly MailFile[]; messageId?: string }) {
  const openAttachment = useContext(OpenOutsideAttachment);
  const seen = new Map<string, number>();
  const keyed = files.map((f) => {
    const n = seen.get(f.name) ?? 0;
    seen.set(f.name, n + 1);
    return { f, key: `${f.name}#${n}` };
  });
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {keyed.map(({ f, key }) => {
        const canOpen = Boolean(openAttachment && f.id);
        const onOpen = () => {
          if (!openAttachment || !f.id) return;
          openAttachment({
            attachment_id: f.id,
            message_id: messageId ?? null,
            part: f.part ?? null,
            name: f.name,
            mime_type: f.mime_type ?? null,
            size: f.size,
          });
        };
        if (f.preview && canOpen) {
          return (
            <figure key={key} className="m-0 flex max-w-full flex-col gap-0.5">
              <button type="button" className="max-w-full cursor-pointer self-start border-0 bg-transparent p-0" title={`Open ${f.name}`} onClick={onOpen}>
                <img
                  src={chatImageUrl(f.preview.name)}
                  alt={f.name}
                  loading="lazy"
                  className="block h-auto max-w-full rounded-lg border border-loki-border bg-loki-well"
                  {...previewSize(f.preview)}
                />
              </button>
              <figcaption className="text-xs text-loki-muted">
                {f.name} · {fileSize(f.size)}
              </figcaption>
            </figure>
          );
        }
        if (canOpen) {
          return (
            <Chip key={key} title={`Open ${f.name}, ${fileSize(f.size)}`} onClick={onOpen}>
              {f.name} <span className="text-loki-muted">{fileSize(f.size)}</span>
            </Chip>
          );
        }
        return (
          <Chip key={key} static title={`${f.name}, ${fileSize(f.size)}: open it from Gmail`}>
            {f.name} <span style={{ color: "var(--loki-muted)" }}>{fileSize(f.size)}</span>
          </Chip>
        );
      })}
    </div>
  );
}
