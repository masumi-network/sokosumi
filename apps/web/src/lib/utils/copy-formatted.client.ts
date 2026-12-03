import { markdownToSafeHtml } from "@/lib/utils/sanitizeMarkdown";

/**
 * Puts Markdown on the clipboard as rendered HTML, so Gmail, Docs or Word keep headings, links, lists
 * and tables, with the Markdown as plain text for plain editors. Resolves false where the browser can
 * only copy text. The HTML goes in as a promise so Safari still counts the copy as part of the click.
 */
export async function copyFormatted(markdown: string): Promise<boolean> {
  if (typeof ClipboardItem === "undefined") {
    await navigator.clipboard.writeText(markdown);
    return false;
  }
  await navigator.clipboard.write([
    new ClipboardItem({
      "text/html": markdownToSafeHtml(markdown).then(
        (html) => new Blob([html], { type: "text/html" }),
      ),
      "text/plain": new Blob([markdown], { type: "text/plain" }),
    }),
  ]);
  return true;
}
