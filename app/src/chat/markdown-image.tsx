import { useContext, useState, type AnchorHTMLAttributes, type ComponentProps, type ImgHTMLAttributes } from "react";
import { FileTextIcon } from "lucide-react";
import { defaultUrlTransform } from "react-markdown";
import { defaultRehypePlugins, type Streamdown } from "streamdown";
import { parseDocumentHref } from "../../../core/document-links.ts";
import { OpenDocument } from "./document-context";

export function isRemoteImage(src: string, base: string = location.href): boolean {
  try {
    const u = new URL(src, base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.origin === new URL(base).origin) return false;
    return !["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

export function MarkdownImage({ src, alt }: ImgHTMLAttributes<HTMLImageElement>) {
  const [shown, setShown] = useState(false);
  if (typeof src !== "string" || !src) return null;
  if (shown || !isRemoteImage(src)) return <img src={src} alt={alt ?? ""} referrerPolicy="no-referrer" className="h-auto max-w-full rounded-md" />;
  let host = src;
  try {
    host = new URL(src).host;
  } catch {}
  return (
    <button
      type="button"
      className="my-0.5 max-w-full cursor-pointer truncate rounded-md border border-dashed border-loki-border bg-transparent px-2 py-0.5 font-sans text-xs text-loki-muted hover:border-loki-muted hover:text-loki-fg"
      title={src}
      onClick={() => setShown(true)}
    >
      Image from {host}
      {alt ? ` · ${alt}` : ""} · show
    </button>
  );
}

export function MarkdownLink({ href, children, title, className }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  const openDocument = useContext(OpenDocument);
  const parsed = typeof href === "string" ? parseDocumentHref(href) : null;
  if (href && openDocument && parsed) {
    return (
      <a
        href={href}
        data-doc-link="true"
        title={title ?? parsed.path}
        className={className ? `inline-flex items-center gap-1 ${className}` : "inline-flex items-center gap-1"}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          openDocument({
            path: parsed.path,
            anchor: parsed.anchor,
            label: typeof children === "string" ? children : null,
          });
        }}
      >
        <FileTextIcon className="size-3.5 flex-none" aria-hidden="true" />
        {children}
      </a>
    );
  }
  if (href?.startsWith("#")) {
    return (
      <a href={href} title={title} className={className}>
        {children}
      </a>
    );
  }
  return (
    <a href={href} title={title} className={className} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

export function lokiUrlTransform(url: string): string {
  return /^file:/i.test(url.trim()) ? url.trim() : defaultUrlTransform(url);
}

function withFileProtocol(sanitizePlugin: unknown): ComponentProps<typeof Streamdown>["rehypePlugins"] {
  interface Schema {
    protocols?: { href?: string[] };
  }
  const raw = defaultRehypePlugins.raw;
  const harden = defaultRehypePlugins.harden;
  if (!Array.isArray(sanitizePlugin) || sanitizePlugin.length < 2) {
    return [raw, defaultRehypePlugins.sanitize, harden];
  }
  const [pluginFn, schema] = sanitizePlugin as [unknown, Schema];
  const href = schema.protocols?.href ?? [];
  const nextSchema = {
    ...schema,
    protocols: {
      ...schema.protocols,
      href: href.includes("file") ? href : [...href, "file"],
    },
  };
  return [raw, [pluginFn, nextSchema], harden] as ComponentProps<typeof Streamdown>["rehypePlugins"];
}

export const STREAMDOWN_REHYPE_PLUGINS = withFileProtocol(defaultRehypePlugins.sanitize);

export const MARKDOWN_COMPONENTS = { img: MarkdownImage, a: MarkdownLink } as const;
