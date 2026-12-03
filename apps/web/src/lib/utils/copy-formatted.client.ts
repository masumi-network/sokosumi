import { markdownToSafeHtml } from "@/lib/utils/sanitizeMarkdown";

/** YAML front matter at the very top of a Markdown file. */
const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n+/;

/**
 * Puts Markdown on the clipboard as rendered HTML, so Gmail, Docs or Word keep headings, links, lists
 * and tables, with the Markdown as plain text for plain editors. Front matter is file metadata, not
 * content, so it stays out. Resolves false where the browser can only copy text. The HTML goes in as
 * a promise so Safari still counts the copy as part of the click.
 */
export async function copyFormatted(markdown: string): Promise<boolean> {
  const body = markdown.replace(FRONT_MATTER, "");
  if (typeof ClipboardItem === "undefined") {
    await navigator.clipboard.writeText(body);
    return false;
  }
  await navigator.clipboard.write([
    new ClipboardItem({
      "text/html": markdownToSafeHtml(body).then(
        (html) => new Blob([html], { type: "text/html" }),
      ),
      "text/plain": new Blob([body], { type: "text/plain" }),
    }),
  ]);
  return true;
}
