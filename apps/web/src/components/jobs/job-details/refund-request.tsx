"use client";

import type { Job } from "@sokosumi/core-client";
import { SokosumiJobStatus } from "@sokosumi/core-client";
import { QueryClientContext } from "@tanstack/react-query";
import {
  ExternalLink,
  HandCoins,
  LoaderCircle,
  type LucideIcon,
  RefreshCw,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useContext, useRef, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { useInterval } from "@/hooks/effects/use-interval";
import {
  type ActionError,
  toActionRejectionError,
} from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { JobErrorCode } from "@/lib/actions/errors/error-codes/job";
import { requestRefundJob } from "@/lib/actions/job/action";
import { PREPROD } from "@/lib/network/network-choice";
import { cn } from "@/lib/utils";
import { getJobQueryKey } from "@/queries/jobs";

/**
 * Core `Job` narrowed to the paid variant the refund flow renders (mirrors the
 * former Prisma `Job`).
 *
 * `unlockTime` is checked by `canRenderRefundRequest` for the COMPLETED and
 * FAILED branches — the only statuses that reach a read (the refund/dispute
 * statuses early-return via `STATUS_CONFIGS` first). `submitResultTime` is
 * only guaranteed on the FAILED branch, so it keeps the core nullability and
 * the FAILED readers narrow it locally.
 */
type PaidJob = Job & {
  jobType: "PAID";
  unlockTime: Date;
};

interface RequestRefundButtonProps {
  initialJob: PaidJob;
  className?: string;
}

// Status configuration for simple button states
type IntlKey<N extends IntlNestedKey> = Parameters<IntlTranslation<N>>[0];
type RefundIntlKey = IntlKey<"Components.Jobs.JobDetails.Output.Refund">;

interface StatusConfig {
  icon: LucideIcon;
  labelKey: RefundIntlKey;
  isAnimated?: boolean;
}

const STATUS_CONFIGS: Partial<Record<SokosumiJobStatus, StatusConfig>> = {
  [SokosumiJobStatus.REFUND_PENDING]: {
    icon: LoaderCircle,
    labelKey: "requested",
    isAnimated: true,
  },
  [SokosumiJobStatus.DISPUTE_PENDING]: {
    icon: LoaderCircle,
    labelKey: "disputePending",
    isAnimated: true,
  },
  [SokosumiJobStatus.DISPUTE_RESOLVED]: {
    icon: HandCoins,
    labelKey: "disputeResolved",
  },
  [SokosumiJobStatus.REFUND_RESOLVED]: {
    icon: HandCoins,
    labelKey: "refunded",
  },
};

export function canRenderRefundRequest(job: Job): job is PaidJob {
  if (job.jobType !== "PAID") {
    return false;
  }

  switch (job.status) {
    case SokosumiJobStatus.COMPLETED:
      return job.unlockTime != null;
    case SokosumiJobStatus.FAILED:
      return job.submitResultTime != null && job.unlockTime != null;
    case SokosumiJobStatus.REFUND_PENDING:
    case SokosumiJobStatus.REFUND_RESOLVED:
    case SokosumiJobStatus.DISPUTE_PENDING:
    case SokosumiJobStatus.DISPUTE_RESOLVED:
      return true;
    default:
      return false;
  }
}

function ButtonBase({
  disabled,
  loading,
  onClick,
  children,
  className,
}: {
  disabled: boolean;
  loading?: boolean;
  onClick?: () => void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Button
      variant="ghost"
      disabled={disabled}
      loading={loading}
      onClick={onClick}
      className={cn(
        "text-muted-foreground flex items-center justify-end gap-2 text-sm",
        className,
      )}
    >
      {children}
    </Button>
  );
}

function RefundErrorButton({
  isLoading,
  onRetry,
  t,
}: {
  isLoading: boolean;
  onRetry: () => void;
  t: IntlTranslation<"Components.Jobs.JobDetails.Output.Refund">;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="text-semantic-destructive hover:opacity-80 h-auto gap-1.5 px-2 py-1 text-sm"
      onClick={onRetry}
      disabled={isLoading}
    >
      {isLoading ? (
        <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-pulse" />
      ) : (
        <RefreshCw className="size-3.5" />
      )}
      <span>{t("error")}</span>
    </Button>
  );
}

/**
 * Generates the appropriate tooltip title and description for the refund request button
 * based on the job's status and refund eligibility.
 *
 * - For FAILED jobs: Uses the job's `submitResultTime` as the unlock time for refund eligibility.
 *   The tooltip will indicate when the refund becomes available.
 * - For other statuses: Uses the job's `unlockTime` to determine if the refund is available or unavailable,
 *   and formats the tooltip accordingly.
 *
 * @param job - The job object containing status and relevant timestamps.
 * @param t - The translation function for refund-related tooltips.
 * @param formatter - The date formatter for displaying unlock times.
 * @returns An object with `title` and `description` for the tooltip.
 */
function makeTitleAndDescription(
  job: PaidJob,
  t: IntlTranslation<"Components.Jobs.JobDetails.Output.Refund">,
  formatter: IntlDateFormatter,
  isEnabled: boolean,
) {
  if (job.status === SokosumiJobStatus.FAILED && job.submitResultTime != null) {
    // For failed jobs, use submitResultTime as the unlock time for refunds
    const submitResultTimeFormatted = formatter.dateTime(
      job.submitResultTime,
      "dateTimeMedium",
    );

    return {
      title: t("Tooltip.failed.title"),
      description: t("Tooltip.failed.description", {
        unlockAt: submitResultTimeFormatted,
      }),
    };
  }

  // For other statuses, use unlockTime for available/unavailable tooltips
  const unlockTimeFormatted = formatter.dateTime(
    job.unlockTime,
    "dateTimeMedium",
  );

  if (!isEnabled) {
    return {
      title: t("Tooltip.unavailable.title"),
      description: t("Tooltip.unavailable.description", {
        unlockAt: unlockTimeFormatted,
      }),
    };
  }

  return {
    title: t("Tooltip.available.title"),
    description: t("Tooltip.available.description", {
      unlockAt: unlockTimeFormatted,
    }),
  };
}

/**
 * Determines if a refund can currently be requested for a given job.
 *
 * Refund eligibility depends on the job's status and timing:
 * - For FAILED jobs: Refund is enabled if the current time is after the job's submitResultTime
 *   and before the unlockTime.
 * - For COMPLETED jobs: Refund is enabled if the current time is before the unlockTime.
 * - For all other statuses: Refund is not enabled.
 *
 * @param job - The job object containing status and relevant timestamps.
 * @returns True if refund is currently enabled, false otherwise.
 */
function isRefundEnabled(job: PaidJob, nowMs: number | null): boolean {
  if (nowMs === null) {
    return false;
  }
  const now = new Date(nowMs);
  switch (job.status) {
    case SokosumiJobStatus.FAILED:
      return (
        job.submitResultTime != null &&
        now > job.submitResultTime &&
        now < job.unlockTime
      );
    case SokosumiJobStatus.COMPLETED:
      return now < job.unlockTime;
    default:
      return false;
  }
}

function getJobSyncKey(job: PaidJob): string {
  const updatedAt =
    job.updatedAt instanceof Date
      ? job.updatedAt.getTime()
      : String(job.updatedAt);
  return `${job.id}:${job.status}:${updatedAt}`;
}

export default function RequestRefundButton({
  initialJob,
  className,
}: RequestRefundButtonProps) {
  const t = useTranslations("Components.Jobs.JobDetails.Output.Refund");
  const router = useRouter();
  const network = useCoreNetwork();
  const queryClient = useContext(QueryClientContext);

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<ActionError | null>();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [nowMs, setNowMs] = useState<number | null>(null);
  const isSubmittingRef = useRef(false);
  const formatter = useFormatter();

  const initialJobSyncKey = getJobSyncKey(initialJob);
  const [submittedJob, setSubmittedJob] = useState<{
    syncKey: string;
    job: PaidJob;
  } | null>(null);
  const job =
    submittedJob && submittedJob.syncKey === initialJobSyncKey
      ? submittedJob.job
      : initialJob;

  useInterval(
    () => {
      setNowMs(Date.now());
    },
    STATUS_CONFIGS[job.status] ? null : 30_000,
    { immediate: true, resetKey: initialJobSyncKey },
  );

  const statusConfig = STATUS_CONFIGS[job.status];
  if (statusConfig) {
    const Icon = statusConfig.icon;
    return (
      <ButtonBase disabled={true} className={className}>
        <Icon
          className={
            statusConfig.isAnimated
              ? "size-4 animate-spin motion-reduce:animate-pulse"
              : "size-4"
          }
        />
        {t(statusConfig.labelKey)}
      </ButtonBase>
    );
  }

  const refundEnabled = isRefundEnabled(job, nowMs);
  const { title, description } = makeTitleAndDescription(
    job,
    t,
    formatter,
    refundEnabled,
  );

  const handleRefundRequest = async (targetJob: PaidJob) => {
    if (isSubmittingRef.current) {
      return;
    }

    isSubmittingRef.current = true;
    setIsLoading(true);
    setError(null);

    const queryKey = getJobQueryKey(targetJob.id, network);
    try {
      const result = await requestRefundJob({
        jobId: targetJob.id,
      });
      if (result.ok) {
        const updatedJob = {
          ...targetJob,
          ...result.value.job,
        } as PaidJob;
        setSubmittedJob({
          syncKey: initialJobSyncKey,
          job: updatedJob,
        });
        if (
          network !== PREPROD ||
          queryClient?.getQueryState(queryKey)?.status === "success"
        ) {
          queryClient?.setQueryData<Job>(queryKey, (currentJob) =>
            currentJob
              ? {
                  ...currentJob,
                  ...result.value.job,
                }
              : currentJob,
          );
        }
        void queryClient?.invalidateQueries({ queryKey });
      } else {
        switch (result.error.code) {
          case CommonErrorCode.UNAUTHENTICATED:
            toast.error(t("Errors.unauthenticated"), {
              action: {
                label: t("Errors.unauthenticatedAction"),
                onClick: () => {
                  router.push(`/signin`);
                },
              },
            });
            break;
          case JobErrorCode.JOB_NOT_FOUND:
            toast.error(t("Errors.jobNotFound"));
            break;
          case CommonErrorCode.UNAUTHORIZED:
            toast.error(t("Errors.unauthorized"));
            break;
          case CommonErrorCode.INTERNAL_SERVER_ERROR:
            toast.error(t("error"));
            break;
          default:
            toast.error(t("error"));
            break;
        }
        setError(result.error);
      }
    } catch (caughtError) {
      toast.error(t("error"));
      setError(toActionRejectionError(caughtError));
    } finally {
      isSubmittingRef.current = false;
      setIsLoading(false);
      setIsDialogOpen(false);
    }
  };

  const handleRetry = () => {
    setError(null);
    setIsDialogOpen(true);
  };

  const handleDialogOpenChange = (open: boolean) => {
    if (isLoading) {
      return;
    }
    setIsDialogOpen(open);
  };

  if (error) {
    return (
      <RefundErrorButton isLoading={isLoading} onRetry={handleRetry} t={t} />
    );
  }

  return (
    <>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <span tabIndex={!refundEnabled ? 0 : undefined}>
              <AlertDialog
                open={isDialogOpen}
                onOpenChange={handleDialogOpenChange}
              >
                <AlertDialogTrigger
                  asChild
                  disabled={isLoading || !refundEnabled}
                >
                  <ButtonBase
                    disabled={!refundEnabled}
                    loading={isLoading}
                    className={className}
                  >
                    <HandCoins className="size-4" />
                    {t("request")}
                  </ButtonBase>
                </AlertDialogTrigger>
                <AlertDialogContent
                  onEscapeKeyDown={(event) => {
                    if (isLoading) {
                      event.preventDefault();
                    }
                  }}
                >
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t("confirmTitle")}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {t("confirmDescription")}
                      <span className="mt-2 block">
                        <a
                          href="https://www.masumi.network/dev/masumi/core-concepts/refunds-and-disputes"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-foreground flex items-center gap-1 underline underline-offset-4"
                        >
                          {t("learnMore")}
                          <ExternalLink className="size-3" />
                        </a>
                      </span>
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel disabled={isLoading}>
                      {t("cancel")}
                    </AlertDialogCancel>
                    <AlertDialogAction
                      loading={isLoading}
                      onClick={(event) => {
                        event.preventDefault();
                        void handleRefundRequest(job);
                      }}
                    >
                      {t("confirm")}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </span>
          </TooltipTrigger>
          <TooltipContent>
            <div className="space-y-1">
              <h4 className="text-sm font-medium">{title}</h4>
              <p className="text-secondary-foreground text-xs opacity-80">
                {description}
              </p>
            </div>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </>
  );
}
