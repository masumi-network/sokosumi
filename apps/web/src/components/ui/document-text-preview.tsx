import { isPlainSourceFilename } from "@sokosumi/utils";
import { FileText } from "lucide-react";

import Markdown from "@/components/markdown";
import { cn } from "@/lib/utils";

/**
 * Renders plain text/markdown content as a real document "page" — a titled
 * sheet with document-grade typography, not a cramped markdown blob. Shared
 * by the offer preview's inline text output and the attachment DocumentViewer's
 * fetched text/markdown files, so both render identically.
 */
export function DocumentTextPreview({
  title,
  content,
  showLetterhead = true,
}: {
  title: string;
  content: string;
  /**
   * Whether to print the document's own name above the body.
   *
   * The offer preview has no other title, so it keeps the letterhead. Inside
   * `DocumentViewer` the dialog header already shows the same icon and the
   * same filename, and printing it again made one document look like two —
   * an outer window with a smaller document card nested inside it.
   */
  showLetterhead?: boolean;
}) {
  return (
    <div className="app-scrollbar bg-card-background size-full overflow-y-auto p-4 md:p-6">
      <article className="bg-background border-border mx-auto max-w-2xl overflow-hidden rounded-xl border shadow-md">
        {showLetterhead ? (
          <div className="border-border flex items-center gap-2.5 border-b px-7 py-3.5 md:px-10">
            <span className="bg-muted text-foreground flex size-7 shrink-0 items-center justify-center rounded-md">
              <FileText className="size-4" aria-hidden />
            </span>
            <p className="text-foreground truncate text-sm font-medium">
              {title}
            </p>
          </div>
        ) : null}
        {/* Document body */}
        <div className="px-7 py-7 md:px-10 md:py-9">
          {isPlainSourceFilename(title) ? (
            <pre className="text-foreground overflow-x-auto font-mono text-sm leading-6 break-words whitespace-pre-wrap">
              {content}
            </pre>
          ) : (
            <Markdown
              className={cn(
                "prose-h2:text-xl prose-h2:mb-3 prose-h2:tracking-tight",
                "prose-h3:text-foreground prose-h3:mt-7 prose-h3:mb-2 prose-h3:text-base",
                "prose-p:text-foreground prose-p:text-base prose-p:leading-7",
                "prose-li:text-foreground prose-li:my-1.5 prose-li:text-base prose-li:leading-7",
                "prose-ul:my-3 prose-ol:my-3 prose-strong:text-foreground",
              )}
            >
              {content}
            </Markdown>
          )}
        </div>
      </article>
    </div>
  );
}
