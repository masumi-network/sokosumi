import { PROJECTS_WORKSPACE_SHELL_CLASS } from "@/app/projects/constants";
import { PageHeader } from "@/components/page-header";
import { cn } from "@/lib/utils";

/**
 * The studio as a destination of its own.
 *
 * Deliberately the same card the project workspace and the projects index
 * draw: one surface, one border weight, one gutter. What it does *not* have is
 * a tab strip, because the studio is no longer one area of a project — it is a
 * top-level page that happens to be scoped to a project, the way Tasks and
 * Calendar are.
 *
 * Its head is the one every sidebar page has: the product name, then the
 * project's tools and search at the right end. The project name stays out of
 * it, because the project selector above already says it.
 */
export function StudioPageShell({
  children,
  title,
}: {
  children: React.ReactNode;
  /**
   * The page's name, for a page without the studio in it.
   *
   * The same string the route's metadata puts in the document title.
   * `ImageStudio` draws this header itself, because the tools in it share its
   * state, so a page that renders it leaves the title out and keeps one `h1`.
   */
  title?: string;
}) {
  return (
    // No card: like the task board, the page is the lighter surface and the
    // components sitting on it (composer, images) are the darker ones.
    <div
      className={cn(
        PROJECTS_WORKSPACE_SHELL_CLASS,
        "flex min-h-0 min-w-0 flex-1 flex-col",
      )}
    >
      {title ? <PageHeader title={title} /> : null}
      {children}
    </div>
  );
}
