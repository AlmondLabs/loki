import type { IconName } from "../shared/icons";
export type SettingsPage =
  | "loki"
  | "usage"
  | "flow"
  | "accounts"
  | "providers"
  | "engines"
  | "mcp"
  | "phone"
  | "macs"
  | "skills"
  | "goals"
  | "learn"
  | "reflection"
  | "appearance"
  | "chat"
  | "labels"
  | "keys";

export interface SettingsGroup {
  title: string;
  pages: readonly SettingsPage[];
}

export const GROUPS: readonly SettingsGroup[] = [
  { title: "General", pages: ["appearance", "chat", "keys"] },
  { title: "Models and tools", pages: ["providers", "engines", "mcp", "skills"] },
  { title: "Your devices", pages: ["macs", "phone"] },
  { title: "Flow and Learn", pages: ["flow", "accounts", "goals", "learn", "reflection"] },
  { title: "Labels", pages: ["labels"] },
  { title: "loki", pages: ["loki", "usage"] },
];

export const PAGES: Array<{ id: SettingsPage }> = GROUPS.flatMap((g) => g.pages.map((id) => ({ id })));

const TITLES: Record<SettingsPage, string> = {
  loki: "About",
  usage: "Usage",
  flow: "Flow",
  accounts: "Accounts",
  providers: "Providers",
  engines: "Engines",
  mcp: "MCP servers",
  phone: "Phone",
  macs: "Macs",
  skills: "Skills",
  goals: "Goals",
  learn: "Learn",
  reflection: "Reflection",
  appearance: "Appearance",
  chat: "Chat",
  labels: "Labels",
  keys: "Keyboard shortcuts",
};
export const pageTitle = (p: SettingsPage): string => TITLES[p];

export const PAGE_ICON: Record<SettingsPage, IconName> = {
  appearance: "palette",
  chat: "desk",
  keys: "keyboard",
  providers: "cpu",
  engines: "terminal",
  mcp: "plug",
  skills: "skill",
  macs: "laptop",
  phone: "phone",
  flow: "inbox",
  accounts: "mail",
  goals: "target",
  learn: "learn",
  reflection: "brain",
  labels: "tag",
  loki: "info",
  usage: "chart",
};

export const PAGE_WORDS: Partial<Record<SettingsPage, string[]>> = {
  loki: ["loki", "daemon", "node", "mod", "version", "update", "install", "files", "folders", "logs"],
  usage: ["cost", "spend", "tokens", "price"],
  flow: ["flow", "inbox", "order", "score", "focus", "archive", "lane", "lanes"],
  accounts: ["gmail", "email", "mail", "slack", "connect", "google", "jira", "atlassian", "token"],
  providers: ["models", "api key", "openai", "anthropic"],
  engines: ["claude code", "cursor", "antigravity", "muse", "opencode", "acp", "agents"],
  mcp: ["tools"],
  phone: ["pairing", "wi-fi", "lan", "tailscale"],
  macs: ["pairing", "tailscale", "mesh"],
  appearance: ["theme", "dark mode", "light mode", "colours"],
  chat: ["always allowed", "approvals", "chat links", "links"],
  goals: ["goal", "goals", "woop", "pulse", "check-in", "review", "quiet hours", "cadence"],
  learn: ["recall", "cards"],
  reflection: ["memory", "passes", "doctor", "background", "acp", "sleep"],
  keys: ["keys", "shortcuts", "keyboard"],
};

export function pagesMatching(query: string): SettingsPage[] {
  const q = query.trim().toLowerCase();
  return GROUPS.flatMap((g) => g.pages.filter((p) => !q || [pageTitle(p), g.title, ...(PAGE_WORDS[p] ?? [])].some((w) => w.toLowerCase().includes(q))));
}

export function isSettingsPage(v: unknown): v is SettingsPage {
  return PAGES.some((p) => p.id === v);
}

export const SETTINGS_PAGE_KEY = "loki.settingsPage";

export function savedPage(v: unknown): SettingsPage {
  if (v === "files") return "loki";
  return isSettingsPage(v) ? v : PAGES[0].id;
}

export function pageAfterKey(page: SettingsPage, key: string, pages: readonly SettingsPage[] = PAGES.map((p) => p.id)): SettingsPage | null {
  if (!pages.length) return null;
  const at = pages.indexOf(page);
  const to =
    key === "ArrowDown"
      ? at < 0
        ? 0
        : Math.min(at + 1, pages.length - 1)
      : key === "ArrowUp"
        ? at < 0
          ? pages.length - 1
          : Math.max(at - 1, 0)
        : key === "Home"
          ? 0
          : key === "End"
            ? pages.length - 1
            : null;
  return to === null || pages[to] === page ? null : pages[to];
}
