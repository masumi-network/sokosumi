import { ArrowRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { PageHeader } from "@/components/page-header";
import { HOLDER_CLASS, LIST_BOX_CLASS } from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";

export function AgentsTag({ children }: { children: ReactNode }) {
  return (
    <span className="border-border text-muted-foreground rounded-full border px-2 py-0.5 text-xs font-medium">
      {children}
    </span>
  );
}

/** What a section says when it has no cards, in the box they would stand in. */
export function AgentsNote({ children }: { children: ReactNode }) {
  return (
    <p
      className={cn(
        LIST_BOX_CLASS,
        "text-muted-foreground px-4 py-9 text-center text-sm text-pretty",
      )}
    >
      {children}
    </p>
  );
}

/** The page header of one agent: its face, its name and a line about it below. */
export function AgentsPageHeader({
  title,
  subtitle,
  leading,
  tag,
  actions,
}: {
  title: string;
  subtitle: ReactNode;
  leading?: ReactNode;
  tag?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <PageHeader
        title={title}
        lead={leading ? <span className="shrink-0">{leading}</span> : null}
        meta={tag ? <AgentsTag>{tag}</AgentsTag> : null}
        actions={actions}
        className="pb-0"
      />
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        {subtitle}
      </div>
    </div>
  );
}

/** A heading, an optional note and link, and the cards below. */
export function AgentsSection({
  id,
  title,
  note,
  tag,
  action,
  children,
}: {
  id: string;
  title: string;
  note?: string;
  tag?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex items-center gap-2">
            <h2 id={id} className="text-foreground text-base font-semibold">
              {title}
            </h2>
            {tag ? <AgentsTag>{tag}</AgentsTag> : null}
          </div>
          {note ? (
            <p className="text-muted-foreground text-sm text-pretty">{note}</p>
          ) : null}
        </div>
        {action}
      </div>
      <div className={cn(HOLDER_CLASS, "flex flex-col gap-2")}>{children}</div>
    </section>
  );
}

/** A quiet text link beside a section heading, such as "Manage Soko Bots". */
export function AgentsSectionLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-md text-sm font-medium outline-none focus-visible:ring-2"
    >
      {children}
      <ArrowRight aria-hidden className="size-3.5" />
    </Link>
  );
}
