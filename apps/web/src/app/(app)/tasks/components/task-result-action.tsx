"use client";

import { ArrowRight, Loader2 } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { TaskResultDownload } from "./task-result-download";

export function AnimatedTaskActivityRow({ children }: { children: ReactNode }) {
  return (
    <div
      className={[
        "overflow-hidden",
        "transition-[max-height,opacity,translate,transform]",
        "duration-300",
        "ease-out",
        "max-h-[600px]",
        "translate-y-0",
        "opacity-100",
        "starting:max-h-0",
        "starting:-translate-y-2",
        "starting:opacity-0",
        "motion-reduce:transition-none",
        "motion-reduce:starting:translate-y-0",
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
 * says that the work is done, so an export of that comment holds no result. A plain result offers its export.
 */
export function TaskResultAction({
  link,
  markdown,
  fileName,
}: {
  link?: { href: string; label: string };
  markdown: string;
  fileName: string;
}) {
  if (!link)
    return <TaskResultDownload markdown={markdown} fileName={fileName} />;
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
