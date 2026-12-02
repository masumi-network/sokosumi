"use client";

import type { JobSummary } from "@sokosumi/core-client";
import { SokosumiJobStatus } from "@sokosumi/core-client";
import { ChannelProvider, useChannel } from "ably/react";
import { useParams, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  type ReactNode,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { toast } from "sonner";
import { loadMoreOwnedAgentJobs } from "@/app/agents/[agentId]/jobs/actions";
import { JobStatusBadge } from "@/components/jobs/job-status-badge";
import { Button } from "@/components/ui/button";
import { useCoreNetwork } from "@/contexts/core-network-context";
import LazyAblyProvider from "@/contexts/lazy-ably-provider";
import { useAnimationFrameBatch } from "@/hooks/effects/use-animation-frame-batch";
import { jobStatusChannelName } from "@/lib/ably/job-status-channel";
import { jobStatusDataSchema } from "@/lib/ably/schema";
import { cn } from "@/lib/utils";
import { useLocalizedDateTime } from "@/lib/utils/datetime.client";

import { buildJobDayGroups } from "./jobs-list.utils";
import {
  filterJobsByQuery,
  JobsSearch,
  useJobsSearchQuery,
} from "./jobs-search";

const JOB_STATUS_EVENT_NAME = "job_status_data";

interface JobStatusUpdateData {
  jobId: string;
  agentId?: string;
  jobStatus: SokosumiJobStatus;
  jobStatusSettled: boolean;
}

interface JobStatusPatch {
  status: SokosumiJobStatus;
  jobStatusSettled: boolean;
  completedAt?: Date;
}

interface JobsListProps {
  jobs: JobSummary[];
  jobsNextCursor: string | null;
  userId: string;
  agentId: string;
  /** The active Workspace, whose Jobs the list shows; null without one. */
  workspaceId: string | null;
  selectedJobId?: string;
  /** Rendered above the search field. */
  header?: ReactNode;
}

function JobsStatusRealtimeListener({
  channelName,
  onStatusUpdate,
}: {
  channelName: string;
  onStatusUpdate: (updates: JobStatusUpdateData[]) => void;
}) {
  const enqueueStatusUpdate = useAnimationFrameBatch(onStatusUpdate);

  useChannel(channelName, JOB_STATUS_EVENT_NAME, (message) => {
    const parsedResult = jobStatusDataSchema.safeParse(message.data);
    if (!parsedResult.success) {
      console.error("Failed to parse JobStatus from message", {
        channelName,
        messageName: message.name,
        messageData: message.data,
        error: parsedResult.error,
      });
      return;
    }

    enqueueStatusUpdate({
      jobId: parsedResult.data.jobId,
      agentId: parsedResult.data.agentId,
      jobStatus: parsedResult.data.jobStatus,
      jobStatusSettled: parsedResult.data.jobStatusSettled,
    });
  });

  return null;
}

export function JobsList(props: JobsListProps) {
  const network = useCoreNetwork();
  return <NetworkJobsList key={network} {...props} />;
}

function NetworkJobsList({
  jobs,
  jobsNextCursor,
  userId,
  agentId,
  workspaceId,
  selectedJobId,
  header,
}: JobsListProps) {
  const network = useCoreNetwork();
  const t = useTranslations("Components.Jobs.JobsList");
  const { locale } = useLocalizedDateTime();
  const routeParams = useParams<{ jobId?: string }>();
  const router = useRouter();
  /** Older pages loaded via Load more; first page stays the `jobs` prop (R7). */
  const [appendedJobs, setAppendedJobs] = useState<JobSummary[]>([]);
  /** `undefined` = still using SSR/prop cursor; after load-more, own the cursor. */
  const [loadMoreCursor, setLoadMoreCursor] = useState<
    string | null | undefined
  >(undefined);
  const [statusPatches, setStatusPatches] = useState(
    () => new Map<string, JobStatusPatch>(),
  );
  const { searchValue, handleInputChange, handleClear } = useJobsSearchQuery();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [isLoadingMore, startLoadMoreTransition] = useTransition();
  const activeJobId = selectedJobId ?? routeParams.jobId;

  const nextCursor =
    loadMoreCursor === undefined ? jobsNextCursor : loadMoreCursor;

  const localJobs = useMemo(() => {
    const firstPageIds = new Set(jobs.map((job) => job.id));
    const older = appendedJobs.filter((job) => !firstPageIds.has(job.id));
    const merged = [...jobs, ...older];
    if (statusPatches.size === 0) {
      return merged;
    }
    return merged.map((job) => {
      const patch = statusPatches.get(job.id);
      if (!patch) {
        return job;
      }
      return {
        ...job,
        status: patch.status,
        jobStatusSettled: patch.jobStatusSettled,
        ...(patch.completedAt !== undefined && job.completedAt === null
          ? { completedAt: patch.completedAt }
          : {}),
      };
    });
  }, [jobs, appendedJobs, statusPatches]);

  const filteredJobs = useMemo(
    () => filterJobsByQuery(localJobs, searchValue),
    [localJobs, searchValue],
  );

  const query = searchValue.trim();
  const isMiss =
    query !== "" && localJobs.length > 0 && filteredJobs.length === 0;

  const dayGroups = useMemo(
    () => buildJobDayGroups(filteredJobs, locale),
    [filteredJobs, locale],
  );

  const channelName = workspaceId
    ? jobStatusChannelName(workspaceId, userId)
    : null;

  function handleStatusUpdate(received: JobStatusUpdateData[]) {
    // The channel carries every Job of the Workspace, other Agents' too.
    const listedJobIds = new Set(localJobs.map((job) => job.id));
    const updates = received.filter(
      (update) => listedJobIds.has(update.jobId) || update.agentId === agentId,
    );
    if (updates.length === 0) {
      return;
    }
    // A Job of this Agent the list does not hold yet: its status is kept for
    // the row, and the list is read again so the row comes from Core.
    if (updates.some((update) => !listedJobIds.has(update.jobId))) {
      router.refresh();
    }

    const completedAtFallback = new Date();
    setStatusPatches((prev) => {
      const next = new Map(prev);
      for (const update of updates) {
        const existing = next.get(update.jobId);
        const statusUnchanged = existing?.status === update.jobStatus;
        const settledUnchanged =
          existing?.jobStatusSettled === update.jobStatusSettled;
        if (existing && statusUnchanged && settledUnchanged) {
          continue;
        }
        next.set(update.jobId, {
          status: update.jobStatus,
          jobStatusSettled: update.jobStatusSettled,
          ...(update.jobStatus === SokosumiJobStatus.COMPLETED
            ? { completedAt: existing?.completedAt ?? completedAtFallback }
            : {}),
        });
      }
      return next;
    });
  }

  function handleJobClick(job: JobSummary) {
    const qs = new URLSearchParams(window.location.search).toString();
    const base = `/agents/${job.agentId}/jobs/${job.id}`;
    router.push(qs ? `${base}?${qs}` : base);
  }

  function handleLoadMore() {
    if (!nextCursor || isLoadingMore) {
      return;
    }
    const cursor = nextCursor;
    startLoadMoreTransition(async () => {
      try {
        const result = await loadMoreOwnedAgentJobs(agentId, cursor, network);
        setAppendedJobs((prev) => {
          const existingIds = new Set([
            ...jobs.map((job) => job.id),
            ...prev.map((job) => job.id),
          ]);
          const unique = result.jobs.filter((job) => !existingIds.has(job.id));
          return [...prev, ...unique];
        });
        setLoadMoreCursor(result.nextCursor);
      } catch {
        toast.error(t("loadMoreError"));
      }
    });
  }

  return (
    <>
      {channelName ? (
        <LazyAblyProvider>
          <ChannelProvider channelName={channelName}>
            <JobsStatusRealtimeListener
              channelName={channelName}
              onStatusUpdate={handleStatusUpdate}
            />
          </ChannelProvider>
        </LazyAblyProvider>
      ) : null}
      <aside className="@4xl/jobs-panes:border-border flex size-full min-h-0 flex-col py-4 @4xl/jobs-panes:border-r">
        {header}
        <JobsSearch
          searchValue={searchValue}
          onSearchChange={handleInputChange}
          onClear={handleClear}
          filteredCount={filteredJobs.length}
          totalCount={localJobs.length}
          hasMoreHistory={Boolean(nextCursor)}
          inputRef={searchInputRef}
        />

        <div className="app-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-24 md:p-2 md:pr-4 md:pl-0 @4xl/jobs-panes:pb-2">
          {dayGroups.length > 0 ? (
            dayGroups.map((group) => (
              <section key={group.key} className="mb-4">
                <div className="text-muted-foreground px-2 pb-2 text-xs font-medium capitalize">
                  {group.key}
                </div>
                <ul className="space-y-2">
                  {group.jobs.map((job) => (
                    <li key={job.id}>
                      <JobRow
                        job={job}
                        selected={activeJobId === job.id}
                        onClick={handleJobClick}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          ) : !isMiss ? (
            <p className="text-muted-foreground px-2 py-8 text-sm text-pretty">
              {t("emptyJobs")}
            </p>
          ) : null}
          {/* Stands empty from the start, so a miss typed into the field is
              announced while focus stays there. The button sits outside: a
              status region is read, not operated. */}
          <p
            role="status"
            className={
              isMiss
                ? "text-muted-foreground motion-safe:animate-in motion-safe:fade-in-0 px-2 pt-8 text-sm text-pretty wrap-anywhere duration-200"
                : "sr-only"
            }
          >
            {isMiss ? t("noMatches", { query }) : null}
          </p>
          {isMiss ? (
            <div className="px-2 pt-3 pb-8">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  handleClear();
                  searchInputRef.current?.focus();
                }}
              >
                {t("clearSearch")}
              </Button>
            </div>
          ) : null}
          {nextCursor ? (
            <div className="flex justify-center px-2 pb-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="text-muted-foreground hover:text-foreground w-full text-xs"
                loading={isLoadingMore}
                onClick={handleLoadMore}
              >
                {t("loadMore")}
              </Button>
            </div>
          ) : null}
        </div>
      </aside>
    </>
  );
}

export function JobRow({
  job,
  selected,
  onClick,
}: {
  job: JobSummary;
  selected: boolean;
  onClick: (job: JobSummary) => void;
}) {
  const { formatTimeAgo } = useLocalizedDateTime();

  return (
    <button
      type="button"
      onClick={() => onClick(job)}
      className={cn(
        "press hover:bg-accent bg-card-background w-full rounded-md px-2 py-2 text-left transition-colors",
        selected && "bg-primary text-primary-foreground hover:bg-primary-hover",
      )}
    >
      <div className="flex items-center gap-2">
        {/*
          The glyph, not a bare dot. This row has no status text and no
          filled badge, so the mark is the only cue the status exists, and
          several statuses share a hue by design. The glyph is what
          separates them, and the badge carries the status as an aria-label
          for readers who get none of it from colour. Payment pending and
          started share a role and a glyph on purpose, so in this row only
          the accessible name separates them; the visible mark is the same
          for both. Two pairs go the other way: refund and dispute each
          share a glyph across two roles, so on an unselected row only
          colour separates them. On a selected row every glyph is painted in
          the selected foreground, so there the accessible name is the only
          cue for those pairs too.
        */}
        <JobStatusBadge
          status={job.status}
          variant="dot"
          tone={selected ? "text-primary-foreground" : undefined}
        />
        <span className="truncate text-sm font-medium">
          {job.name ?? job.id}
        </span>
      </div>
      {/* size-3.5 plus gap-2 is 5.5 spacing units, so the second line starts
          under the name rather than under the mark. All three are rem, so the
          alignment holds when Dynamic Type scales the root. */}
      <div className="mt-1 flex items-center justify-between pl-5.5">
        <p
          className={cn(
            "text-muted-foreground truncate text-xs",
            selected && "text-primary-foreground",
          )}
        >
          {formatTimeAgo(job.createdAt)}
        </p>
      </div>
    </button>
  );
}
