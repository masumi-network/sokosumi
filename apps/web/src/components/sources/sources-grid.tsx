import type { TaskFileStatus as TaskFileStatusType } from "@sokosumi/core-client";
import { BlobStatus } from "@sokosumi/core-client";
import { FileIcon } from "lucide-react";
import { FileChipWithMetadata } from "@/components/jobs/job-details/file-chip-with-metadata";
import { TaskFileStatusBadge } from "@/components/tasks/task-file-status-badge";
import { Favicon } from "@/components/ui/favicon";
import { getBlobUrl } from "@/lib/helpers/blob";
import { cn } from "@/lib/utils";
import { buildFaviconCandidates, getHostname } from "@/lib/utils/url";

export interface BlobLike {
  id: string;
  sourceUrl: string;
  status: BlobStatus;
  name?: string | null;
  fileUrl?: string | null;
  mimeType?: string | null;
  size?: number | bigint | null;
}

export interface LinkLike {
  id: string;
  url: string;
  title?: string | null;
}

export interface SourcesGridProps {
  title: string;
  blobs?: BlobLike[];
  links?: LinkLike[];
  className?: string;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function SourcesGrid(props: SourcesGridProps) {
  const { title, blobs = [], links = [], className } = props;

  return (
    <div className={cn("mt-2", className)}>
      <h3 className="text-foreground mb-1 text-sm font-semibold">{title}</h3>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-2">
        {blobs.map((blob) => (
          <FileItemChip key={blob.id} blob={blob} />
        ))}
        {links.map((link) => {
          const label = link.title ?? getHostname(link.url) ?? link.url;
          if (!isSafeHttpUrl(link.url)) {
            return (
              <div
                key={link.id}
                className="inline-flex w-full max-w-full items-center gap-3 rounded-md border p-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{label}</div>
                </div>
              </div>
            );
          }

          return (
            <a
              key={link.id}
              href={link.url}
              target="_blank"
              rel="noreferrer noopener"
              className="press hover:bg-accent focus-visible:ring-ring focus-visible:ring-2 inline-flex w-full max-w-full items-center gap-3 rounded-md border p-2 transition-[color,background-color,border-color,transform] outline-none"
            >
              <div className="bg-card-background relative size-4 shrink-0 items-center justify-center overflow-hidden rounded">
                <Favicon
                  sources={buildFaviconCandidates(link.url)}
                  alt={link.title ?? link.url}
                />
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{label}</div>
              </div>
            </a>
          );
        })}
      </div>
    </div>
  );
}

function FileItemChip({ blob }: { blob: BlobLike }) {
  if (blob.status !== BlobStatus.READY) {
    const taskFileStatus = blob.status as TaskFileStatusType;
    return (
      <div className="inline-flex items-center gap-2 rounded-md border p-2">
        <div className="inline-flex items-center justify-center">
          <FileIcon className="text-muted-foreground size-4" />
        </div>
        <span className="text-foreground w-full truncate text-sm">
          {blob.name ?? getBlobUrl(blob)}
        </span>
        <div className="inline-flex justify-end">
          <TaskFileStatusBadge status={taskFileStatus} />
        </div>
      </div>
    );
  }

  return (
    <FileChipWithMetadata
      url={getBlobUrl(blob)}
      fileName={blob.name}
      mediaType={blob.mimeType}
      size={blob.size}
      sizeClass="size-4"
      variant="single-line"
    />
  );
}
