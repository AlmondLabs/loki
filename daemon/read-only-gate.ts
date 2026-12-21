import { defineExtension, section, wrapSection, type Extension, type ToolRegistration, type Wrap } from "@earendil-works/pi-durable";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CHANGES_TOOL } from "./changes.ts";
import { IMAGE_NAME } from "./chat-images.ts";
import { AgentInfoDoc } from "./kernel/index.ts";
import { memoryRoot, memorySection, sharedMemoryRoot } from "./memory.ts";
import { frozenSectionBody, hasBaselinePrompt } from "./prompt-freeze.ts";
import { commandWords, isReadOnlyCommand } from "./read-only-command.ts";
import { sections } from "./section-cache.ts";
import { resultsDirOf } from "./tool-results.ts";
import { fileTools } from "./tools.ts";

export const READ_ONLY_EXTENSION = "loki.read-only";

export const READ_ONLY_TOOLS: readonly string[] = [
  "read",
  "find",
  "grep",
  "bash",
  "web_search",
  "web_fetch",
  "memory_read",
  "memory_search",
  "policy_list",
  "history_search",
  "history_read",
  "goal_list",
  CHANGES_TOOL,
];
const READ_ONLY_TOOL_SET: ReadonlySet<string> = new Set(READ_ONLY_TOOLS);

const DIRECT_READ_ONLY_TOOLS = ["history_search", "history_read", "web_search", "web_fetch", "memory_read", "memory_search", "goal_list"];
const LEFT_OUT_SECTIONS: readonly string[] = ["replies", "accounts"];

const READ_ONLY_PROMPT = [
  "You are a read-only helper subagent. You read and never change anything: you may inspect files, run read-only shell commands, read git changes with changes_read, search the web, and read memory and history. Any call that modifies files or state is refused.",
].join("\n");

export function readOnlyExtension(backendDir: string): Extension {
  const direct = DIRECT_READ_ONLY_TOOLS.map((name): Wrap => ({
    kind: "tool",
    tool: name,
    wrap: (tool: ToolRegistration): ToolRegistration => ({ ...tool, callers: ["model", "tools"] }),
  }));
  const files = fileTools({ followLinks: false });
  const leftOut = LEFT_OUT_SECTIONS.map((key) => wrapSection(key, (s) => ({ ...s, render: () => undefined })));
  const memory = wrapSection("memory", (s) => ({
    ...s,
    render: async (input, context) => {
      if (hasBaselinePrompt(input.shown)) return frozenSectionBody("memory", input.shown);
      const agent = await input.read.snapshot(AgentInfoDoc, context);
      if (!agent?.id) return undefined;
      const root = memoryRoot(backendDir, agent.id);
      const sharedRoot = sharedMemoryRoot(backendDir);
      return sections.get(`memory-read\u0000${root}\u0000${sharedRoot}`, () => memorySection(root, "read", sharedRoot));
    },
  }));
  return defineExtension({
    name: READ_ONLY_EXTENSION,
    tools: files,
    sections: [section("read_only", () => READ_ONLY_PROMPT)],
    wraps: [...direct, ...leftOut, memory],
  });
}

export interface ReadOnlyFolders {
  dataDir: string;
  backendDir: string;
  home: string;
  chatImagesDir?: string;
  ownsChatImage?: (agentId: string, imageName: string) => Promise<boolean> | boolean;
}

export interface ReadOnlyCall {
  name: string;
  args: Record<string, unknown>;
  cwd: string | undefined;
  agentId: string;
  chatId: string;
}

interface Reach {
  asked: string;
  recursive: boolean;
}

const WORKING_FOLDER = ".";
const UNICODE_SPACES = /[  -   　]/g;

const offList = (name: string) => `A read-only subagent reads and never changes anything, so it cannot use ${name}.`;
const NOT_READ_ONLY =
  "A read-only subagent runs only commands that read (ls, find, rg, grep, cat, head, tail, wc and pwd, joined by |), never one that changes anything or runs another program; read git changes with changes_read.";
const shown = (asked: string) => (asked === WORKING_FOLDER ? "The working folder" : asked);
const inData = (asked: string) => `${shown(asked)} is inside loki's data folder, where chats are kept, which a read-only subagent may not read.`;
const aboveData = (asked: string) =>
  `A search of ${asked === WORKING_FOLDER ? "the working folder" : asked} would reach into loki's data folder, where chats are kept: search a folder within it instead, with the grep or find tool and a path.`;
