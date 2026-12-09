import { getUrlBasename, linkifyBareDomainsInMarkdown } from "@sokosumi/utils";
import Link from "next/link";
import {
  type ComponentPropsWithoutRef,
  type ComponentPropsWithRef,
  type ReactNode,
  useMemo,
  useState,
} from "react";
import ReactMarkdown, {
  type Components,
  type ExtraProps,
} from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkBreaks from "remark-breaks";
import remarkEmoji from "remark-emoji";
import remarkGfm from "remark-gfm";
import { ContactMentionCard } from "@/components/contact-mention-card";
import { contactMentionTarget } from "@/components/contact-mention-target";
import { rehypeSearchTermHighlight } from "@/components/markdown-highlight";
import { markdownHighlightThemeCss } from "@/components/markdown-highlight-theme";
import { rehypeMarkdownCodeHighlight } from "@/components/markdown-highlighter";
import { remarkRestoreInlineCodeEntities } from "@/components/markdown-inline-code";
import { prepareMermaidMarkdown } from "@/components/mermaid/markdown-mermaid";
import { MermaidBlock } from "@/components/mermaid/mermaid-block";
import { ConnectLinkButton } from "@/components/soko-bot/connect-link-button";
import { connectLinkTarget } from "@/components/soko-bot/connect-link-target";
import { useRememberedImageSize } from "@/hooks/use-remembered-image-size";
import { cn } from "@/lib/utils";
import { normalizeLooseInlineMarkdown } from "@/lib/utils/composer-markdown-dom";
import {
  isAudioUrl,
  isInlineImageUrl,
  isVideoUrl,
  stripForcedDownloadParam,
} from "@/lib/utils/file-preview";
import {
  markdownHastSchema,
  sanitizeMarkdown,
} from "@/lib/utils/sanitizeMarkdown";

interface AutolinkNode {
  type: string;
  url?: string;
  value?: string;
  children?: AutolinkNode[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
}

// Only GFM bare links retain sanitize-html's ampersands as literal entities.
// Explicit links, HTML attributes and code keep their existing decoding rules.
function remarkBareUrlAmpersands() {
  return (tree: AutolinkNode, file: { value: unknown }) => {
    const source = String(file.value);
    function visit(parent: AutolinkNode) {
      parent.children?.forEach((node, index) => {
        const start = node.position?.start?.offset;
        let end = node.position?.end?.offset;
        if (
          node.type === "link" &&
          start !== undefined &&
          end !== undefined &&
          /^(?:https?:\/\/|www\.)/i.test(source.slice(start, end))
        ) {
          node.url = node.url?.replaceAll("&amp;", "&");
          const label = node.children?.[0];
          if (label?.type !== "text") return;
          label.value = label.value?.replaceAll("&amp;", "&");
          // GFM places a terminal &amp; in the following text node. Reattach
          // the query delimiter that was only split because of HTML escaping.
          const next = parent.children?.[index + 1];
          while (
            source.startsWith("&amp;", end) &&
            next?.type === "text" &&
            next.value?.startsWith("&")
          ) {
            node.url += "&";
            label.value += "&";
            next.value = next.value.slice(1);
            end += "&amp;".length;
          }
          return;
        }
        if (node.type !== "link") visit(node);
      });
    }
    visit(tree);
  };
}

function isInternalAppPath(href: string | undefined): href is string {
  return Boolean(href?.startsWith("/") && !href.startsWith("//"));
}

function isSokosumiLink(href: string | undefined): boolean {
  if (!href || href.startsWith("#")) return true;
  if (isInternalAppPath(href)) return true;
  try {
    const url = new URL(href, "https://sokosumi.com");
    const host = url.hostname.toLowerCase();
    return (
      host === "localhost" ||
      host.endsWith(".sokosumi.com") ||
      host === "sokosumi.com"
    );
  } catch {
    return false;
  }
}

function markdownCodeText(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map(markdownCodeText).join("");
  }
  return "";
}

function markdownCodeHasElements(children: ReactNode): boolean {
  if (Array.isArray(children)) {
    return children.some(
      (child) => typeof child === "object" && child !== null,
    );
  }
  return typeof children === "object" && children !== null;
}

