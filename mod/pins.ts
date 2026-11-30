import { lokiDir } from "./paths.ts";
import { join } from "node:path";
import { CachedJsonFile, isObj, strArray } from "./json-file.ts";

export const pinsFile = (): string => process.env.LOKI_PINS_FILE ?? join(lokiDir(), "state", "pins.json");

interface PinsDoc {
  version: number;
  agents: Record<string, string[]>;
  changed: Record<string, PinChange>;
}

export interface PinChange {
  pinned: boolean;
  at: string;
}

const LONG_AGO = "1970-01-01T00:00:00.000Z";
const stores = new Map<string, CachedJsonFile<PinsDoc>>();

function cloneDoc(doc: PinsDoc): PinsDoc {
  const agents: Record<string, string[]> = {};
  for (const [a, list] of Object.entries(doc.agents)) agents[a] = [...list];
  const changed: Record<string, PinChange> = {};
  for (const [k, c] of Object.entries(doc.changed)) changed[k] = { ...c };
  return { version: doc.version, agents, changed };
}

function storeFor(file: string): CachedJsonFile<PinsDoc> {
  let store = stores.get(file);
  if (!store) {
    store = new CachedJsonFile<PinsDoc>(file, {
      clone: cloneDoc,
      fallback: () => ({ version: 1, agents: {}, changed: {} }),
      writeOpts: { pretty: true, newline: true, pidTemp: true },
      parse: (raw) => {
        const r = isObj(raw) ? raw : {};
        const agents: Record<string, string[]> = {};
        if (isObj(r.agents)) for (const [a, list] of Object.entries(r.agents)) if (Array.isArray(list)) agents[a] = strArray(list);
        const changed: Record<string, PinChange> = {};
        if (isObj(r.changed))
          for (const [k, c] of Object.entries(r.changed))
            if (isObj(c) && typeof c.pinned === "boolean" && typeof c.at === "string") changed[k] = { pinned: c.pinned, at: c.at };
        return { version: typeof r.version === "number" ? r.version : 1, agents, changed };
      },
    });
    stores.set(file, store);
  }
  return store;
}

function place(doc: PinsDoc, agentId: string, conversationId: string, pinned: boolean): void {
  const list = doc.agents[agentId] ?? [];
  const has = list.includes(conversationId);
  if (pinned && !has) doc.agents[agentId] = [...list, conversationId];
  if (!pinned && has) doc.agents[agentId] = list.filter((c) => c !== conversationId);
  if (Object.hasOwn(doc.agents, agentId) && doc.agents[agentId].length === 0) {
    const { [agentId]: _, ...others } = doc.agents;
    doc.agents = others;
  }
}

function pinChangesFrom(doc: PinsDoc): Record<string, PinChange> {
  const out: Record<string, PinChange> = {};
  for (const [a, list] of Object.entries(doc.agents)) for (const c of list) out[`${a}/${c}`] = { pinned: true, at: LONG_AGO };
  return { ...out, ...doc.changed };
}

export function pinChanges(file = pinsFile()): Record<string, PinChange> {
  return pinChangesFrom(storeFor(file).read());
}

export function applyPinChanges(theirs: Record<string, PinChange>, file = pinsFile()): boolean {
  const store = storeFor(file);
  const doc = store.read();
  const mine: Partial<Record<string, PinChange>> = pinChangesFrom(doc);
  let moved = false;
  for (const [key, c] of Object.entries(theirs)) {
    const slash = key.indexOf("/");
    if (slash <= 0 || typeof c.at !== "string" || typeof c.pinned !== "boolean") continue;
    const ours = mine[key];
    if (ours && ours.at >= c.at) continue;
    place(doc, key.slice(0, slash), key.slice(slash + 1), c.pinned);
    doc.changed[key] = { pinned: c.pinned, at: c.at };
    moved = true;
  }
  if (moved) store.write(doc);
  return moved;
}

export function readPins(file = pinsFile()): Set<string> {
  const doc = storeFor(file).read();
  const out = new Set<string>();
  for (const [a, list] of Object.entries(doc.agents)) for (const c of list) out.add(`${a}/${c}`);
  return out;
}

export function setPin(agentId: string, conversationId: string, pinned: boolean, file = pinsFile(), now = () => new Date().toISOString()): boolean {
  const store = storeFor(file);
  const doc = store.read();
  place(doc, agentId, conversationId, pinned);
  doc.changed[`${agentId}/${conversationId}`] = { pinned, at: now() };
  store.write(doc);
  return pinned;
}
