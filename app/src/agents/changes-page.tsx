import { BrainIcon, ClockIcon, FilesIcon, GitCommitHorizontalIcon, HistoryIcon, UserIcon, WrenchIcon } from "lucide-react";
import type { MemoryCommit } from "../../../core/frame-types.ts";
import { Chip, Meta, sentence } from "../components";
import { ago } from "../shared/ago";
import type { ContentRow } from "../shell/content-list";
import type { FilterPill } from "../shell/filter-pills";
import { Pane } from "./bits";
import type { ReadingState } from "./use-reading";

export type ChangeFilter = "all" | "reflection" | "doctor";

export const passAuthor = (author: string | null | undefined): "reflection" | "doctor" | null =>
  /reflection/i.test(author ?? "") ? "reflection" : /doctor/i.test(author ?? "") ? "doctor" : null;

const filesSaid = (files: readonly string[]): string => (files.length === 0 ? "Merge" : files.length === 1 ? files[0] : `${files.length} files`);

export function filterChanges(log: readonly MemoryCommit[], filter: ChangeFilter, query = ""): MemoryCommit[] {
  const q = query.trim().toLowerCase();
  return log
    .filter((c) => filter === "all" || passAuthor(c.author) === filter)
    .filter(
      (c) =>
        !q ||
        c.message.toLowerCase().includes(q) ||
        c.sha.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q) ||
        c.files.some((f) => f.toLowerCase().includes(q)),
    );
}

export function changePills(log: readonly MemoryCommit[], chosen: ChangeFilter): Array<FilterPill<ChangeFilter>> {
  const pills: Array<FilterPill<ChangeFilter>> = [{ value: "all", label: "All", icon: HistoryIcon }];
  if (chosen === "reflection" || log.some((c) => passAuthor(c.author) === "reflection")) {
    pills.push({ value: "reflection", label: "Reflection", icon: BrainIcon });
  }
  if (chosen === "doctor" || log.some((c) => passAuthor(c.author) === "doctor")) {
    pills.push({ value: "doctor", label: "Doctor", icon: WrenchIcon });
  }
  return pills;
}

export function changeRows(log: readonly MemoryCommit[]): ContentRow[] {
  return log.map((c) => {
    const pass = passAuthor(c.author);
    return {
      id: c.sha,
      title: c.message,
      preview: filesSaid(c.files),
      time: ago(c.at),
      flags: pass ? <span className="loki-meta">{sentence(pass)}</span> : undefined,
    };
  });
}

export function ChangesPage({ commit, reading }: { commit: MemoryCommit; reading: ReadingState }) {
  return (
    <Pane>
      <CommitView commit={commit} reading={reading} />
    </Pane>
  );
}

export function CommitView({ commit, reading }: { commit: MemoryCommit; reading: ReadingState }) {
  const { content, loadingView } = reading;
  const pass = passAuthor(commit.author);
  return (
    <div className="grid gap-6">
      <header className="border-b border-loki-border pb-4">
        <h2 className="m-0 wrap-anywhere text-2xl font-bold leading-snug text-loki-fg">{commit.message}</h2>
        <div className="mt-4 grid grid-cols-[112px_minmax(0,1fr)] items-center gap-x-3 gap-y-1 text-xs">
          <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
            <GitCommitHorizontalIcon className="size-3.5" aria-hidden />
            <span>Commit</span>
          </span>
          <span className="loki-mono rounded-sm px-1 py-0.5 text-loki-fg">{commit.sha.slice(0, 8)}</span>
          {(pass || commit.author) && (
            <>
              <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
                <UserIcon className="size-3.5" aria-hidden />
                <span>Author</span>
              </span>
              <span className="inline-flex items-center gap-2 rounded-sm px-1 py-0.5 text-loki-fg">
                {pass ? (
                  <Chip static tag>
                    {sentence(pass)}
                  </Chip>
                ) : (
                  commit.author
                )}
              </span>
            </>
          )}
          <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
            <ClockIcon className="size-3.5" aria-hidden />
            <span>Committed</span>
          </span>
          <span className="rounded-sm px-1 py-0.5 text-loki-fg" title={new Date(commit.at).toLocaleString()}>
            {ago(commit.at)}
          </span>
          <span className="inline-flex items-center gap-2 py-0.5 text-loki-muted">
            <FilesIcon className="size-3.5" aria-hidden />
            <span>Changed</span>
          </span>
          <span className="rounded-sm px-1 py-0.5 text-loki-fg">{loadingView ? `${filesSaid(commit.files)} · Loading…` : filesSaid(commit.files)}</span>
        </div>
      </header>
      {content === null && !loadingView && <Meta wrap>Nothing to show here</Meta>}
      {content !== null && (
        <div className="rounded-md border border-loki-border bg-loki-panel px-4 py-3">
          <Diff text={content} />
        </div>
      )}
    </div>
  );
}

export function Diff({ text }: { text: string }) {
  return (
    <pre
      className="loki-mono"
      style={{
        margin: 0,
        fontSize: "var(--text-xs)",
        lineHeight: 1.5,
        whiteSpace: "pre-wrap",
        overflowWrap: "anywhere",
      }}
    >
      {text.split("\n").map((line, i) => {
        const color =
          line.startsWith("+") && !line.startsWith("+++")
            ? "var(--loki-positive)"
            : line.startsWith("-") && !line.startsWith("---")
              ? "var(--loki-negative)"
              : line.startsWith("@@")
                ? "var(--loki-accent)"
                : line.startsWith("diff ") || line.startsWith("index ") || line.startsWith("+++") || line.startsWith("---")
                  ? "var(--loki-muted)"
                  : "var(--loki-fg)";
        return (
          <div key={i} style={{ color }}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}
