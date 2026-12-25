import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { EVENT_CHANNEL, INVOKE_CHANNEL, WINDOW_RESIZED_EVENT } from "./channels.ts";

export { EVENT_CHANNEL, INVOKE_CHANNEL, WINDOW_RESIZED_EVENT };

export interface InvokeEvent<Frame, Sender> {
  readonly senderFrame: Frame | null;
  readonly sender: Sender;
}

export interface InvokeTarget<Frame, Sender> {
  handle(channel: string, listener: (event: InvokeEvent<Frame, Sender>, ...args: unknown[]) => Promise<unknown>): void;
}

export type InvokeHandler<Sender> = (args: Record<string, unknown>, sender: Sender) => unknown;

export interface InvokeOptions<Frame, Sender> {
  ipc: InvokeTarget<Frame, Sender>;
  trusted: (frame: Frame | null) => boolean;
  handlers: Record<string, InvokeHandler<Sender>>;
}

function argsOf(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("a command's arguments are an object");
  return Object.fromEntries(Object.entries(raw));
}

export function handleInvokes<Frame, Sender>({ ipc, trusted, handlers }: InvokeOptions<Frame, Sender>): void {
  ipc.handle(INVOKE_CHANNEL, async (event, command, args) => {
    if (!trusted(event.senderFrame)) throw new Error("loki answers only its own page");
    const handler = typeof command === "string" && Object.hasOwn(handlers, command) ? handlers[command] : undefined;
    if (!handler) throw new Error(`loki has no command ${typeof command === "string" ? command : typeof command}`);
    return await handler(argsOf(args), event.sender);
  });
}

export interface EventReceiver {
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
}

export function sendEvent(target: EventReceiver, name: string, payload: unknown): void {
  if (!target.isDestroyed()) target.send(EVENT_CHANNEL, name, payload);
}

export interface ResizingWindow {
  on(event: "resize" | "maximize" | "unmaximize", listener: () => void): unknown;
  isMaximized(): boolean;
  readonly webContents: EventReceiver;
}

export function sendResizes(win: ResizingWindow): void {
  let lastMaximized = win.isMaximized();
  const resized = () => {
    const maximized = win.isMaximized();
    if (maximized === lastMaximized) return;
    lastMaximized = maximized;
    sendEvent(win.webContents, WINDOW_RESIZED_EVENT, maximized);
  };
  win.on("resize", resized);
  win.on("maximize", resized);
  win.on("unmaximize", resized);
}

export interface WindowLike {
  setTitle(title: string): void;
  hide(): void;
  minimize(): void;
  maximize(): void;
  unmaximize(): void;
  isMaximized(): boolean;
  close(): void;
  previewFile?: (path: string, displayName?: string) => void;
}

export interface OpenDialogOptions {
  properties: Array<"openFile" | "openDirectory" | "multiSelections">;
  defaultPath?: string;
  title?: string;
}

export interface SaveDialogOptions {
  defaultPath?: string;
  title?: string;
}

export interface WindowDeps<Sender, Win extends WindowLike> {
  windowOf: (sender: Sender) => Win | null;
  openExternal: (url: string) => Promise<void>;
  showItemInFolder: (path: string) => void;
  showOpenDialog: (window: Win, options: OpenDialogOptions) => Promise<{ canceled: boolean; filePaths: string[] }>;
  nativeTheme: { themeSource: "system" | "light" | "dark" };
  outsideFilesDir?: string;
  openPath?: (path: string) => Promise<string>;
  showSaveDialog?: (window: Win, options: SaveDialogOptions) => Promise<{ canceled: boolean; filePath?: string }>;
  copyFile?: (src: string, dest: string) => Promise<void>;
  isMac?: boolean;
}

const OPENABLE = new Set(["http:", "https:", "mailto:", "tel:"]);

export function openableUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !URL.canParse(raw)) return null;
  return OPENABLE.has(new URL(raw).protocol) ? raw : null;
}

function stringArg(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== "string") throw new Error(`${name} is a string`);
  return value;
}

function optionalString(args: Record<string, unknown>, name: string): Record<string, string> {
  const value = args[name];
  return typeof value === "string" ? { [name]: value } : {};
}

export function confinedOutsideFile(root: string | undefined, target: string): string {
  if (!root) throw new Error("attachment files are not configured");
  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = realpathSync(root);
    realTarget = realpathSync(target);
  } catch {
    throw new Error("that attachment file is no longer available");
  }
  const rel = relative(realRoot, realTarget);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error("cannot access a file outside loki's attachment cache");
  }
  return realTarget;
}

export function windowHandlers<Sender, Win extends WindowLike>(deps: WindowDeps<Sender, Win>): Record<string, InvokeHandler<Sender>> {
  const windowFor = (sender: Sender): Win => {
    const win = deps.windowOf(sender);
    if (!win) throw new Error("the window is gone");
    return win;
  };
  return {
    window_set_title: (args, sender) => windowFor(sender).setTitle(stringArg(args, "title")),
    window_hide: (_args, sender) => windowFor(sender).hide(),
    window_minimize: (_args, sender) => windowFor(sender).minimize(),
    window_toggle_maximize: (_args, sender) => {
      const win = windowFor(sender);
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    },
    window_close: (_args, sender) => windowFor(sender).close(),
    window_is_maximized: (_args, sender) => windowFor(sender).isMaximized(),
    window_set_theme: (args) => {
      deps.nativeTheme.themeSource = args.theme === "light" || args.theme === "dark" ? args.theme : "system";
    },
    open_url: async (args) => {
      const url = openableUrl(args.url);
      if (url) await deps.openExternal(url);
    },
    reveal_item: (args) => deps.showItemInFolder(stringArg(args, "path")),
    open_dialog: async (args, sender) => {
      const multiple = args.multiple === true;
      const options: OpenDialogOptions = {
        properties: [args.directory === true ? "openDirectory" : "openFile", ...(multiple ? (["multiSelections"] as const) : [])],
        ...optionalString(args, "defaultPath"),
        ...optionalString(args, "title"),
      };
      const { canceled, filePaths } = await deps.showOpenDialog(windowFor(sender), options);
      if (canceled || filePaths.length === 0) return null;
      return multiple ? filePaths : filePaths[0];
    },
    preview_file: (args, sender) => {
      const safe = confinedOutsideFile(deps.outsideFilesDir, stringArg(args, "path"));
      const win = windowFor(sender);
      if (!deps.isMac || typeof win.previewFile !== "function") return { supported: false };
      const displayName = typeof args.displayName === "string" && args.displayName.trim() ? args.displayName : undefined;
      win.previewFile(safe, displayName);
      return { supported: true };
    },
    open_file: async (args) => {
      const safe = confinedOutsideFile(deps.outsideFilesDir, stringArg(args, "path"));
      if (!deps.openPath) throw new Error("opening files is not available in this shell");
      const err = await deps.openPath(safe);
      if (err) throw new Error(err);
    },
    save_file: async (args, sender) => {
      const safe = confinedOutsideFile(deps.outsideFilesDir, stringArg(args, "path"));
      if (!deps.showSaveDialog || !deps.copyFile) throw new Error("saving files is not available in this shell");
      const defaultPath = typeof args.defaultName === "string" && args.defaultName.trim() ? args.defaultName : undefined;
      const { canceled, filePath } = await deps.showSaveDialog(windowFor(sender), { ...(defaultPath ? { defaultPath } : {}), title: "Save Attachment" });
      if (canceled || !filePath) return { saved: false };
      await deps.copyFile(safe, filePath);
      return { saved: true, path: filePath };
    },
  };
}
