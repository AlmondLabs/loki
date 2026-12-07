import { useRef, type ButtonHTMLAttributes, type ReactElement } from "react";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { CheckIcon, ChevronDownIcon, ShieldAlertIcon, ShieldIcon } from "lucide-react";
import { Chip, Meta } from "../components";
import { cx } from "../components/parts";
import { lastInput } from "../kit/motion";
import { Glyph } from "../shared/icons";
import { MENU_ITEM_CLS, MenuContent } from "../shell/menu-items";
import type { ChatEngineView } from "../../../core/models.ts";
import { DEFAULT_MODE, isPermissionMode, PERMISSION_MODES, type PermissionMode } from "../../../core/chat-links.ts";
import type { ModelAndMode } from "./use-model-and-mode";
import { type MenuEntry } from "../shell/native-menu";

export interface ModeChoice {
  id: string;
  label: string;
  short: string;
  description: string;
  fill: number;
}

const CHOICES: { [M in PermissionMode]: ModeChoice & { id: M } } = {
  strict: { id: "strict", label: "Strict", short: "strict", description: "asks before every tool, reads included", fill: 1 },
  standard: { id: "standard", label: "Standard", short: "standard", description: "asks before edits and commands; reads run freely", fill: 0.6 },
  acceptEdits: { id: "acceptEdits", label: "Accept Edits", short: "edits ok", description: "file edits run without asking; commands still ask", fill: 0.3 },
  unrestricted: { id: "unrestricted", label: "Unrestricted", short: "no asking", description: "nothing asks — every tool runs", fill: 0 },
};

export const MODES: Array<ModeChoice & { id: PermissionMode }> = PERMISSION_MODES.map((m) => CHOICES[m]);

const isOpenDoor = (id: string) => id === "unrestricted" || /bypass|full-access|yolo|allowall/i.test(id);

export function agentModes(engine: ChatEngineView): ModeChoice[] {
  return engine.modes.map((m) => ({
    id: m.id,
    label: m.name,
    short: m.name.toLowerCase(),
    description: m.description ?? `${engine.name}'s ${m.name.toLowerCase()} mode`,
    fill: isOpenDoor(m.id) ? 0 : 0.5,
  }));
}

export const modeInfo = (m: PermissionMode | null | undefined) => CHOICES[m ?? DEFAULT_MODE];

function choiceOf(mode: string | null, modes: ModeChoice[] | undefined): ModeChoice {
  if (!modes) return modeInfo(isPermissionMode(mode) ? mode : null);
  return modes.find((m) => m.id === mode) ?? { id: mode ?? "", label: mode ?? "mode", short: mode ?? "mode", description: "", fill: 0.5 };
}

export function ModeChip({
  mode,
  modes,
  busy,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  mode: string | null;
  modes?: ModeChoice[];
  busy?: boolean;
}) {
  const info = choiceOf(mode, modes);
  const loud = isOpenDoor(info.id);
  return (
    <Chip
      {...rest}
      style={loud ? { color: "var(--loki-negative)", borderColor: "var(--loki-negative)" } : undefined}
      title={`Permissions: ${info.label} — ${info.description}. Click to change for this conversation`}
      aria-label={`${busy ? "changing…" : info.short}, permission mode${loud ? ", nothing asks" : ""}`}
      aria-busy={busy || undefined}
    >
      <Glyph icon={loud ? ShieldAlertIcon : ShieldIcon} size={12} />
      {busy ? "changing…" : info.short}
      <Glyph icon={ChevronDownIcon} size={12} />
    </Chip>
  );
}

export function ModeMenu({
  trigger,
  open,
  onOpenChange,
  current,
  modes = MODES,
  onPick,
  anchor = "left",
  side,
}: {
  trigger: ReactElement<ButtonHTMLAttributes<HTMLButtonElement>>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  current: string | null;
  modes?: ModeChoice[];
  onPick: (m: string) => void;
  anchor?: "left" | "right";
  side?: "below" | "above";
}) {
  const popup = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const grows = open && lastInput() === "pointer";
  const selected = current ?? (modes === MODES ? DEFAULT_MODE : modes.length ? modes[0].id : null);
  return (
    <MenuPrimitive.Root open={open} onOpenChange={(next) => onOpenChange(next)}>
      <MenuPrimitive.Trigger ref={triggerRef} render={trigger} />
      <MenuContent
        ref={popup}
        aria-label="Permission mode"
        side={side === "above" ? "top" : "bottom"}
        align={anchor === "right" ? "end" : "start"}
        sideOffset={6}
        finalFocus={() => {
          const a = document.activeElement;
          if (a && a !== document.body && !popup.current?.contains(a)) return false;
          return triggerRef.current ?? true;
        }}
        className={cx(!grows && "data-open:animate-none")}
        style={{ width: 300 }}
      >
        {modes.map((m) => (
          <MenuPrimitive.Item
            key={m.id}
            role="menuitemradio"
            aria-checked={m.id === selected}
            className={`${MENU_ITEM_CLS} items-start`}
            onClick={() => onPick(m.id)}
          >
            <span className="grid grid-cols-[16px_1fr] items-start gap-2">
              <span className={cx("grid pt-0.5 place-items-center", isOpenDoor(m.id) ? "text-loki-negative" : "text-loki-muted")}>
                <Glyph icon={isOpenDoor(m.id) ? ShieldAlertIcon : ShieldIcon} size={14} />
              </span>
              <span className="grid">
                <span className="text-sm">{m.label}</span>
                <span className="loki-meta loki-meta--wrap leading-snug">{m.description}</span>
              </span>
            </span>
            {m.id === selected && (
              <span aria-hidden className="pt-0.5 text-loki-accent">
                <Glyph icon={CheckIcon} size={14} />
              </span>
            )}
          </MenuPrimitive.Item>
        ))}
        <div className="px-2 py-1">
          <Meta>Applies to this conversation · esc</Meta>
        </div>
      </MenuContent>
    </MenuPrimitive.Root>
  );
}

export const titleCase = (label: string) => label.replace(/(^|\s)([a-z])/g, (_, lead: string, c: string) => lead + c.toUpperCase());

export function selectedMode(current: string | null, modes: ModeChoice[]): string | null {
  return current ?? (modes === MODES ? DEFAULT_MODE : modes.length ? modes[0].id : null);
}

export function modeMenuEntries(current: string | null, modes: ModeChoice[], onPick: (m: string) => void): MenuEntry[] {
  const selected = selectedMode(current, modes);
  return modes.map((m): MenuEntry => ({ type: "item", id: `mode-${m.id}`, label: titleCase(m.label), checked: m.id === selected, run: () => onPick(m.id) }));
}

export function ModeSwitch({ mode, modes, controls }: { mode: string | null; modes?: ModeChoice[]; controls: ModelAndMode }) {
  return (
    <span className="relative inline-flex min-w-0 flex-initial">
      <ModeMenu
        trigger={
          <ModeChip
            className="relative min-h-7 min-w-0 flex-initial px-2 font-semibold text-loki-fg in-[.loki-phone]:min-h-9 in-[.loki-phone]:pr-3 in-[.loki-phone]:pl-4 loki-mode-pill"
            mode={mode}
            modes={modes}
            busy={controls.changingMode}
          />
        }
        open={controls.modeOpen}
        onOpenChange={(next) => (next ? !controls.modeOpen && controls.toggleMode() : controls.closeMode())}
        side="above"
        current={mode}
        modes={modes}
        onPick={(m) => void controls.pickMode(m)}
      />
    </span>
  );
}
