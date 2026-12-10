"use client";

import type { Job, MemberWithOrganization } from "@sokosumi/core-client";
import { ArrowLeft } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  type ReactNode,
  type TouchEvent,
  useCallback,
  useRef,
  useState,
} from "react";
import { useJobsTwoPaneFit } from "@/app/agents/[agentId]/jobs/components/use-jobs-two-pane-fit";
import JobDetails from "@/components/jobs/job-details/job-details";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";

interface JobDetailsModalProps {
  agentId: string;
  job?: Job;
  jobId?: string;
  children?: ReactNode;
  organizations?: MemberWithOrganization[];
  hasPersonalWorkspace?: boolean;
  personalWorkspaceLabel?: string;
  projectName?: string | null;
  readOnly?: boolean;
}

export function JobDetailsModal({
  agentId,
  job,
  jobId,
  children,
  organizations,
  hasPersonalWorkspace = false,
  personalWorkspaceLabel,
  projectName,
  readOnly = false,
}: JobDetailsModalProps) {
  const t = useTranslations("App.Agents.Jobs.Modal");
  // On a soft navigation Next keeps the @modal slot on its last page, so after
  // Back this modal stays mounted at /jobs with `closed` still true. Open only
  // at this job's own path, and forget a close once the path changes, so
  // tapping the same job again opens it.
  const pathname = usePathname();
  const [closed, setClosed] = useState(false);
  const [closedPathname, setClosedPathname] = useState(pathname);
  if (pathname !== closedPathname) {
    setClosedPathname(pathname);
    setClosed(false);
  }
  const isOpen =
    !closed && pathname === `/agents/${agentId}/jobs/${job?.id ?? jobId}`;
  const twoPaneFits = useJobsTwoPaneFit();
  const router = useRouter();
  const searchParams = useSearchParams();
  const touchStartXRef = useRef<number | null>(null);
  const touchStartYRef = useRef<number | null>(null);

  const handleClose = useCallback(() => {
    setClosed(true);
    const qs = searchParams.toString();
    const basePath = `/agents/${agentId}/jobs`;
    router.replace(qs ? `${basePath}?${qs}` : basePath);
  }, [agentId, router, searchParams]);

  const handleTouchStart = useCallback((event: TouchEvent<HTMLDivElement>) => {
    const touch = event.changedTouches[0];
    if (!touch) {
      return;
    }

    touchStartXRef.current = touch.clientX;
    touchStartYRef.current = touch.clientY;
  }, []);

  const handleTouchEnd = useCallback(
    (event: TouchEvent<HTMLDivElement>) => {
      const touch = event.changedTouches[0];
      if (!touch) {
        return;
      }

      const startX = touchStartXRef.current;
      const startY = touchStartYRef.current;
      touchStartXRef.current = null;
      touchStartYRef.current = null;

      if (startX === null || startY === null) {
        return;
      }

      const deltaX = touch.clientX - startX;
      const deltaY = touch.clientY - startY;
      const isRightSwipe = deltaX > 80 && Math.abs(deltaY) < 60;

      if (isRightSwipe) {
        handleClose();
      }
    },
    [handleClose],
  );

  // `null` while the panes row has not been measured: render nothing rather
  // than open a modal the right pane is about to make redundant.
  if (twoPaneFits !== false) {
    return null;
  }

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(nextOpen) => !nextOpen && handleClose()}
    >
      <DialogContent className="w-svw max-w-3xl border-none sm:max-w-3xl bg-transparent p-0 focus:ring-0 focus:outline-none md:w-[80vw] [&>button]:hidden">
        <DialogTitle className="sr-only">{job?.name ?? t("title")}</DialogTitle>
        <DialogDescription className="hidden" />
        <ScrollArea className="max-h-dvh md:max-h-[90dvh]">
          <div
            data-testid="job-details-modal-surface"
            className="bg-background min-h-dvh w-svw rounded-none p-4 md:min-h-0 md:w-auto md:rounded-xl md:p-6"
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
          >
            <div className="mb-4 flex items-center">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="gap-1.5 px-2"
                onClick={handleClose}
              >
                <ArrowLeft className="size-4" />
                <span>{t("back")}</span>
              </Button>
            </div>
            {job ? (
              <JobDetails
                job={job}
                organizations={organizations}
                hasPersonalWorkspace={hasPersonalWorkspace}
                personalWorkspaceLabel={personalWorkspaceLabel}
                projectName={projectName}
                readOnly={readOnly}
                showAgentHeader={false}
              />
            ) : (
              children
            )}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
