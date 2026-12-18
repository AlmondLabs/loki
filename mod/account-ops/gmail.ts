import { CID_SRC, cidOf, drawnBody } from "../../core/mail-pictures.ts";
import { htmlToText, tidyMail } from "../../core/mail-text.ts";
import type { AccountRecord } from "../accounts.ts";
import type { GmailClient, GmailMessage, GmailMessagePart } from "../gmail.ts";
import { foldReactions, reactionOf, type MailReactions } from "../mail-reactions.ts";
import { GoogleError } from "../google-auth.ts";
import { headerOf, replyAllOf, replySubject, replyTarget } from "../reply-addressing.ts";
import type { CardView } from "../slack-view.ts";
import { MAIL_HTML_MAX, type FlowRecord, type ReplyDestination, type ThreadMessage, type ThreadText } from "./thread.ts";

const decoded = (data: string): string => Buffer.from(data, "base64url").toString("utf8");

function partOf(part: GmailMessagePart | null, mimeType: string): GmailMessagePart | null {
  if (!part) return null;
  if (part.mimeType === mimeType && part.body.data && !part.filename) return part;
  for (const p of part.parts) {
    const found = partOf(p, mimeType);
    if (found) return found;
  }
  return null;
}

export const mailHeader = (m: GmailMessage, name: string): string => m.payload?.headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";

export interface MailPictures {
  keep: (key: string, read: () => Promise<{ data: Buffer; type: string }>) => Promise<string | null>;
  attachment: (messageId: string, attachmentId: string) => Promise<Buffer>;
  waited: () => Promise<void>;
}

interface PastedPicture {
  message_id: string;
  content_id: string;
  part: GmailMessagePart;
}

interface FileThumbnail {
  message_id: string;
  key: string;
  attachment_id: string;
  mime_type: string;
}

function shownCids(html: string): Set<string> {
  return new Set(
    [...html.matchAll(CID_SRC)].map((m) => {
      const ids: Array<string | undefined> = m.slice(2);
      return cidOf(ids.find((id) => id !== undefined) ?? "");
    }),
  );
}

function contentIdOf(part: GmailMessagePart): string {
  const value = part.headers.find((h) => h.name.toLowerCase() === "content-id")?.value.trim() ?? "";
  return /^<(.*)>$/.exec(value)?.[1] ?? value;
}

function pastedPictures(messageId: string, html: string, root: GmailMessagePart | null): PastedPicture[] {
  const shown = shownCids(drawnBody(html));
  const out: PastedPicture[] = [];
  const walk = (part: GmailMessagePart) => {
    const contentId = contentIdOf(part);
    if (part.mimeType.toLowerCase().startsWith("image/") && contentId && shown.has(contentId) && (part.body.attachmentId || part.body.data))
      out.push({ message_id: messageId, content_id: contentId, part });
    part.parts.forEach(walk);
  };
  if (root && shown.size) walk(root);
  return out;
}

async function namedPictures(
  accountId: string,
  wanted: PastedPicture[],
  fileThumbs: FileThumbnail[],
  pictures: MailPictures,
): Promise<{ inline: Map<PastedPicture, string>; files: Map<string, string> }> {
  const inline = new Map<PastedPicture, string>();
  const files = new Map<string, string>();
  const all = Promise.all([
    ...wanted.map(async (p) => {
      const { attachmentId, data } = p.part.body;
      const read = async () => ({
        data: attachmentId ? await pictures.attachment(p.message_id, attachmentId) : Buffer.from(data ?? "", "base64url"),
        type: p.part.mimeType,
      });
      const name = await pictures.keep(`gmail:${accountId}:${p.message_id}:${p.content_id}`, read).catch(() => null);
      if (name) inline.set(p, name);
    }),
    ...fileThumbs.map(async (f) => {
      const read = async () => ({
        data: await pictures.attachment(f.message_id, f.attachment_id),
        type: f.mime_type,
      });
      const name = await pictures.keep(f.key, read).catch(() => null);
      if (name) files.set(f.key, name);
    }),
  ]);
  await Promise.race([all, pictures.waited()]);
  return { inline: new Map(inline), files: new Map(files) };
}

export type GmailThreadReads = Pick<GmailClient, "getThread"> & Partial<Pick<GmailClient, "sendAsAddresses">>;

const MAIL_THUMB_MAX_BYTES = 5 * 1024 * 1024;
const MAIL_THUMB_BOX = { width: 360, height: 240 };