function isMarkdownInlineCode(
  className: string | undefined,
  children: ReactNode,
): boolean {
  if (className?.includes("language-")) {
    return false;
  }
  if (markdownCodeHasElements(children)) {
    return false;
  }
  return !markdownCodeText(children).includes("\n");
}

function toDisplayMarkdown(source: string) {
  const normalized = normalizeLooseInlineMarkdown(source);
  const sanitized = sanitizeMarkdown(normalized);
  // Display-only: bare domains become links; stored message text stays plain.
  return linkifyBareDomainsInMarkdown(sanitized);
}

interface MarkdownProps {
  children: string;
  className?: string | undefined;
  highlightTerm?: string | undefined;
  components?: Components;
  enableMermaid?: boolean;
  /**
   * Shows a bare image URL as the image it links to. Fetches the URL, so only
   * settled chat messages turn it on: never a streaming reply's partial URL.
   */
  embedImageLinks?: boolean;
}

/**
 * Sized from its last load, so a row that scrolls back into a virtualized
 * list does not grow by the image a frame after it mounts.
 */
function MarkdownImage({
  src,
  alt,
  ...props
}: Omit<ComponentPropsWithoutRef<"img">, "src"> & {
  src?: Blob | string;
}) {
  const size = useRememberedImageSize(
    typeof src === "string" ? src : undefined,
  );
  return (
    <img
      src={typeof src === "string" ? src : undefined}
      alt={alt}
      className="h-auto max-w-full rounded-lg"
      {...props}
      {...size}
    />
  );
}

interface HastLinkNode {
  type?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastLinkNode[];
  position?: { start?: { offset?: number } };
}

// Marks links typed as a bare URL (or `<url>`) whose target is an image. The
// source syntax decides, not label === href: `[url](url)` is a labelled link,
// and a raw-Unicode URL's href is percent-encoded while its label is not.
function rehypeMarkBareImageLinks() {
  return (tree: HastLinkNode, file: { value: unknown }) => {
    const source = String(file.value);
    function visit(node: HastLinkNode) {
      const start = node.position?.start?.offset;
      const href = node.properties?.href;
      if (
        node.tagName === "a" &&
        start !== undefined &&
        typeof href === "string" &&
        /^<?https?:\/\//i.test(source.slice(start, start + 9)) &&
        isInlineImageUrl(href)
      ) {
        node.properties = { ...node.properties, dataBareImageLink: true };
      }
      node.children?.forEach(visit);
    }
    visit(tree);
  };
}

function BareImageLink({
  href,
  children,
  className,
  sameTab,
  ...props
}: Omit<ComponentPropsWithoutRef<"a">, "href"> & {
  href: string;
  sameTab: boolean;
}) {
  const [failedHref, setFailedHref] = useState<string | null>(null);
  const failed = failedHref === href;

  return (
    <a
      href={href}
      {...props}
      className={cn(className, !failed && "inline-block")}
      {...(sameTab ? {} : { target: "_blank", rel: "noopener noreferrer" })}
    >
      {failed ? (
        children
      ) : (
        <MarkdownImage
          src={href}
          alt={getUrlBasename(href) ?? href}
          onError={() => setFailedHref(href)}
        />
      )}
    </a>
  );
}

/** A Markdown table that scrolls sideways inside its own frame. A replacement `table` component reuses it. */
export function MarkdownTable({
  children,
  className,
  node: _node,
  ...props
}: ComponentPropsWithRef<"table"> & ExtraProps) {
  return (
    <div className="app-scrollbar border-border my-3 overflow-x-auto rounded-md border">
      <table
        {...props}
        className={cn(
          "w-max min-w-full caption-bottom border-collapse text-sm [&_:is(td,th)]:max-w-md",
          className,
        )}
      >
        {children}
      </table>
    </div>
  );
}

