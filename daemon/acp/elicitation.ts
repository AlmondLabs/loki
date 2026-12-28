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
  otherOptionValue?: string;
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

function isPlainStringProperty(prop: SchemaProperty): boolean {
  return prop.type === "string" && !("enum" in prop) && !("oneOf" in prop);
}

function findPairedOtherKey(
  entries: ReadonlyArray<[string, SchemaProperty]>,
  index: number,
  parentKey: string,
  consumed: ReadonlySet<string>,
): string | undefined {
  const exactKey = `${parentKey}_other`;
  if (!consumed.has(exactKey)) {
    const exact = entries.find(([k]) => k === exactKey);
    if (exact && isPlainStringProperty(exact[1])) return exactKey;
  }
  const nextEntry = entries.at(index + 1);
  if (!nextEntry) return undefined;
  const [nextKey, nextProp] = nextEntry;
  if (consumed.has(nextKey) || !isPlainStringProperty(nextProp)) return undefined;
  const title = typeof nextProp.title === "string" ? nextProp.title.trim().toLowerCase() : "";
  const desc = typeof nextProp.description === "string" ? nextProp.description.trim().toLowerCase() : "";
  if (nextKey.toLowerCase().endsWith("_other") && (title.startsWith("other") || desc.startsWith("other"))) return nextKey;
  if ((title === "other" || desc === "other") && nextKey.startsWith(parentKey)) return nextKey;
  return undefined;
}

function stripLiteralOther(options: FormOption[], labelToValue: Map<string, string>): { options: FormOption[]; otherOptionValue?: string } {
  const idx = options.findIndex((o) => o.label.trim().toLowerCase() === "other" && !o.description);
  if (idx < 0) return { options };
  const [removed] = options.slice(idx, idx + 1);
  return {
    options: [...options.slice(0, idx), ...options.slice(idx + 1)],
    otherOptionValue: labelToValue.get(removed.label) ?? removed.label,
  };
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
  const consumed = new Set<string>();
  const questions: FormQuestion[] = [];
  const fields: FormField[] = [];

  for (let i = 0; i < entries.length; i++) {
    const [key, prop] = entries[i];
    if (consumed.has(key)) continue;
    const title = typeof prop.title === "string" ? prop.title.trim() : "";
    const desc = typeof prop.description === "string" ? prop.description.trim() : "";
    const base = title || (single ? msg || desc || key : desc || key);
    const question = seen.has(base) ? `${base} (${key})` : base;
    seen.add(question);
    const isRequired = requiredSet ? requiredSet.has(key) : !key.toLowerCase().endsWith("_other");
    const reqQuestion = isRequired ? {} : { required: false };
    const reqField = { required: isRequired };

    if (prop.type === "boolean") {
      questions.push({ question, options: [{ label: "Yes" }, { label: "No" }], allow_other: false, ...reqQuestion });
      fields.push({ key, question, kind: "boolean", ...reqField });
      continue;
    }

    if (prop.type === "array") {
      const items = "items" in prop && prop.items && typeof prop.items === "object" ? (prop.items as { enum?: unknown; anyOf?: unknown }) : null;
      const titled = enumOptions(items?.anyOf);
      const rawOptions = titled.options.length ? titled.options : stringListOptions(items?.enum);
      const otherKey = rawOptions.length > 0 ? findPairedOtherKey(entries, i, key, consumed) : undefined;
      if (otherKey) consumed.add(otherKey);
      const deduped = otherKey ? stripLiteralOther(rawOptions, titled.labelToValue) : { options: rawOptions };
      questions.push({ question, options: deduped.options, multi_select: true, ...reqQuestion });
      fields.push({
        key,
        question,
        kind: "array",
        ...reqField,
        ...(titled.labelToValue.size ? { labelToValue: titled.labelToValue } : {}),
        ...(otherKey
          ? {
              otherKey,
              optionLabels: new Set(deduped.options.map((o) => o.label)),
              ...(deduped.otherOptionValue !== undefined ? { otherOptionValue: deduped.otherOptionValue } : {}),
            }
          : {}),
      });
      continue;
    }

    if (prop.type === "integer" || prop.type === "number") {
      questions.push({ question, options: [], ...reqQuestion });
      fields.push({ key, question, kind: prop.type, ...reqField });
      continue;
    }

    const oneOf = "oneOf" in prop ? enumOptions(prop.oneOf) : { options: [], labelToValue: new Map<string, string>() };
    const rawOptions = oneOf.options.length ? oneOf.options : "enum" in prop ? stringListOptions(prop.enum) : [];
    const otherKey = rawOptions.length > 0 ? findPairedOtherKey(entries, i, key, consumed) : undefined;
    if (otherKey) consumed.add(otherKey);
    const deduped = otherKey ? stripLiteralOther(rawOptions, oneOf.labelToValue) : { options: rawOptions };
    questions.push({ question, options: deduped.options, ...reqQuestion });
    fields.push({
      key,
      question,
      kind: "string",
      ...reqField,
      ...(oneOf.labelToValue.size ? { labelToValue: oneOf.labelToValue } : {}),
      ...(otherKey
        ? {
            otherKey,
            optionLabels: new Set(deduped.options.map((o) => o.label)),
            ...(deduped.otherOptionValue !== undefined ? { otherOptionValue: deduped.otherOptionValue } : {}),
          }
        : {}),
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
        if (otherVal) {
          content[field.otherKey] = otherVal;
          if (field.otherOptionValue !== undefined && !known.includes(field.otherOptionValue)) known.push(field.otherOptionValue);
        }
        if (known.length > 0 || !otherVal) content[field.key] = known;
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
        if (field.otherOptionValue !== undefined) {
          content[field.key] = field.otherOptionValue;
        } else if (field.required === true && field.optionLabels) {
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