export async function gmailThread(
  client: GmailThreadReads,
  accountId: string,
  threadId: string,
  pictures?: MailPictures,
  reactions?: Pick<MailReactions, "saw">,
): Promise<{ subject: string; messages: ThreadMessage[] }> {
  const [thread, aliases] = await Promise.all([client.getThread(threadId, "full"), client.sendAsAddresses?.().catch(() => []) ?? []]);
  const own = accountId.startsWith("gmail:") ? accountId.slice("gmail:".length) : "";
  const ownAddresses = [...new Set([own, ...aliases].map((a) => a.trim().toLowerCase()).filter(Boolean))];
  const opening = thread.messages.at(0);
  const folded = foldReactions(thread.messages, (m) => (reactions ? reactions.saw(m) : reactionOf(m)), ownAddresses);
  const read = folded.mails.map((m) => {
    const { text, html } = mailParts(m);
    const droppedForSize = html !== null && html.length > MAIL_HTML_MAX;
    const kept = droppedForSize ? null : html;
    const wanted = pictures && kept !== null ? pastedPictures(m.id, kept, m.payload) : [];
    const attachments = mailAttachments(m);
    const wantedInlineIds = new Set(wanted.map((p) => p.part.body.attachmentId).filter(Boolean));
    const fileThumbs: FileThumbnail[] =
      pictures && !droppedForSize
        ? attachments
            .filter(
              (f) => !wantedInlineIds.has(f.attachmentId) && !f.contentId && f.mimeType.toLowerCase().startsWith("image/") && f.size <= MAIL_THUMB_MAX_BYTES,
            )
            .slice(0, 8)
            .map((f) => ({
              message_id: m.id,
              key: `gmail:${accountId}:${m.id}:att:${f.partId || f.attachmentId}`,
              attachment_id: f.attachmentId,
              mime_type: f.mimeType,
            }))
        : [];
    return { m, text, html: kept, wanted, attachments, fileThumbs };
  });
  const named = pictures
    ? await namedPictures(
        accountId,
        read.flatMap((r) => r.wanted),
        read.flatMap((r) => r.fileThumbs),
        pictures,
      )
    : { inline: new Map<PastedPicture, string>(), files: new Map<string, string>() };
  const messages = read.map(({ m, text, html, wanted, attachments }): ThreadMessage => {
    const from = mailHeader(m, "from");
    const at = Number(m.internalDate);
    const to = mailHeader(m, "to");
    const cc = mailHeader(m, "cc");
    const shown = wanted.flatMap((p) => {
      const name = named.inline.get(p);
      return name ? [{ picture: p, name }] : [];
    });
    const shownAttachments = new Set(shown.map((s) => s.picture.part.body.attachmentId));
    const files = attachments
      .filter((f) => !shownAttachments.has(f.attachmentId))
      .map((f) => {
        const previewName = named.files.get(`gmail:${accountId}:${m.id}:att:${f.partId || f.attachmentId}`);
        return {
          name: f.filename,
          size: f.size,
          id: f.attachmentId,
          ...(f.partId ? { part: f.partId } : {}),
          ...(f.mimeType ? { mime_type: f.mimeType } : {}),
          ...(previewName ? { preview: { name: previewName, ...MAIL_THUMB_BOX } } : {}),
        };
      });
    const inlineImages = Object.fromEntries(shown.map((s) => [s.picture.content_id, s.name]));
    const reacted = folded.of.get(m.id);
    return {
      sender: from || "someone",
      id: m.id,
      mine: ownAddresses.includes(addressOf(from)),
      at: Number.isFinite(at) && at > 0 ? new Date(at).toISOString() : "",
      text,
      ...(html !== null ? { html } : {}),
      ...(shown.length ? { inline_images: inlineImages } : {}),
      ...(to ? { to } : {}),
      ...(cc ? { cc } : {}),
      ...(files.length ? { files } : {}),
      ...(reacted?.reactions.length ? { reactions: reacted.reactions } : {}),
      ...(reacted?.reactable ? { reactable: true as const } : {}),
    };
  });
  return { subject: opening ? mailHeader(opening, "subject") : "", messages };
}

const PICTURE_WAIT_MS = 5_000;

const pictureWait = (): Promise<void> => new Promise((done) => setTimeout(done, PICTURE_WAIT_MS).unref());

