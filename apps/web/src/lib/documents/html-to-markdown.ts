import { htmlToMarkdown } from "@/lib/utils/composer-markdown-dom";

/** Pasted web, Google Docs or Notion HTML as Markdown. */
export function htmlToMarkdownText(html: string): string {
  // A parsed document is inert; an element of the live page is not.
  const root = new DOMParser().parseFromString(html, "text/html").body;
  // Scripts and styles in a paste are not text.
  root.querySelectorAll("script,style,meta,title").forEach((n) => n.remove());
  return htmlToMarkdown(root).trim();
}
