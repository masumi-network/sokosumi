"use client";

import { useSelectedLayoutSegment } from "next/navigation";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * The thread list beside what is open. Whether both fit is a question of the
 * content's width, not the window's: the sidebar takes its part first. Without
 * the room only one shows. Containment starts at md, as in the jobs panes.
 */
export function MailboxPanes({
  title,
  list,
  children,
}: {
  /** The page's name where the list, which holds its title, is hidden. */
  title: string;
  list: ReactNode;
  children: ReactNode;
}) {
  const segment = useSelectedLayoutSegment();
  return (
    <div className="w-full md:@container/mail">
      <div className="flex w-full flex-col gap-4 @4xl/mail:flex-row @4xl/mail:items-start @4xl/mail:gap-6">
        {segment !== null && segment !== "members" ? (
          <h1 className="sr-only @4xl/mail:hidden">{title}</h1>
        ) : null}
        <div
          className={cn(
            "app-scrollbar flex min-w-0 flex-col gap-4 @4xl/mail:sticky @4xl/mail:top-0 @4xl/mail:h-[calc(100dvh-6rem-var(--app-strip-height,0px))] @4xl/mail:w-80 @4xl/mail:flex-none @4xl/mail:overflow-y-auto @6xl/mail:w-96",
            // Managing members is about the Mailbox, not its mail. Hidden, not
            // left out: another tree would drop the drafts Next.js keeps.
            segment !== null &&
              (segment === "members" ? "hidden" : "hidden @4xl/mail:flex"),
          )}
        >
          {list}
        </div>
        <div
          className={cn(
            "flex min-w-0 flex-1 flex-col gap-4",
            segment === null && "hidden @4xl/mail:flex",
          )}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