export function gmailCardView(
  client: (accountId: string) => GmailThreadReads & Pick<GmailClient, "attachment">,
  keep: MailPictures["keep"],
  reactions?: (accountId: string) => Pick<MailReactions, "saw">,
  waited: MailPictures["waited"] = pictureWait,
): CardView<null> {
  return async (accountId, threadId) => {
    const gmail = client(accountId);
    const pictures = { keep, waited, attachment: (messageId: string, attachmentId: string) => gmail.attachment(messageId, attachmentId) };
    return { messages: (await gmailThread(gmail, accountId, threadId, pictures, reactions?.(accountId))).messages, window: null };
  };
}

export function gmailThreadText(client: (accountId: string) => GmailThreadReads, reactions?: (accountId: string) => Pick<MailReactions, "saw">): ThreadText {
  return async (accountId, threadId) => (await gmailThread(client(accountId), accountId, threadId, undefined, reactions?.(accountId))).messages;
}

export function mailParts(m: GmailMessage): { text: string; html: string | null } {
  const plain = partOf(m.payload, "text/plain")?.body.data;
  const html = partOf(m.payload, "text/html")?.body.data;
  const markup = html ? decoded(html) : null;
  return { text: plain ? tidyMail(decoded(plain)) : markup !== null ? htmlToText(markup) : tidyMail(m.snippet), html: markup };
}

export interface GmailAttachmentMeta {
  filename: string;
  mimeType: string;
  attachmentId: string;
  size: number;
  partId?: string;
  contentId?: string;
}

export function mailAttachments(m: GmailMessage): GmailAttachmentMeta[] {
  const out: GmailAttachmentMeta[] = [];
  const walk = (part: GmailMessagePart | null) => {
    if (!part) return;
    if (part.filename && part.body.attachmentId) {
      const cid = contentIdOf(part);
      out.push({
        filename: part.filename,
        mimeType: part.mimeType,
        attachmentId: part.body.attachmentId,
        size: part.body.size,
        ...(part.partId ? { partId: part.partId } : {}),
        ...(cid ? { contentId: cid } : {}),
      });
    }
    part.parts.forEach(walk);
  };
  walk(m.payload);
  return out;
}

export async function readGmailAttachment(
  client: Pick<GmailClient, "getMessage" | "attachment">,
  messageId: string,
  attachmentId: string,
  partId?: string | null,
  fallbackName?: string | null,
): Promise<{ data: Buffer; name: string; mimeType: string }> {
  const message = await client.getMessage(messageId);
  const files = mailAttachments(message);
  const matched =
    files.find((f) => partId && f.partId === partId) ?? files.find((f) => f.attachmentId === attachmentId) ?? (files.length === 1 ? files[0] : undefined);
  const targetId = matched?.attachmentId ?? attachmentId;
  let data: Buffer;
  try {
    data = await client.attachment(messageId, targetId);
  } catch (err) {
    if (err instanceof GoogleError && (err.status === 400 || err.status === 404) && targetId !== attachmentId) {
      data = await client.attachment(messageId, attachmentId);
    } else if (err instanceof GoogleError && (err.status === 400 || err.status === 404) && partId) {
      const fresh = await client.getMessage(messageId);
      const retry = mailAttachments(fresh).find((f) => f.partId === partId);
      if (!retry) throw err;
      data = await client.attachment(messageId, retry.attachmentId);
    } else {
      throw err;
    }
  }
  return {
    data,
    name: matched?.filename || fallbackName?.trim() || "attachment",
    mimeType: matched?.mimeType || "application/octet-stream",
  };
}

function addressOf(from: string): string {
  const angled = /<([^>]+)>/.exec(from)?.[1] ?? from;
  return angled.trim().toLowerCase();
}

export type ReplyGmailReads = Pick<GmailClient, "getThread" | "sendAsAddresses">;

export async function gmailReplyDestination(
  account: AccountRecord,
  client: ReplyGmailReads,
  reference: string,
  flow: FlowRecord,
  reactions?: Pick<MailReactions, "of">,
): Promise<ReplyDestination> {
  const threadId = reference.trim();
  const thread = await client.getThread(threadId, "metadata").catch((err: unknown) => {
    if (err instanceof GoogleError && (err.status === 404 || err.status === 400)) throw new Error(`there is no thread ${threadId} in ${account.address}`);
    throw err;
  });
  const record = flow(account.account_id, threadId);
  const newest = await replyTarget(thread.messages, (m) => reactions?.of(m) ?? null);
  const own = [account.address, ...(await client.sendAsAddresses().catch(() => []))];
  return {
    thread_id: threadId,
    subject: replySubject(headerOf(newest, "Subject") || record?.subject_or_first_line || ""),
    ...replyAllOf(newest, own),
    place: null,
    in_flow: record !== null,
    shared_outside: false,
    heard_by: null,
  };
}
