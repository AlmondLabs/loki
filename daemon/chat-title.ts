import type { Api, Model } from "@earendil-works/pi-ai";
import type { Models } from "@earendil-works/pi-ai/models";
import { contentText, ownText, stripHarnessMarkup } from "../core/harness.ts";

const MAX_TITLE_CHARS = 60;
const MAX_INPUT_CHARS = 1200;
const DEFAULT_TITLE_TIMEOUT_MS = 6_000;
const FAST_MODEL_RE = /(?:^|[-_/])(?:haiku|mini|nano|flash|lite|small|fast)(?:[-_./\d]|$)/i;
const TITLE_SYSTEM_PROMPT =
  "Write a concise 3 to 6 word title for this chat based on the user's first message. Use sentence case, plain words, no quotes, no markdown, no trailing period. Reply with only the title.";

export interface ChatTitleModelRef {
  provider: string;
  modelId: string;
}

export interface ChatTitleInput {
  text: string;
  preferredModel?: ChatTitleModelRef | null;
}

export interface ChatTitleDeps {
  models?: Models;
  complete?: (model: Model<Api>, userText: string, signal: AbortSignal) => Promise<string | null>;
  timeoutMs?: number;
  now?: () => number;
}

export function cleanTitleInput(text: string): string {
  return ownText(stripHarnessMarkup(text)).trim();
}

export function sanitizeChatTitle(raw: string): string | null {
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return null;

  let cleaned = firstLine
    .replace(/^[#>*\-•]+\s*/, "")
    .replace(/^title\s*:\s*/i, "")
    .replace(/\s+/g, " ")
    .replace(/[.!:;]+$/, "")
    .trim();
  cleaned = cleaned
    .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, "")
    .replace(/[.!:;]+$/, "")
    .trim();
  if (!cleaned) return null;
  if (cleaned.length <= MAX_TITLE_CHARS) return cleaned;

  const slice = cleaned.slice(0, MAX_TITLE_CHARS - 1);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(MAX_TITLE_CHARS / 2) ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}…`;
}

export function heuristicChatTitle(text: string): string | null {
  const clean = cleanTitleInput(text);
  if (!clean || clean.startsWith("/")) return null;

  let body = clean
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!body) return null;

  body = body.replace(/^(?:(?:hey|hi|hello|yo|ok|okay|so|um|uh|loki)[,\s]+)+/i, "");
  body = body
    .replace(/^(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|please\s+|help\s+me\s+(?:to\s+)?|i\s+(?:want|need)\s+(?:you\s+)?to\s+|let'?s\s+)+/i, "")
    .trim();
  if (!body) return null;

  const clauseMatch = /^(.+?)(?:\n|[.!?](?:\s|$))/.exec(body);
  const clause = clauseMatch && clauseMatch[1].trim().length >= 3 ? clauseMatch[1].trim() : body;
  const capitalized = clause.replace(/^[a-z]/, (ch) => ch.toUpperCase());
  return sanitizeChatTitle(capitalized);
}

const totalCost = (model: Model<Api>): number => model.cost.input + model.cost.output;

function cheapestBy(list: ReadonlyArray<Model<Api>>): Model<Api> | null {
  if (!list.length) return null;
  let best = list[0];
  for (let i = 1; i < list.length; i++) {
    if (totalCost(list[i]) < totalCost(best)) best = list[i];
  }
  return best;
}

function cheapestFast(list: ReadonlyArray<Model<Api>>): Model<Api> | null {
  return cheapestBy(list.filter((model) => FAST_MODEL_RE.test(model.id)));
}

export async function pickTitleModel(models: Models, preferredModel?: ChatTitleModelRef | null): Promise<Model<Api> | null> {
  const available = await models.getAvailable();
  if (!available.length) return null;
  if (preferredModel) {
    const sameProvider = available.filter((model) => model.provider === preferredModel.provider);
    if (sameProvider.length) {
      return cheapestFast(sameProvider) ?? sameProvider.find((model) => model.id === preferredModel.modelId) ?? cheapestBy(sameProvider);
    }
  }
  return cheapestFast(available) ?? cheapestBy(available);
}

async function completeTitle(models: Models, model: Model<Api>, userText: string, signal: AbortSignal, now: () => number = Date.now): Promise<string | null> {
  const reply = await models.completeSimple(
    model,
    {
      systemPrompt: TITLE_SYSTEM_PROMPT,
      messages: [{ role: "user", content: userText, timestamp: now() }],
    },
    { maxTokens: 32, signal },
  );
  return reply.stopReason === "error" ? null : contentText(reply.content);
}

export async function generateChatTitle(input: ChatTitleInput, deps: ChatTitleDeps): Promise<string | null> {
  const clean = cleanTitleInput(input.text);
  if (!clean || clean.startsWith("/")) return null;
  const snippet = clean.length > MAX_INPUT_CHARS ? clean.slice(0, MAX_INPUT_CHARS) : clean;

  if (deps.models) {
    const model = await pickTitleModel(deps.models, input.preferredModel).catch(() => null);
    if (model) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? DEFAULT_TITLE_TIMEOUT_MS);
      timer.unref();
      try {
        const raw = deps.complete
          ? await deps.complete(model, snippet, controller.signal)
          : await completeTitle(deps.models, model, snippet, controller.signal, deps.now);
        if (raw) {
          const titled = sanitizeChatTitle(raw);
          if (titled) return titled;
        }
      } catch {
        // Fall through to the local heuristic when the fast model call fails or times out.
      } finally {
        clearTimeout(timer);
      }
    }
  }

  return heuristicChatTitle(clean);
}
