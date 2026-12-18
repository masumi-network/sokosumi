"use client";

import type { Job, JobShare } from "@sokosumi/core-client";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Globe, Lock } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useCoreNetwork } from "@/contexts/core-network-context";
import useIsClient from "@/hooks/use-is-client";
import {
  CoreApiRequestError,
  coreClient,
} from "@/lib/clients/core.browser.client";
import { PREPROD } from "@/lib/network/network-choice";
import { cn } from "@/lib/utils";
import { getJobQueryKey } from "@/queries/jobs";

interface JobShareModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  job: Job;
}

export default function JobShareModal({
  open,
  onOpenChange,
  job,
}: JobShareModalProps) {
  const t = useTranslations("Components.Jobs.JobDetails.JobShare.Modal");
  const network = useCoreNetwork();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [isLoading, setIsLoading] = useState(false);
  const isSubmittingRef = useRef(false);
  const isClient = useIsClient();

  const shareSyncKey = `${open ? "1" : "0"}:${job.id}:${job.share?.token ?? ""}:${job.share?.allowSearchIndexing ?? ""}`;
  const [prevShareSyncKey, setPrevShareSyncKey] = useState(shareSyncKey);
  const [jobShare, setJobShare] = useState<JobShare | null>(job.share ?? null);

  if (prevShareSyncKey !== shareSyncKey) {
    setPrevShareSyncKey(shareSyncKey);
    setJobShare(job.share ?? null);
  }

  const link =
    isClient && jobShare?.token
      ? new URL(`/share/${jobShare.token}`, window.location.origin)
      : null;

  function syncJobShare(nextJobShare: JobShare | null) {
    setJobShare(nextJobShare);
    const queryKey = getJobQueryKey(job.id, network);
    if (
      network === PREPROD &&
      queryClient.getQueryState(queryKey)?.status !== "success"
    )
      return;
    queryClient.setQueryData<Job>(queryKey, (currentJob) => {
      if (!currentJob) {
        return currentJob;
      }

      return {
        ...currentJob,
        share: nextJobShare,
      };
    });
  }

  const handleOnOpenChange = (nextOpen: boolean) => {
    if (isLoading) {
      return;
    }

    onOpenChange(nextOpen);
  };

  function handleShareError(error: unknown, fallback = t("Error.share")) {
    const status =
      error instanceof CoreApiRequestError ? error.status : undefined;

    switch (status) {
      case 401:
        toast.error(t("Errors.unauthenticated"), {
          action: {
            label: t("Errors.unauthenticatedAction"),
            onClick: () => {
              router.push(`/signin`);
            },
          },
        });
        break;
      case 403:
        toast.error(t("Errors.unauthorized"));
        break;
      case 404:
        toast.error(t("Errors.jobNotFound"));
        break;
      default:
        toast.error(fallback);
        break;
    }
  }

  const handleTogglePublicShare = async () => {
    if (isSubmittingRef.current || isLoading || jobShare?.token) {
      return;
    }

    isSubmittingRef.current = true;
    setIsLoading(true);
    try {
      const nextJobShare = await coreClient.putJobShare(job.id, {
        allowSearchIndexing: true,
      });
      syncJobShare(nextJobShare);
      toast.success(t("Success.share"));
    } catch (error) {
      handleShareError(error);
    } finally {
      isSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  const handleAllowSearchIndexingChange = async (
    v: boolean | "indeterminate",
  ) => {
    const checked = v === true;
    if (!jobShare || isSubmittingRef.current || isLoading) {
      return;
    }

    isSubmittingRef.current = true;
    setIsLoading(true);
    // The box shows the choice at once and goes back if the save fails.
    const chosen = { ...jobShare, allowSearchIndexing: checked };
    setJobShare(chosen);
    let answered = false;
    try {
      const nextJobShare = await coreClient.putJobShare(job.id, {
        allowSearchIndexing: checked,
      });
      answered = true;
      syncJobShare(nextJobShare);
      toast.success(t("Success.share"));
    } catch (error) {
      // Only the choice goes back: what Core answered, or a removed share,
      // stays.
      setJobShare((now) => (now === chosen ? jobShare : now));
      // Say the box went back only when Core did not answer.
      handleShareError(error, answered ? undefined : t("Error.searchIndexing"));
    } finally {
      isSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  const handleRemoveSharePerJob = async () => {
    if (isSubmittingRef.current || isLoading || !jobShare?.token) {
      return;
    }

    isSubmittingRef.current = true;
    setIsLoading(true);
    try {
      await coreClient.deleteJobShare(job.id);
      syncJobShare(null);
      toast.success(t("Success.share"));
    } catch (error) {
      handleShareError(error);
    } finally {
      isSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  const handleCopyLink = async () => {
    if (!link) {
      return;
    }
    try {
      await navigator.clipboard.writeText(link.toString());
      toast.success(t("Success.copyLink"));
    } catch {
      toast.error(t("Error.copyLink"));
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOnOpenChange}>
      <DialogContent
        onEscapeKeyDown={(event) => {
          if (isLoading) {
            event.preventDefault();
          }
        }}
        className="max-h-none w-full max-w-lg! border-none bg-transparent p-0 outline-hidden md:w-[80vw] [&>button]:hidden"
      >
        <ScrollArea className="max-h-dvh md:max-h-[90dvh]">
          <div className="bg-background min-h-dvh w-full space-y-4 rounded-none p-4 md:min-h-auto md:w-lg md:rounded-xl md:p-8">
            <DialogTitle className="text-xl font-light">
              {t("title")}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {t("publicAccessDescription")}
            </DialogDescription>
            <div className="divide-y rounded-md border">
              <button
                type="button"
                disabled={isLoading}
                aria-pressed={Boolean(jobShare && jobShare.token !== null)}
                className={cn(
                  "press hover:bg-accent focus-visible:ring-ring flex w-full cursor-pointer items-center gap-2 rounded-t-md p-4 text-left transition-[background-color,opacity,transform] outline-hidden focus-visible:ring-2 focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-60",
                  {
                    "animate-pulse motion-reduce:animate-none": isLoading,
                  },
                )}
                onClick={handleTogglePublicShare}
              >
                <Globe aria-hidden />
                <span className="block flex-1">
                  <span className="block text-sm">
                    {t("publicAccessTitle")}
                  </span>
                  <span className="text-muted-foreground block text-xs">
                    {t("publicAccessDescription")}
                  </span>
                </span>
                {jobShare && jobShare.token !== null && (
                  <Check aria-hidden className="text-foreground size-4" />
                )}
              </button>
              <button
                type="button"
                disabled={isLoading}
                aria-pressed={!jobShare || jobShare.token === null}
                className={cn(
                  "press hover:bg-accent focus-visible:ring-ring flex w-full cursor-pointer items-center gap-2 rounded-b-md p-4 text-left transition-[background-color,opacity,transform] outline-hidden focus-visible:ring-2 focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-60",
                  {
                    "animate-pulse motion-reduce:animate-none": isLoading,
                  },
                )}
                onClick={handleRemoveSharePerJob}
              >
                <Lock aria-hidden />
                <span className="block flex-1">
                  <span className="block text-sm">
                    {t("privateAccessTitle")}
                  </span>
                  <span className="text-muted-foreground block text-xs">
                    {t("privateAccessDescription")}
                  </span>
                </span>
                {(!jobShare || jobShare.token === null) && (
                  <Check aria-hidden className="text-foreground size-4" />
                )}
              </button>
            </div>
            {link && jobShare?.token !== null && (
              <div className="flex w-full items-center gap-2 rounded-md border p-2">
                <a
                  href={link.toString()}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="text-muted-foreground truncate text-sm hover:underline"
                >
                  {link.toString()}
                </a>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={handleCopyLink}
                  aria-label={t("copyLink")}
                >
                  <Copy className="size-4" />
                </Button>
              </div>
            )}
            {jobShare && jobShare.token !== null && (
              <div
                aria-busy={isLoading || undefined}
                className={cn("flex items-center gap-2", {
                  "pointer-events-none animate-pulse motion-reduce:animate-none opacity-60":
                    isLoading,
                })}
              >
                <Checkbox
                  id="allow-search-indexing"
                  aria-disabled={isLoading || undefined}
                  checked={jobShare.allowSearchIndexing}
                  onCheckedChange={(v) => handleAllowSearchIndexingChange(v)}
                />
                <Label htmlFor="allow-search-indexing">
                  {t("allowSearchIndexing")}
                </Label>
              </div>
            )}
            <div className="flex justify-end">
              <Button
                variant="secondary"
                disabled={isLoading}
                onClick={() => handleOnOpenChange(false)}
              >
                {t("close")}
              </Button>
            </div>
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