/** The app's prose look. A second renderer reuses it to match this one. */
export const MARKDOWN_PROSE_CLASS =
  "[&_pre]:app-scrollbar wrap-anywhere prose prose-sm prose-headings:mt-4 prose-headings:mb-2 prose-headings:font-semibold prose-headings:tracking-tight prose-headings:text-foreground prose-h1:text-lg prose-h2:text-base prose-h3:text-sm prose-h4:text-sm prose-h5:text-sm prose-h6:text-sm prose-p:my-2 prose-p:leading-relaxed prose-p:text-foreground prose-strong:font-bold prose-strong:text-foreground prose-em:italic prose-ul:my-2 prose-ul:list-disc prose-ul:ps-6 prose-ol:my-2 prose-ol:list-decimal prose-ol:ps-6 prose-li:my-1 prose-li:ps-1 prose-li:marker:text-muted-foreground prose-li:text-foreground prose-a:text-foreground prose-a:font-medium prose-a:underline prose-a:underline-offset-4 prose-a:decoration-foreground prose-pre:my-3 prose-pre:rounded-md prose-pre:border prose-pre:border-border prose-pre:bg-card-background prose-pre:px-4 prose-pre:py-3 prose-pre:text-sm prose-pre:leading-6 prose-pre:font-normal prose-pre:[tab-size:2] prose-pre:[text-wrap:pretty] prose-blockquote:my-3 prose-hr:my-4 prose-hr:border-border prose-hr:border-t prose-hr:border-b-0 prose-table:my-0 prose-thead:border-b prose-thead:border-border prose-th:bg-card-background prose-th:px-3 prose-th:py-2 prose-th:text-left prose-th:font-medium prose-th:text-foreground prose-th:wrap-break-word prose-td:px-3 prose-td:py-2 prose-td:align-top prose-td:text-foreground prose-td:wrap-break-word prose-tr:border-b prose-tr:border-border prose-tr:last:border-b-0 max-w-none dark:prose-invert [&_u]:underline [&_s]:line-through [&_del]:line-through [&_strike]:line-through [&_pre]:max-w-full [&_pre]:overflow-x-auto";

