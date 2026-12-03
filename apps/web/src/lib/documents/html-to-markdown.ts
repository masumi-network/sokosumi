import { htmlToMarkdown } from "@/lib/utils/composer-markdown-dom";

/** Pasted web, Google Docs or Notion HTML as Markdown. */
export function htmlToMarkdownText(html: string): string {
  const root = document.createElement("div");
  root.innerHTML = html;
  // Scripts and styles in a paste never run here, but they are not text either.
  root.querySelectorAll("script,style,meta,title").forEach((n) => n.remove());
  return htmlToMarkdown(root).trim();
}
