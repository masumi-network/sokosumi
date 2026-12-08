"use client";

import { ArrowRight, Loader2 } from "lucide-react";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { useTaskActivityRowEnter } from "@/hooks/effects/use-task-activity-row-enter";
import { TaskResultDocument } from "./task-result-document";
import { TaskResultDownload } from "./task-result-download";

export function AnimatedTaskActivityRow({ children }: { children: ReactNode }) {
  const isEntered = useTaskActivityRowEnter();
  return (
    <div
      className={[
        "overflow-hidden",
        "transition-[max-height,opacity,transform]",
        "duration-300",
        "ease-out",
        "motion-reduce:transition-none",
        isEntered
          ? "max-h-[600px] translate-y-0 opacity-100"
          : "max-h-0 -translate-y-2 opacity-0",
      ].join(" ")}
    >
      {children}
    </div>
  );
}

/**
 * Shown on a completed SEO task while the worker is still attaching the final report comment and files,
 * so the reader never sees an empty "ready" state without explanation.
 */
export function TaskPendingResultNotice({ message }: { message: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="task-pending-result-notice"
      className="bg-senary border-border text-muted-foreground flex items-center gap-2.5 rounded-lg border px-4 py-3 text-sm"
    >
      <Loader2
        aria-hidden
        className="size-4 shrink-0 animate-spin motion-reduce:animate-none"
      />
      <span>{message}</span>
    </div>
  );
}

/**
 * The action below a Task's done comment. A result with its own page links to it: its done comment only
 * says that the work is done, so an export of that comment holds no result. A plain result offers its export,
 * and Save as document when the reader may add it to the workspace's Files (`source`).
 */
export function TaskResultAction({
  link,
  markdown,
  fileName,
  source,
}: {
  link?: { href: string; label: string };
  markdown: string;
  fileName: string;
  source?: ComponentProps<typeof TaskResultDocument>["source"] | null;
}) {
  if (!link)
    return (
      <div className="flex flex-wrap items-center justify-end gap-1">
        {source ? (
          <TaskResultDocument markdown={markdown} source={source} />
        ) : null}
        <TaskResultDownload markdown={markdown} fileName={fileName} />
      </div>
    );
  return (
    <div className="flex justify-end">
      <Button asChild variant="outline" size="sm">
        <Link href={link.href}>
          {link.label}
          <ArrowRight aria-hidden className="size-4" />
        </Link>
      </Button>
    </div>
  );
}
