import type * as acp from "@agentclientprotocol/sdk";

export interface FormOption {
  label: string;
  description?: string;
}

export interface FormQuestion {
  question: string;
  options: FormOption[];
  multi_select?: boolean;
}

export interface FormField {
  key: string;
  question: string;
  kind: "string" | "boolean" | "number" | "integer" | "array";
  labelToValue?: Map<string, string>;
}

function enumOptions(raw: unknown): { options: FormOption[]; labelToValue: Map<string, string> } {
  const options: FormOption[] = [];
  const labelToValue = new Map<string, string>();
  if (!Array.isArray(raw)) return { options, labelToValue };
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as { const?: unknown; title?: unknown; description?: unknown };
    if (typeof item.const !== "string") continue;
    const label = typeof item.title === "string" && item.title.trim() ? item.title.trim() : item.const;
    if (!label) continue;
    const description = typeof item.description === "string" && item.description.trim() ? item.description.trim() : undefined;
    options.push({ label, ...(description ? { description } : {}) });
    labelToValue.set(label, item.const);
  }
  return { options, labelToValue };
}

function stringListOptions(raw: unknown): FormOption[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((label) => ({ label }));
}

export function formElicitationToQuestions(req: {
  message: string;
  requestedSchema?: acp.ElicitationSchema | null;
}): { input: { questions: FormQuestion[] }; fields: FormField[] } | null {
  const entries = Object.entries(req.requestedSchema?.properties ?? {});
  if (!entries.length) return null;
  const single = entries.length === 1;
  const msg = req.message.trim();
  const seen = new Set<string>();
  const questions: FormQuestion[] = [];
  const fields: FormField[] = [];

  for (const [key, prop] of entries) {
    const title = typeof prop.title === "string" ? prop.title.trim() : "";
    const desc = typeof prop.description === "string" ? prop.description.trim() : "";
    const base = title || (single ? msg || desc || key : desc || key);
    const question = seen.has(base) ? `${base} (${key})` : base;
    seen.add(question);

    if (prop.type === "boolean") {
      questions.push({ question, options: [{ label: "Yes" }, { label: "No" }] });
      fields.push({ key, question, kind: "boolean" });
      continue;
    }

    if (prop.type === "array") {
      const items = "items" in prop && prop.items && typeof prop.items === "object" ? (prop.items as { enum?: unknown; anyOf?: unknown }) : null;
      const titled = enumOptions(items?.anyOf);
      const options = titled.options.length ? titled.options : stringListOptions(items?.enum);
      questions.push({ question, options, multi_select: true });
      fields.push({ key, question, kind: "array", ...(titled.labelToValue.size ? { labelToValue: titled.labelToValue } : {}) });
      continue;
    }

    if (prop.type === "integer" || prop.type === "number") {
      questions.push({ question, options: [] });
      fields.push({ key, question, kind: prop.type });
      continue;
    }

    const oneOf = "oneOf" in prop ? enumOptions(prop.oneOf) : { options: [], labelToValue: new Map<string, string>() };
    const options = oneOf.options.length ? oneOf.options : "enum" in prop ? stringListOptions(prop.enum) : [];
    questions.push({ question, options });
    fields.push({ key, question, kind: "string", ...(oneOf.labelToValue.size ? { labelToValue: oneOf.labelToValue } : {}) });
  }

  return { input: { questions }, fields };
}

export function decodeFormElicitationAnswers(fields: readonly FormField[], updatedInput: Record<string, unknown>): Record<string, acp.ElicitationContentValue> {
  const answers = (updatedInput.answers as Record<string, unknown> | undefined) ?? {};
  const lists = (updatedInput.answer_lists as Record<string, unknown> | undefined) ?? {};
  const content: Record<string, acp.ElicitationContentValue> = {};

  for (const field of fields) {
    const rawList = lists[field.question];
    const raw = answers[field.question];

    if (field.kind === "array") {
      const picked = Array.isArray(rawList)
        ? rawList.filter((v): v is string => typeof v === "string")
        : typeof raw === "string" && raw.trim()
          ? raw
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      content[field.key] = picked.map((label) => field.labelToValue?.get(label) ?? label);
      continue;
    }

    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();

    if (field.kind === "boolean") {
      const lower = trimmed.toLowerCase();
      content[field.key] = lower === "yes" || lower === "true" || lower === "1";
      continue;
    }

    if (field.kind === "integer" || field.kind === "number") {
      const num = Number(trimmed);
      if (trimmed && Number.isFinite(num)) {
        content[field.key] = field.kind === "integer" ? Math.trunc(num) : num;
      } else {
        content[field.key] = raw;
      }
      continue;
    }

    content[field.key] = field.labelToValue?.get(raw) ?? field.labelToValue?.get(trimmed) ?? raw;
  }

  return content;
}
