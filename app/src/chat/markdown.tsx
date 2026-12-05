import { FileTextIcon } from "lucide-react";
import { useContext, useState, type AnchorHTMLAttributes, type ComponentProps, type ComponentType, type ImgHTMLAttributes, type JSX } from "react";
import { defaultRehypePlugins, Streamdown } from "streamdown";
import { parseDocumentHref } from "../../../core/document-links.ts";
import { OpenDocument } from "./document-context";

type StreamdownProps = ComponentProps<typeof Streamdown>;

interface HastText {
  type: "text";
  value: string;
}

interface HastElement {
  type: "element";
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastChild[];
}

interface HastOther {
  type: string;
  children?: HastChild[];
}

type HastChild = HastElement | HastText | HastOther;

interface HastRoot {
  type: string;
  children?: HastChild[];
}

const WINDOWS_DRIVE_HREF = /^[A-Za-z]:[\\/]/;
const URL_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:", "irc:", "ircs:", "xmpp:"]);
const SAFE_IMAGE_PROTOCOLS = new Set(["http:", "https:", "blob:"]);
const NO_LINK_SAFETY = { enabled: false } as const;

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
  if (parsed && !openDocument) {
    return (
      <span title={title ?? parsed.path} className={className}>
        {children}
      </span>
    );
  }
  if (!href) {
    return <span className={className}>{children}</span>;
  }
  if (href.startsWith("#")) {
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

function normalizeWindowsDriveHref(raw: string): string {
  const trimmed = raw.trim();
  if (!WINDOWS_DRIVE_HREF.test(trimmed)) return raw;
  const hashIdx = trimmed.indexOf("#");
  const pathPart = (hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed).replaceAll("\\", "/");
  const hashPart = hashIdx >= 0 ? trimmed.slice(hashIdx) : "";
  return `file:///${pathPart}${hashPart}`;
}

function isHastElement(node: HastChild): node is HastElement {
  return node.type === "element" && "tagName" in node;
}

function walkChildren(children: ReadonlyArray<HastChild | null | undefined> | undefined, transform: (child: HastChild) => HastChild): HastChild[] | undefined {
  if (!children) return children;
  const next: HastChild[] = [];
  for (const child of children) {
    if (child == null) continue;
    next.push(transform(child));
  }
  return next;
}

function rehypeNormalizeWindowsPaths() {
  const visit = (node: HastChild): HastChild => {
    if (isHastElement(node)) {
      if (node.tagName === "a" && typeof node.properties?.href === "string") {
        const normalized = normalizeWindowsDriveHref(node.properties.href);
        if (normalized !== node.properties.href) {
          node.properties = { ...node.properties, href: normalized };
        }
      }
      node.children = walkChildren(node.children, visit) ?? [];
      return node;
    }
    if ("children" in node && Array.isArray(node.children)) {
      node.children = walkChildren(node.children, visit);
    }
    return node;
  };
  return (tree: HastRoot) => {
    tree.children = walkChildren(tree.children, visit);
  };
}

function spanReplacement(node: HastElement): HastElement {
  return { type: "element", tagName: "span", properties: {}, children: node.children };
}

function sanitizeImageNode(node: HastElement): void {
  const props = node.properties;
  if (!props) return;
  const src = typeof props.src === "string" ? props.src.trim() : "";
  if (!src) {
    delete props.src;
    return;
  }
  if (!URL_SCHEME.test(src)) {
    props.src = src;
    return;
  }
  try {
    const parsed = new URL(src);
    if (SAFE_IMAGE_PROTOCOLS.has(parsed.protocol) || (parsed.protocol === "data:" && /^data:image\//i.test(src))) {
      props.src = parsed.href;
      return;
    }
  } catch {}
  delete props.src;
}

function sanitizeLinkNode(node: HastElement): HastElement {
  const props = node.properties ?? {};
  const href = typeof props.href === "string" ? props.href.trim() : "";
  if (!href) return spanReplacement(node);
  if (href.startsWith("#")) {
    node.properties = { ...props, href };
    return node;
  }
  if (parseDocumentHref(href) !== null) {
    const nextProps: Record<string, unknown> = { ...props, href };
    delete nextProps.target;
    delete nextProps.rel;
    node.properties = nextProps;
    return node;
  }
  try {
    const parsed = new URL(href);
    if (SAFE_LINK_PROTOCOLS.has(parsed.protocol)) {
      node.properties = { ...props, href: parsed.href, target: "_blank", rel: "noopener noreferrer" };
      return node;
    }
  } catch {}
  return spanReplacement(node);
}

function rehypeLokiLinks() {
  const visit = (node: HastChild): HastChild => {
    if (isHastElement(node)) {
      node.children = walkChildren(node.children, visit) ?? [];
      if (node.tagName === "a") return sanitizeLinkNode(node);
      if (node.tagName === "img") {
        sanitizeImageNode(node);
        return node;
      }
      return node;
    }
    if ("children" in node && Array.isArray(node.children)) {
      node.children = walkChildren(node.children, visit);
    }
    return node;
  };
  return (tree: HastRoot) => {
    tree.children = walkChildren(tree.children, visit);
  };
}

function withLokiProtocols(sanitizePlugin: unknown): NonNullable<StreamdownProps["rehypePlugins"]>[number] {
  interface Schema {
    protocols?: { href?: string[]; src?: string[] };
  }
  if (!Array.isArray(sanitizePlugin) || sanitizePlugin.length < 2) {
    return sanitizePlugin as NonNullable<StreamdownProps["rehypePlugins"]>[number];
  }
  const [pluginFn, schema] = sanitizePlugin as [unknown, Schema];
  const href = schema.protocols?.href ?? [];
  const src = schema.protocols?.src ?? [];
  const nextSchema = {
    ...schema,
    protocols: {
      ...schema.protocols,
      href: href.includes("file") ? href : [...href, "file"],
      src: src.includes("data") ? src : [...src, "data"],
    },
  };
  return [pluginFn, nextSchema] as NonNullable<StreamdownProps["rehypePlugins"]>[number];
}

export const LOKI_REHYPE_PLUGINS = [
  defaultRehypePlugins.raw,
  rehypeNormalizeWindowsPaths,
  withLokiProtocols(defaultRehypePlugins.sanitize),
  rehypeLokiLinks,
] as unknown as NonNullable<StreamdownProps["rehypePlugins"]>;

export type LokiMarkdownComponents = {
  [K in keyof JSX.IntrinsicElements]?: ComponentType<JSX.IntrinsicElements[K]> | keyof JSX.IntrinsicElements;
};

export const LOKI_MARKDOWN_COMPONENTS: LokiMarkdownComponents = { img: MarkdownImage, a: MarkdownLink };

export interface LokiMarkdownProps {
  children?: string;
  mode?: "static" | "streaming";
  animating?: boolean;
  animated?: boolean;
  controls?: StreamdownProps["controls"];
  className?: string;
  components?: LokiMarkdownComponents;
}

export function LokiMarkdown({ children = "", mode = "static", animating, animated, controls, className, components }: LokiMarkdownProps) {
  const merged = (components ? { ...LOKI_MARKDOWN_COMPONENTS, ...components } : LOKI_MARKDOWN_COMPONENTS) as StreamdownProps["components"];
  return (
    <Streamdown
      mode={mode}
      isAnimating={animating}
      animated={animated}
      controls={controls}
      rehypePlugins={LOKI_REHYPE_PLUGINS}
      linkSafety={NO_LINK_SAFETY}
      components={merged}
      className={className ? `[&>*:first-child]:mt-0 [&>*:last-child]:mb-0 ${className}` : "[&>*:first-child]:mt-0 [&>*:last-child]:mb-0"}
    >
      {children}
    </Streamdown>
  );
}
