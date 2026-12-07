import { useEffect, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactElement } from "react";
import { ChevronDownIcon, FolderIcon, GitBranchIcon, XIcon } from "lucide-react";
import { PaneHeader, Popover } from "../components";
import { Composer } from "../item/composer";
import { ToolbarGroup, ToolbarTitle } from "../item/toolbar";
import type { Draft } from "../shared/drafts";
import { formatKeys } from "../shell/keymap";
import { DrawnMenu } from "../shell/menu-items";
import { type MenuEntry } from "../shell/native-menu";
import { osWords } from "../shell/os-words";
import { ModelPill, effortEntriesFor, modelName, type ModelEntry } from "../chat/model-picker";
import type { UsualChoice } from "../chat/model-switcher";
import { openCommandCenter, useShareModels } from "../shell/command-center";
import type { Attachment } from "../../../core/attention/content.ts";
import { messageOf } from "../../../core/errors.ts";
import type { Pushes } from "../../../core/frames.ts";
import type { ModelSelection } from "../../../core/models.ts";
import { AgentFace } from "./agent-chip";
import { FolderPicker, folderLabel, useChatHome, useFolderField, type FolderApi, type NewChatAgent } from "./new-workspace";

const NO_DRAFT: Draft = { text: "", images: [] };
const NO_USUAL: readonly UsualChoice[] = [];
const TYPE_AHEAD_MS = 700;
const QUICK_FOLDERS_MAX = 4;

export interface NewChatProps {
  agents: NewChatAgent[];
  avatar: (agentId: string) => string | null;
  defaultAgentId: string | null;
  currentAgentId: string | null;
  currentConversationKey: string | null;
  folders: FolderApi;
  macs?: Pushes["peers"] | null;
  requirements?: (agentId: string, home?: string) => Promise<string[]>;
  models?: ModelEntry[] | null;
  onLoadModels?: () => void;
  usualModels?: Partial<Record<string, readonly UsualChoice[]>>;
  defaultModel?: (agentId: string) => UsualChoice | null;
  onStart: (start: { agentId: string; folder: string; home?: string; text: string; images: Attachment[]; model?: ModelSelection | null }) => Promise<void>;
  onClose: () => void;
  focusTick: number;
}

