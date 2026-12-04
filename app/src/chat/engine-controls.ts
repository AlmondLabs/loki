import { engineCommands, type SlashCommand } from "../../../core/attention/commands.ts";
import type { ChatEngineView } from "../../../core/models.ts";
import { isPermissionMode } from "../../../core/chat-links.ts";
import { agentModes, type ModeChoice } from "./permission-mode";

export function engineControls(
  view: {
    engine?: ChatEngineView | null;
    mode?: string | null;
    status?: "idle" | "thinking" | "streaming";
    approval?: unknown;
    question?: unknown;
  },
  commands: SlashCommand[] | undefined,
): { mode: string | null; modes: ModeChoice[] | undefined; busy: boolean; commands: SlashCommand[] | undefined } {
  const engine = view.engine ?? null;
  const busy = (view.status !== undefined && view.status !== "idle") || Boolean(view.approval) || Boolean(view.question);
  return {
    mode: engine || isPermissionMode(view.mode) ? (view.mode ?? null) : null,
    modes: engine ? agentModes(engine) : undefined,
    busy,
    commands: engine ? engineCommands(engine) : commands,
  };
}