const FOLLOWS_LINKS = "A read-only subagent's search may not follow links, since a link can lead into loki's data folder.";
const WILDCARD =
  "A read-only subagent's shell command may not use a wildcard (*, ? or [), since the shell would follow a link it matches, which can lead into loki's data folder: list and search files with the find and grep tools, which do not follow links, or quote a pattern meant for find, grep or rg.";
const notLongOption = (program: string, word: string, named: string) =>
  `"${word}" is not a long option a read-only subagent's ${program} takes, since a shortened one such as --recur can search a whole folder; it takes ${named}. Use the short letter, or the grep and find tools.`;
const otherHome = (asked: string) => `A read-only subagent may not read another home folder (${asked}).`;
const UNCHECKED = "loki cannot check where this read-only subagent's paths lead, so it refuses them.";

const pathArg = (value: unknown): string => (typeof value === "string" && value ? value : WORKING_FOLDER);

const hasShort = (args: readonly string[], letters: RegExp) => args.some((a) => /^-[^-]/.test(a) && letters.test(a.slice(1)));

const RECURSIVE: Readonly<Partial<Record<string, (args: readonly string[]) => boolean>>> = {
  find: () => true,
  rg: () => true,
  grep: (a) => hasShort(a, /[rR]/) || a.some((w) => ["--recursive", "--dereference-recursive", "--directories=recurse", "recurse"].includes(w)),
  ls: (a) => hasShort(a, /R/) || a.includes("--recursive"),
};

const FOLLOWS: Readonly<Partial<Record<string, (args: readonly string[]) => boolean>>> = {
  find: (a) => a.includes("-L") || a.includes("-follow"),
  rg: (a) => hasShort(a, /L/) || a.includes("--follow"),
  grep: (a) => hasShort(a, /[RSO]/) || a.includes("--dereference-recursive"),
  ls: (a) => hasShort(a, /L/) || a.includes("--dereference"),
};

const LONG_OPTIONS: Readonly<Partial<Record<string, { allowed: RegExp; named: string }>>> = {
  grep: {
    allowed:
      /^--(line-number|ignore-case|count|files-with-matches|files-without-match|invert-match|word-regexp|line-regexp|fixed-strings|extended-regexp|basic-regexp|only-matching|no-filename|with-filename|no-messages|quiet|silent|text|null|colou?r(=\w+)?|(context|after-context|before-context|max-count)=\d+|(include|exclude|exclude-dir|regexp|file)=.*)?$/,
    named:
      "--line-number, --ignore-case, --count, --files-with-matches, --files-without-match, --invert-match, --word-regexp, --line-regexp, --fixed-strings, --extended-regexp, --basic-regexp, --only-matching, --no-filename, --with-filename, --no-messages, --quiet, --text, --null, --color, --context=<n>, --after-context=<n>, --before-context=<n>, --max-count=<n>, --include=, --exclude=, --exclude-dir=, --regexp= and --file=",
  },
  ls: { allowed: /^--(all|almost-all|human-readable|classify|colou?r(=\w+)?)?$/, named: "--all, --almost-all, --human-readable, --classify and --color" },
};

function candidates(word: string): string[] {
  const out = [word];
  const eq = word.indexOf("=");
  if (eq >= 0) out.push(word.slice(eq + 1));
  if (/^-[^-]/.test(word) && word.length > 2) out.push(word.slice(2));
  return out.filter(Boolean);
}

function bashReach(command: unknown): Reach[] | string {
  const reach: Reach[] = [];
  for (const [program, ...rest] of commandWords(command) ?? []) {
    if (rest.some((w) => w.glob)) return WILDCARD;
    const args = rest.map((w) => w.text);
    const long = LONG_OPTIONS[program.text];
    const unknownLong = long && args.find((w) => w.startsWith("--") && !long.allowed.test(w));
    if (long && unknownLong !== undefined) return notLongOption(program.text, unknownLong, long.named);
    const recursive = RECURSIVE[program.text]?.(args) ?? false;
    if (recursive && FOLLOWS[program.text]?.(args)) return FOLLOWS_LINKS;
    if (recursive) reach.push({ asked: WORKING_FOLDER, recursive });
    for (const word of rest) for (const asked of candidates(word.text)) reach.push({ asked, recursive });
  }
  return reach;
}

