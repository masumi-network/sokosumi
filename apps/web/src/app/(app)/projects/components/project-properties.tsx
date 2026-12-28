import { ExternalLink } from "lucide-react";

import { cn } from "@/lib/utils";
import { getHostname } from "@/lib/utils/url";

export interface ProjectPropertiesLabels {
  title: string;
  identifier: string;
  website: string;
  updated: string;
  created: string;
}

interface ProjectPropertiesProps {
  labels: ProjectPropertiesLabels;
  identifier?: string | null;
  websiteUrl?: string | null;
  updatedAt: string;
  createdAt: string;
  /** The dates with the time. */
  updatedTitle?: string;
  createdTitle?: string;
}

/**
 * The Properties as one quiet line under the tabs, so the content starts on a
 * phone's first screen. "OKA · Updated Nov 21 · Created Nov 21": dates without
 * the time, which their titles hold; one row; a long website shortens with "…".
 */
export function ProjectPropertiesLine({
  labels,
  identifier,
  websiteUrl,
  updatedAt,
  createdAt,
  updatedTitle,
  createdTitle,
  className,
}: ProjectPropertiesProps & { className?: string }) {
  const websiteHostname = websiteUrl ? getHostname(websiteUrl) : null;
  const item = "flex shrink-0 items-center gap-1";

  return (
    <dl
      aria-label={labels.title}
      className={cn(
        "text-muted-foreground flex min-w-0 items-center gap-1 overflow-hidden text-xs whitespace-nowrap",
        "[&>div:not(:first-child)]:before:content-['·']",
        className,
      )}
    >
      {identifier ? (
        <div className={item}>
          <dt className="sr-only">{labels.identifier}</dt>
          <dd className="font-mono uppercase">{identifier}</dd>
        </div>
      ) : null}
      {websiteUrl && websiteHostname ? (
        <div className="flex min-w-0 shrink items-center gap-1">
          <dt className="sr-only">{labels.website}</dt>
          <dd className="min-w-0">
            <a
              href={websiteUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={websiteUrl}
              className="hover:text-foreground hit-area inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="truncate">{websiteHostname}</span>
              <ExternalLink className="size-3 shrink-0" aria-hidden />
            </a>
          </dd>
        </div>
      ) : null}
      <div className={item}>
        <dt>{labels.updated}</dt>
        <dd className="tabular-nums" title={updatedTitle}>
          {updatedAt}
        </dd>
      </div>
      <div className={item}>
        <dt>{labels.created}</dt>
        <dd className="tabular-nums" title={createdTitle}>
          {createdAt}
        </dd>
      </div>
    </dl>
  );
}
