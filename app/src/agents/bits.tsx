import { LokiMarkdown } from "../chat/markdown";
import { Meta } from "../components";
import { stripFrontmatter } from "../shared/agent-model";

export function Pane({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-0 min-w-0 overflow-y-auto overflow-x-hidden px-5 pt-6 pb-12">
      <div className="mx-auto grid w-full max-w-3xl gap-6">{children}</div>
    </div>
  );
}

export function Prose({ content, loadingView, empty }: { content: string | null; loadingView: boolean; empty: string }) {
  return (
    <>
      {content === null && loadingView && <Meta>Loading…</Meta>}
      {content === null && !loadingView && <div className="loki-meta loki-meta--wrap">{empty}</div>}
      {content !== null && (
        <div className="loki-md wrap-anywhere text-sm leading-relaxed text-loki-fg">
          <LokiMarkdown>{stripFrontmatter(content)}</LokiMarkdown>
        </div>
      )}
    </>
  );
}
