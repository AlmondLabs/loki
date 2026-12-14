import type * as acp from "@agentclientprotocol/sdk/unstable";

export interface FormOption {
  label: string;
  description?: string;
}

export interface FormQuestion {
  question: string;
  header?: string;
  options: FormOption[];
  multi_select?: boolean;
  required?: boolean;
  allow_other?: boolean;
}

export interface FormField {
  key: string;
  question: string;
  kind: "string" | "boolean" | "number" | "integer" | "array";
  required?: boolean;
  labelToValue?: Map<string, string>;
  otherKey?: string;
  optionLabels?: Set<string>;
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

type SchemaProperty = NonNullable<acp.ElicitationSchema["properties"]>[string];

function pairedOtherKey(parentKey: string, nextEntry: [string, SchemaProperty] | undefined, requiredSet: Set<string> | null): string | undefined {
  if (!nextEntry || !requiredSet) return undefined;
  const [nextKey, nextProp] = nextEntry;
  if (requiredSet.has(nextKey) || nextProp.type !== "string") return undefined;
  if ("enum" in nextProp || "oneOf" in nextProp) return undefined;
  if (nextKey === `${parentKey}_other`) return nextKey;
  const title = typeof nextProp.title === "string" ? nextProp.title.trim().toLowerCase() : "";
  const desc = typeof nextProp.description === "string" ? nextProp.description.trim().toLowerCase() : "";
  if (nextKey.toLowerCase().endsWith("_other") && (title.startsWith("other") || desc.startsWith("other"))) return nextKey;
  if ((title === "other" || desc === "other") && nextKey.startsWith(parentKey)) return nextKey;
  return undefined;
}

export function formElicitationToQuestions(req: {
  message: string;
  requestedSchema?: acp.ElicitationSchema | null;
}): { input: { questions: FormQuestion[] }; fields: FormField[] } | null {
  const entries = Object.entries(req.requestedSchema?.properties ?? {});
  if (!entries.length) return null;
  const single = entries.length === 1;
  const msg = req.message.trim();
  const rawRequired = req.requestedSchema && "required" in req.requestedSchema ? req.requestedSchema.required : undefined;
  const requiredSet = Array.isArray(rawRequired) ? new Set(rawRequired.filter((v): v is string => typeof v === "string")) : null;
  const seen = new Set<string>();
  const questions: FormQuestion[] = [];
  const fields: FormField[] = [];

  for (let i = 0; i < entries.length; i++) {
    const [key, prop] = entries[i];
    const title = typeof prop.title === "string" ? prop.title.trim() : "";
    const desc = typeof prop.description === "string" ? prop.description.trim() : "";
    const base = title || (single ? msg || desc || key : desc || key);
    const question = seen.has(base) ? `${base} (${key})` : base;
    seen.add(question);
    const isRequired = requiredSet ? requiredSet.has(key) : true;
    const reqQuestion = isRequired ? {} : { required: false };
    const reqField = requiredSet ? { required: isRequired } : {};

    if (prop.type === "boolean") {
      questions.push({ question, options: [{ label: "Yes" }, { label: "No" }], allow_other: false, ...reqQuestion });
      fields.push({ key, question, kind: "boolean", ...reqField });
      continue;
    }

    if (prop.type === "array") {
      const items = "items" in prop && prop.items && typeof prop.items === "object" ? (prop.items as { enum?: unknown; anyOf?: unknown }) : null;
      const titled = enumOptions(items?.anyOf);
      const options = titled.options.length ? titled.options : stringListOptions(items?.enum);
      const otherKey = options.length > 0 ? pairedOtherKey(key, entries[i + 1], requiredSet) : undefined;
      if (otherKey) i++;
      questions.push({ question, options, multi_select: true, ...reqQuestion });
      fields.push({
        key,
        question,
        kind: "array",
        ...reqField,
        ...(titled.labelToValue.size ? { labelToValue: titled.labelToValue } : {}),
        ...(otherKey ? { otherKey, optionLabels: new Set(options.map((o) => o.label)) } : {}),
      });
      continue;
    }

    if (prop.type === "integer" || prop.type === "number") {
      questions.push({ question, options: [], ...reqQuestion });
      fields.push({ key, question, kind: prop.type, ...reqField });
      continue;
    }

    const oneOf = "oneOf" in prop ? enumOptions(prop.oneOf) : { options: [], labelToValue: new Map<string, string>() };
    const options = oneOf.options.length ? oneOf.options : "enum" in prop ? stringListOptions(prop.enum) : [];
    const otherKey = options.length > 0 ? pairedOtherKey(key, entries[i + 1], requiredSet) : undefined;
    if (otherKey) i++;
    questions.push({ question, options, ...reqQuestion });
    fields.push({
      key,
      question,
      kind: "string",
      ...reqField,
      ...(oneOf.labelToValue.size ? { labelToValue: oneOf.labelToValue } : {}),
      ...(otherKey ? { otherKey, optionLabels: new Set(options.map((o) => o.label)) } : {}),
    });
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
      if (rawList === undefined && raw === undefined && field.required === false) continue;
      const picked = Array.isArray(rawList)
        ? rawList.filter((v): v is string => typeof v === "string")
        : typeof raw === "string" && raw.trim()
          ? raw
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      if (field.otherKey && field.optionLabels) {
        const known: string[] = [];
        const custom: string[] = [];
        for (const item of picked) {
          if (field.optionLabels.has(item)) known.push(field.labelToValue?.get(item) ?? item);
          else custom.push(item);
        }
        const otherVal = custom.join(", ").trim();
        if (known.length > 0 || !otherVal) content[field.key] = known;
        if (otherVal) content[field.otherKey] = otherVal;
      } else {
        content[field.key] = picked.map((label) => field.labelToValue?.get(label) ?? label);
      }
      continue;
    }

    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) {
      if (field.required !== false && !field.otherKey) content[field.key] = raw;
      continue;
    }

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

    if (field.otherKey) {
      if (field.optionLabels?.has(raw) || field.optionLabels?.has(trimmed)) {
        content[field.key] = field.labelToValue?.get(raw) ?? field.labelToValue?.get(trimmed) ?? raw;
      } else {
        content[field.otherKey] = trimmed;
        if (field.required === true && field.optionLabels) {
          const otherOpt = [...field.optionLabels].find((l) => l.trim().toLowerCase() === "other");
          if (otherOpt) content[field.key] = field.labelToValue?.get(otherOpt) ?? otherOpt;
        }
      }
      continue;
    }

    content[field.key] = field.labelToValue?.get(raw) ?? field.labelToValue?.get(trimmed) ?? raw;
  }

  return content;
}