export function NewChat({
  agents,
  avatar,
  defaultAgentId,
  currentAgentId,
  currentConversationKey,
  folders,
  macs,
  requirements,
  models,
  onLoadModels,
  usualModels,
  defaultModel,
  onStart,
  onClose,
  focusTick,
}: NewChatProps) {
  const [picked, setPicked] = useState<string | null>(defaultAgentId);
  const [pickedModel, setPickedModel] = useState<ModelSelection | null>(null);
  const agent = agents.find((a) => a.id === picked) ?? agents.at(0) ?? null;
  const agentId = agent?.id ?? null;
  const where = useChatHome(agents, agentId, macs, requirements);
  const field = useFolderField({ folders, agentId, currentAgentId, currentConversationKey, home: where.remote?.mac_id });
  const [draft, setDraft] = useState<Draft>(NO_DRAFT);
  const [menuOpen, setMenuOpen] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const typed = useRef({ text: "", at: 0 });
  const starting = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const boxRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focusTick <= 0) return;
    const t = setTimeout(() => boxRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, [focusTick]);

  const hasModelPicker = !!agentId && (models !== undefined || !!onLoadModels);
  const agentUsual = (agentId ? usualModels?.[agentId] : undefined) ?? NO_USUAL;
  const inheritedModel = agentId ? (defaultModel?.(agentId) ?? agentUsual.at(0) ?? null) : null;
  const modelHandle = pickedModel?.handle ?? inheritedModel?.handle ?? null;
  const modelEffort = pickedModel ? (pickedModel.reasoning_effort ?? null) : (inheritedModel?.reasoning_effort ?? null);
  const shownEffort = effortEntriesFor(models ?? [], modelHandle).length > 1 ? modelEffort : null;

  useEffect(() => {
    if (hasModelPicker) onLoadModels?.();
  }, [hasModelPicker, onLoadModels]);

  useShareModels(
    hasModelPicker
      ? {
          entries: models ?? null,
          current: modelHandle,
          currentEffort: modelEffort,
          busy: false,
          usual: agentUsual,
          agentName: agent?.name ?? null,
          pick: (selection) => {
            setPickedModel(selection);
            setTimeout(() => boxRef.current?.focus(), 0);
          },
        }
      : null,
  );

  const focusBox = () => boxRef.current?.focus();
  const openModelPicker = () => {
    onLoadModels?.();
    openCommandCenter("models");
  };
  const folder = field.folder.trim();
  const badFolder = folder && field.status?.ok === false ? (field.status.reason ?? "that folder cannot be used") : null;
  const lives = where.remote?.name ?? null;
  const folderFailed = !!folder && field.status?.ok === false;
  const branch = !folderFailed && field.status?.ok ? field.status.branch : null;
  const lacks = where.lacks.length > 0 ? `${where.remote ? where.remote.name : osWords().Machine} needs ${where.lacks.join("; ")}` : null;

  const send = (text: string, images: Attachment[] = []) => {
    if (!agentId || starting.current) return;
    if (badFolder) {
      setDraft({ text, images });
      return setError(`${folderLabel(folder)}: ${badFolder}`);
    }
    starting.current = true;
    setError(null);
    onStart({ agentId, folder, home: where.home, text, images, ...(pickedModel ? { model: pickedModel } : {}) }).catch((err: unknown) => {
      setDraft({ text, images });
      setError(messageOf(err));
      starting.current = false;
    });
  };

  const pickAgent = (id: string) => {
    setPicked(id);
    focusBox();
  };

  const typeAhead = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      return e.currentTarget.click();
    }
    if (e.key.length !== 1 || e.key === " " || e.metaKey || e.ctrlKey || e.altKey) return;
    const now = e.timeStamp;
    const text = (now - typed.current.at < TYPE_AHEAD_MS ? typed.current.text : "") + e.key.toLowerCase();
    typed.current = { text, at: now };
    const hit = agents.find((a) => a.name.toLowerCase().startsWith(text));
    if (hit && hit.id !== agent?.id) pickAgent(hit.id);
    e.preventDefault();
  };

  const entries: MenuEntry[] = agents.map((a) => ({
    type: "item",
    id: a.id,
    label: a.name,
    checked: a.id === agent?.id,
    run: () => pickAgent(a.id),
  }));

  const agentButton = (
    <button
      type="button"
      className="inline-flex h-7 cursor-default items-center gap-1 rounded-md border border-transparent bg-transparent px-2 font-sans text-xs font-semibold text-loki-fg hover:bg-loki-hover disabled:opacity-50"
      aria-haspopup="menu"
      title="Choose Agent"
      disabled={agents.length === 0}
      onKeyDown={typeAhead}
    >
      {agent && <AgentFace name={agent.name} src={avatar(agent.id)} size={16} />}
      <span>{agent?.name ?? "No Agents"}</span>
      <ChevronDownIcon className="size-3.5 text-loki-muted" aria-hidden />
    </button>
  );

  const folderButton = (
    <button
      type="button"
      className="inline-flex h-7 min-w-0 max-w-64 cursor-default items-center gap-1 rounded-md border border-transparent bg-transparent px-2 font-sans text-xs text-loki-muted hover:bg-loki-hover hover:text-loki-fg data-[failed]:text-loki-negative"
      data-failed={folderFailed || undefined}
      title={folder ? `Folder: ${folder}${lives ? `, on ${lives}` : ""}` : "Choose Folder"}
    >
      <FolderIcon className="size-3.5 flex-none" aria-hidden />
      <span className="truncate">{folder ? folderLabel(folder) : "Choose Folder…"}</span>
      {branch && (
        <span className="inline-flex min-w-0 items-center gap-1 text-loki-muted">
          <GitBranchIcon className="size-3 flex-none" aria-hidden />
          <span className="truncate">{branch}</span>
        </span>
      )}
      {lives && <span className="flex-none">{`· ${lives}`}</span>}
      <ChevronDownIcon className="size-3.5 flex-none text-loki-muted" aria-hidden />
    </button>
  );

  const quickFolders = field.options.slice(0, QUICK_FOLDERS_MAX);

  return (
    <div className="absolute inset-0 flex flex-col bg-loki-bg">
      <PaneHeader
        title="New Chat"
        line={
          <ToolbarTitle
            title="New Chat"
            breadcrumb={
              <>
                <span>Chats</span>
                <span>/</span>
              </>
            }
            facts={[]}
            titleAs="h1"
          />
        }
        trailing={
          <ToolbarGroup
            label="New chat actions"
            moves={[{ label: "Close", icon: <XIcon aria-hidden />, title: `Close (${formatKeys("escape")})`, run: onClose }]}
          />
        }
      />
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-5 pt-6 pb-12" role="region" aria-label="New chat">
        <div className="flex w-full max-w-3xl flex-col gap-5">
          <div className="flex flex-col items-center gap-3 text-center">
            {agent && <AgentFace name={agent.name} src={avatar(agent.id)} size={36} />}
            <h2 className="m-0 text-2xl font-bold text-loki-fg">{agent ? `How can ${agent.name} help?` : "No agents available"}</h2>
          </div>

          <Composer
            ref={boxRef}
            tall
            value={draft.text}
            onChange={(text) => setDraft((d) => ({ ...d, text }))}
            images={draft.images}
            onImages={(images) => setDraft((d) => ({ ...d, images }))}
            onSubmit={() => send(draft.text, draft.images)}
            onEscape={() => {
              boxRef.current?.blur();
              if (!draft.text.trim() && draft.images.length === 0) onClose();
            }}
            placeholder={agent ? `Message ${agent.name}` : "Message the agent"}
            canSend={!!agentId && (!!draft.text.trim() || draft.images.length > 0)}
            sendLabel="Send"
            tools={
              <>
                <DrawnMenu label="Agents" entries={entries} open={menuOpen} onOpenChange={setMenuOpen} trigger={agentButton} anchor="left" width={220} />
                <FolderPopover
                  field={field}
                  agentName={agent?.name ?? null}
                  open={folderOpen}
                  onOpenChange={setFolderOpen}
                  onChosen={focusBox}
                  trigger={folderButton}
                />
              </>
            }
            endTools={
              hasModelPicker ? (
                <ModelPill name={modelName(models ?? null, modelHandle)} effort={shownEffort} open={false} onClick={openModelPicker} />
              ) : undefined
            }
          />

          {(error ?? lacks) && (
            <div className="loki-meta loki-meta--negative loki-meta--wrap text-center" role="status">
              {error ?? lacks}
            </div>
          )}

          {quickFolders.length > 0 && (
            <div className="flex flex-wrap items-center justify-center gap-2" aria-label="Recent folders">
              {quickFolders.map((o) => {
                const active = o.path === folder;
                return (
                  <button
                    key={o.path}
                    type="button"
                    aria-pressed={active}
                    title={o.path}
                    onClick={() => {
                      field.choose(o.path);
                      focusBox();
                    }}
                    className={`inline-flex cursor-default items-center gap-1 rounded-md border px-2 py-1 font-sans text-xs transition-colors ${
                      active
                        ? "border-loki-control-border bg-loki-panel text-loki-fg"
                        : "border-loki-border bg-loki-bg text-loki-muted hover:bg-loki-hover hover:text-loki-fg"
                    }`}
                  >
                    <FolderIcon className="size-3 flex-none" aria-hidden />
                    <span className="truncate">{folderLabel(o.path)}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function FolderPopover({
  field,
  agentName,
  trigger,
  open,
  onOpenChange,
  onChosen,
}: {
  field: ReturnType<typeof useFolderField>;
  agentName: string | null;
  trigger: ReactElement<ButtonHTMLAttributes<HTMLButtonElement>>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChosen: () => void;
}) {
  const input = field.inputRef;
  return (
    <Popover
      trigger={trigger}
      open={open}
      onOpenChange={onOpenChange}
      role="dialog"
      aria-label="Folder for the new chat"
      anchor="left"
      width={440}
      initialFocus={() => {
        input.current?.select();
        return input.current;
      }}
      style={{ padding: 12, maxWidth: "none", overflow: "visible" }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && field.listOpen) {
          e.preventDefault();
          e.stopPropagation();
          field.setListOpen(false);
        } else if (e.key === "Enter" && !field.listOpen) {
          e.preventDefault();
          onOpenChange(false);
          onChosen();
        }
      }}
    >
      <FolderPicker
        inputRef={field.inputRef}
        folder={field.folder}
        onType={field.type}
        onChoose={field.choose}
        status={field.status}
        options={field.options}
        listOpen={field.listOpen}
        setListOpen={field.setListOpen}
        busy={field.picking ? "picking" : false}
        onBrowse={() => void field.browse()}
        agentName={agentName}
        source={field.source}
        canBrowse={field.ready || field.touched}
        browser={field.browser}
      />
    </Popover>
  );
}
