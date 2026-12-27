import type { ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";

interface PageHeaderProps {
  title: ReactNode;
  /** Set it when the page moves focus to its title on arrival. */
  titleRef?: Ref<HTMLHeadingElement>;
  /** A mark before the title: a project logo, a mailbox face. */
  lead?: ReactNode;
  /** A state beside the title: a badge, a count. */
  meta?: ReactNode;
  /** The page's buttons. The primary one comes last. */
  actions?: ReactNode;
  /** One `PageSearchField inHeader`, or a field built on it. */
  search?: ReactNode;
  /** The page's ⋯ menu. Always the last control of the first row. */
  menu?: ReactNode;
  tabs?: ReactNode;
  filters?: ReactNode;
  /** List, grid, calendar, map. */
  views?: ReactNode;
  className?: string;
}

/**
 * The head of every page the sidebar opens (DESIGN.md, Page header). Each kind
 * of control has one place, so nothing moves from page to page: the title, then
 * buttons, search and menu at the right end; tabs below, then filters and views.
 *
 * Leave out what cannot work yet: a page with no records passes no search,
 * filters or views.
 */
export function PageHeader({
  title,
  titleRef,
  lead,
  meta,
  actions,
  search,
  menu,
  tabs,
  filters,
  views,
  className,
}: PageHeaderProps) {
  return (
    <header
      data-page-header
      className={cn(
        "@container/page-toolbar flex min-w-0 shrink-0 flex-col gap-3 pb-4",
        className,
      )}
    >
      <div className="flex min-h-10 min-w-0 flex-wrap items-center justify-end gap-2 md:min-h-8">
        <div className="me-auto flex max-w-full min-w-0 items-center gap-2">
          {lead}
          <h1
            ref={titleRef}
            tabIndex={titleRef ? -1 : undefined}
            className="focus-visible:outline-ring min-w-0 truncate rounded-sm text-lg font-semibold focus-visible:outline-2"
          >
            {title}
          </h1>
          {meta}
        </div>
        {actions}
        {search}
        {menu}
      </div>
      {tabs || filters || views ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2 not-has-[>*>*]:hidden">
          {tabs ? (
            // The negative margin gives the focus ring room inside the scroller.
            <div className="-m-1 flex max-w-full min-w-0 overflow-x-auto p-1 [scrollbar-width:none] empty:hidden">
              {tabs}
            </div>
          ) : null}
          {filters || views ? (
            <div className="ms-auto flex max-w-full min-w-0 flex-wrap items-center justify-end gap-2 empty:hidden">
              {filters}
              {views}
            </div>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