function reachOf(name: string, args: Record<string, unknown>): Reach[] | string {
  if (name === "read") return [{ asked: pathArg(args.path), recursive: false }];
  if (name === "find" || name === "grep") return [{ asked: pathArg(args.path), recursive: true }];
  if (name === CHANGES_TOOL) {
    const paths = Array.isArray(args.paths) ? args.paths.filter((p): p is string => typeof p === "string" && p !== "") : [];
    return [WORKING_FOLDER, ...paths].map((asked) => ({ asked, recursive: false }));
  }
  if (name === "bash") return bashReach(args.command);
  return [];
}

const fromUrl = (path: string): string | null => {
  try {
    return fileURLToPath(path);
  } catch {
    return null;
  }
};

function spellings(asked: string, home: string): string[] {
  const plain = asked.replace(UNICODE_SPACES, " ");
  const out = new Set([asked, plain, plain.startsWith("@") ? plain.slice(1) : plain]);
  for (const p of [...out]) {
    if (p === "~") out.add(home);
    else if (p.startsWith("~/") || p.startsWith("~\\")) out.add(join(home, p.slice(2)));
    else if (p.startsWith("file://")) out.add(fromUrl(p) ?? p);
  }
  return [...out];
}

const namesOtherHome = (asked: string) => asked.startsWith("~") && asked !== "~" && !asked.startsWith("~/") && !asked.startsWith("~\\");

async function identity(path: string): Promise<string | null> {
  try {
    const s = await stat(path, { bigint: true });
    return `${String(s.dev)}:${String(s.ino)}`;
  } catch {
    return null;
  }
}

async function deepestReal(path: string): Promise<{ real: string; whole: boolean }> {
  for (let at = path; ; at = dirname(at)) {
    try {
      return { real: await realpath(at), whole: at === path };
    } catch {
      if (dirname(at) === at) return { real: at, whole: false };
    }
  }
}

async function chainOf(path: string): Promise<{ ids: string[]; whole: boolean; real: string }> {
  const { real, whole } = await deepestReal(path);
  const ids: string[] = [];
  for (let at = real; ; at = dirname(at)) {
    const id = await identity(at);
    if (id) ids.push(id);
    if (dirname(at) === at) return { ids, whole, real };
  }
}

export async function readOnlyRefusal(call: ReadOnlyCall, folders: ReadOnlyFolders | undefined): Promise<string | null> {
  if (!READ_ONLY_TOOL_SET.has(call.name)) return offList(call.name);
  if (call.name === "bash" && (!isReadOnlyCommand(call.args.command) || call.args.background === true || call.args.wait_ms !== undefined)) {
    return NOT_READ_ONLY;
  }
  const reach = reachOf(call.name, call.args);
  if (typeof reach === "string") return reach;
  if (!reach.length) return null;
  const strange = reach.find((r) => namesOtherHome(r.asked));
  if (strange) return otherHome(strange.asked);
  if (!folders || !call.cwd) return UNCHECKED;
  const data = await identity(folders.dataDir);
  if (!data) return null;
  const readable = (
    await Promise.all(
      [memoryRoot(folders.backendDir, call.agentId), sharedMemoryRoot(folders.backendDir), resultsDirOf(folders.dataDir, call.chatId)].map(identity),
    )
  ).filter((id): id is string => id !== null);
  const above = (await chainOf(folders.dataDir)).ids;
  const chatImagesId = folders.chatImagesDir ? await identity(folders.chatImagesDir) : null;
  for (const r of reach)
    for (const spelled of spellings(r.asked, folders.home)) {
      const { ids, whole, real } = await chainOf(isAbsolute(spelled) ? resolve(spelled) : resolve(call.cwd, spelled));
      const at = ids.indexOf(data);
      if (at >= 0 && !ids.slice(0, at).some((id) => readable.includes(id))) {
        const isOwnedImage =
          call.name === "read" &&
          !r.recursive &&
          whole &&
          chatImagesId !== null &&
          folders.ownsChatImage !== undefined &&
          ids.length >= 2 &&
          ids[1] === chatImagesId &&
          IMAGE_NAME.test(basename(real)) &&
          (await folders.ownsChatImage(call.agentId, basename(real)));
        if (!isOwnedImage) return inData(r.asked);
      }
      if (r.recursive && whole && above.includes(ids[0] ?? "")) return aboveData(r.asked);
    }
  return null;
}