export default function Markdown({
  children,
  className,
  highlightTerm,
  components: extraComponents,
  enableMermaid = false,
  embedImageLinks = false,
}: MarkdownProps) {
  const defaultComponents: Components = useMemo(
    () => ({
      pre: ({ node, children, ...props }) => {
        const source = node?.properties?.["data-mermaid-source"];
        if (enableMermaid && typeof source === "string") {
          return (
            <MermaidBlock
              source={source}
              complete={node?.properties?.["data-mermaid-complete"] === true}
              overLimit={node?.properties?.["data-mermaid-limit"] === true}
            />
          );
        }
        return <pre {...props}>{children}</pre>;
      },
      a: ({ href, children, className, node, ...props }) => {
        const classNames = cn(
          "wrap-anywhere [overflow-wrap:anywhere]",
          className,
        );
        const connect = connectLinkTarget(href);
        if (connect) {
          return (
            <ConnectLinkButton target={connect}>{children}</ConnectLinkButton>
          );
        }
        const sameTab = isSokosumiLink(href);
        if (href && node?.properties?.dataBareImageLink === true) {
          return (
            <BareImageLink
              href={href}
              className={classNames}
              sameTab={sameTab}
              {...props}
            >
              {children}
            </BareImageLink>
          );
        }
        const link = isInternalAppPath(href) ? (
          <Link href={href} className={classNames} {...props}>
            {children}
          </Link>
        ) : (
          <a
            href={href}
            {...props}
            className={classNames}
            {...(sameTab
              ? {}
              : { target: "_blank", rel: "noopener noreferrer" })}
          >
            {children}
          </a>
        );
        const contact = contactMentionTarget(href);
        return contact ? (
          <ContactMentionCard target={contact} fallback={link}>
            {children}
          </ContactMentionCard>
        ) : (
          link
        );
      },
      img: ({ src, alt, ...props }) => {
        const srcString = typeof src === "string" ? src : undefined;
        if (srcString && isVideoUrl(srcString)) {
          const mediaSrc = stripForcedDownloadParam(srcString);
          return (
            <video
              src={mediaSrc}
              controls
              playsInline
              preload="metadata"
              className="h-auto w-full max-w-full rounded-lg"
              aria-label={alt || undefined}
            />
          );
        }
        if (srcString && isAudioUrl(srcString)) {
          const mediaSrc = stripForcedDownloadParam(srcString);
          return (
            <audio
              src={mediaSrc}
              controls
              preload="metadata"
              className="w-full max-w-full"
              aria-label={alt || undefined}
            />
          );
        }
        return <MarkdownImage src={src} alt={alt} {...props} />;
      },
      video: ({ children, src, autoPlay: _autoPlay, ...props }) => {
        const srcString =
          typeof src === "string" ? stripForcedDownloadParam(src) : src;
        return (
          <video
            {...props}
            src={srcString}
            className="h-auto w-full max-w-full rounded-lg"
            controls
            playsInline
            preload="metadata"
          >
            {children}
          </video>
        );
      },
      audio: ({ children, src, autoPlay: _autoPlay, ...props }) => {
        const srcString =
          typeof src === "string" ? stripForcedDownloadParam(src) : src;
        return (
          <audio
            {...props}
            src={srcString}
            className="w-full max-w-full"
            controls
            preload="metadata"
          >
            {children}
          </audio>
        );
      },
      table: MarkdownTable,
      // Typography plugin paints `content: open-quote` on `blockquote p`.
      // `quotes-none` alone does not kill it; blank the pseudo elements.
      blockquote: ({ children, className, node: _node, ...props }) => (
        <blockquote
          className={cn(
            "border-input text-muted-foreground border-l-2 pl-3 not-italic quotes-none",
            "[&_p]:text-muted-foreground [&_p]:before:content-none [&_p]:after:content-none",
            className,
          )}
          {...props}
        >
          {children}
        </blockquote>
      ),
      code: ({ className, children, ...props }) => {
        if (isMarkdownInlineCode(className, children)) {
          return (
            <code
              {...props}
              className={cn(
                "bg-muted text-foreground rounded px-1 py-0.5 font-mono text-xs wrap-break-word",
                "before:content-none after:content-none",
                className,
              )}
            >
              {children}
            </code>
          );
        }

        return (
          <code {...props} className={className}>
            {children}
          </code>
        );
      },
    }),
    [enableMermaid],
  );

  const components = useMemo(
    () =>
      extraComponents
        ? { ...defaultComponents, ...extraComponents }
        : defaultComponents,
    [defaultComponents, extraComponents],
  );

  // The parse runs inside ReactMarkdown's render, so the element is memoized
  // and handed back unchanged while the source and components hold. React
  // then skips that subtree, and a state change elsewhere on the page no
  // longer re-parses every message on screen. A room transcript with a
  // hundred or two messages felt that on every keystroke and every jump.
  const rendered = useMemo(() => {
    const mermaid = enableMermaid
      ? prepareMermaidMarkdown({
          source: children,
          transform: toDisplayMarkdown,
        })
      : undefined;
    const displayMarkdown = mermaid?.markdown ?? toDisplayMarkdown(children);
    return (
      <ReactMarkdown
        remarkPlugins={[
          remarkBreaks,
          remarkGfm,
          remarkBareUrlAmpersands,
          [remarkEmoji, { emoticon: true }],
          remarkRestoreInlineCodeEntities,
        ]}
        // The sanitizer sits directly behind `rehype-raw`, ahead of the
        // plugins that add our own elements, classes and data attributes.
        rehypePlugins={[
          rehypeRaw,
          [rehypeSanitize, markdownHastSchema],
          ...(mermaid ? [mermaid.rehypeMermaid] : []),
          // Before the code highlighter, while a fence is still one text node.
          [rehypeSearchTermHighlight, highlightTerm],
          rehypeMarkdownCodeHighlight,
          // After the sanitizer, so raw HTML cannot set the marker itself.
          ...(embedImageLinks ? [rehypeMarkBareImageLinks] : []),
        ]}
        components={components}
      >
        {displayMarkdown}
      </ReactMarkdown>
    );
  }, [children, components, highlightTerm, enableMermaid, embedImageLinks]);

  return (
    <div className={cn(MARKDOWN_PROSE_CLASS, className)}>
      <style href="sokosumi-markdown-highlight" precedence="default">
        {markdownHighlightThemeCss}
      </style>
      {rendered}
    </div>
  );
}
