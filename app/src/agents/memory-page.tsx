import { ClockIcon, FileTextIcon, HardDriveIcon } from "lucide-react";
import type { MemoryFile } from "../../../core/frame-types.ts";
import { ago } from "../shared/ago";
import type { ContentRow } from "../shell/content-list";
import { Pane, Prose } from "./bits";
import type { AgentDetails } from "./types";
import type { ReadingState } from "./use-reading";

export function memoryRows(files: readonly MemoryFile[], query = ""): ContentRow[] {
  const q = query.trim().toLowerCase();
  return files
    .filter((f) => !f.path.startsWith("skills/") && f.path !== "profile.png")
    .filter((f) => !q || f.path.toLowerCase().includes(q))
    .map((f) => {
      const folder = f.path.includes("/") ? f.path.split("/")[0] : undefined;
      return {
        id: f.path,
        title: folder ? f.path.slice(folder.length + 1) : f.path,
        time: ago(f.modified_at),
        label: `${f.path}, ${f.bytes} bytes`,
        section: folder,
      };
    });
}

function formatBytes(bytes: number): string {
  return bytes >= 1024 ? `${Math.round((bytes / 1024) * 10) / 10} KB` : `${bytes} B`;
}

export function MemoryPage({ d, filePath, reading }: { d: AgentDetails; filePath: string; reading: ReadingState }) {
  const { content, loadingView } = reading;
  const file = d.files.find((f) => f.path === filePath);
  const title = filePath.split("/").pop() ?? filePath;
  return (
    <Pane>
      <header className="border-b border-loki-border pb-4">
        <h2 className="m-0 wrap-anywhere text-2xl font-bold text-loki-fg">{title}</h2>
        <div className="mt-4 grid grid-cols-[112px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 text-xs">
          <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
            <FileTextIcon className="size-3.5" aria-hidden />
            <span>Path</span>
          </span>
          <span className="loki-mono truncate rounded-sm px-1 py-0.5 text-loki-fg" title={filePath}>
            {filePath}
          </span>
          {file && (
            <>
              <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
                <ClockIcon className="size-3.5" aria-hidden />
                <span>Updated</span>
              </span>
              <span className="rounded-sm px-1 py-0.5 text-loki-fg">{loadingView ? `${ago(file.modified_at)} · Loading…` : ago(file.modified_at)}</span>
              <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
                <HardDriveIcon className="size-3.5" aria-hidden />
                <span>Size</span>
              </span>
              <span className="rounded-sm px-1 py-0.5 text-loki-fg">{formatBytes(file.bytes)}</span>
            </>
          )}
        </div>
      </header>
      <Prose content={content} loadingView={loadingView} empty="Nothing to show here (binary, too large, or gone)" />
    </Pane>
  );
}
