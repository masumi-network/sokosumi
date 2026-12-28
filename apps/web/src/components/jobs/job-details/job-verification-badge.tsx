"use client";

import { JobType, OnChainJobStatus } from "@sokosumi/core-client";
import {
  type InputVerificationOptions,
  isInputHashVerified,
  isResultHashVerified,
  type ResultVerificationOptions,
} from "@sokosumi/masumi/hash";
import { AlertCircle, CheckCheck, Loader2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { siteConfig } from "@/config/site";
import { cn } from "@/lib/utils";

interface VerificationState {
  direction: "input" | "result";
  isPending: boolean;
  isVerified: boolean;
  isNotApplicable: boolean;
}

interface JobInputVerificationBadgeProps {
  direction: "input";
  jobType: JobType;
  identifierFromPurchaser: string | null;
  input: string;
  inputHash: string | null;
  className?: string;
}

interface JobResultVerificationBadgeProps {
  direction: "result";
  jobType: JobType;
  onChainStatus?: OnChainJobStatus | null;
  identifierFromPurchaser: string | null;
  result: string | null;
  resultHash?: string | null;
  className?: string;
}

export function JobInputVerificationBadge({
  direction,
  jobType,
  identifierFromPurchaser,
  input,
  inputHash,
  className,
}: JobInputVerificationBadgeProps) {
  const verificationState = useMemo<VerificationState>(() => {
    // For FREE jobs without identifier, verification is not applicable
    if (!identifierFromPurchaser && jobType === JobType.FREE) {
      return {
        direction,
        isPending: false,
        isVerified: false,
        isNotApplicable: true,
      };
    }

    // For jobs without identifier but not FREE, show as unverified
    if (!identifierFromPurchaser) {
      return {
        direction,
        isPending: false,
        isVerified: false,
        isNotApplicable: false,
      };
    }

    const inputVerificationOptions: InputVerificationOptions = {
      identifierFromPurchaser,
      inputHash,
      input,
    };

    return {
      direction,
      isPending: false,
      isVerified: isInputHashVerified(inputVerificationOptions),
      isNotApplicable: false,
    };
  }, [direction, identifierFromPurchaser, inputHash, input, jobType]);

  return (
    <JobVerificationBadgeBase {...verificationState} className={className} />
  );
}

export function JobResultVerificationBadge({
  direction,
  jobType,
  onChainStatus,
  identifierFromPurchaser,
  result,
  resultHash,
  className,
}: JobResultVerificationBadgeProps) {
  const verificationState = useMemo<VerificationState>(() => {
    // For FREE jobs without identifier, verification is not applicable
    if (!identifierFromPurchaser && jobType === JobType.FREE) {
      return {
        direction,
        isPending: false,
        isVerified: false,
        isNotApplicable: true,
      };
    }

    // For jobs without identifier but not FREE, show as unverified
    if (!identifierFromPurchaser) {
      return {
        direction,
        isPending: false,
        isVerified: false,
        isNotApplicable: false,
      };
    }

    // Direction: output → pending only when on-chain state is FUNDS_LOCKED
    // Otherwise, try to verify the hash
    const isFundsLocked = onChainStatus === OnChainJobStatus.FUNDS_LOCKED;
    if (isFundsLocked) {
      return {
        direction,
        isPending: true,
        isVerified: false,
        isNotApplicable: false,
      };
    } else {
      const resultVerificationOptions: ResultVerificationOptions = {
        identifierFromPurchaser,
        resultHash: resultHash ?? null,
        result,
      };

      return {
        direction,
        isPending: false,
        isVerified: isResultHashVerified(resultVerificationOptions),
        isNotApplicable: false,
      };
    }
  }, [
    direction,
    onChainStatus,
    identifierFromPurchaser,
    resultHash,
    result,
    jobType,
  ]);

  return (
    <JobVerificationBadgeBase {...verificationState} className={className} />
  );
}

function JobVerificationBadgeBase({
  direction,
  isPending,
  isVerified,
  isNotApplicable,
  className,
}: VerificationState & { className?: string }) {
  const t = useTranslations("Components.Jobs.JobDetails");

  const directionText =
    direction === "input" ? t("Input.title") : t("Output.result");

  const Icon = isPending
    ? Loader2
    : isNotApplicable
      ? AlertCircle
      : isVerified
        ? CheckCheck
        : X;
  const colorClass = isPending
    ? "text-foreground"
    : isNotApplicable
      ? "text-muted-foreground"
      : isVerified
        ? "text-foreground"
        : "text-semantic-destructive";
  const label = isPending
    ? t("VerificationBadge.pending", { direction: directionText })
    : isNotApplicable
      ? t("VerificationBadge.notApplicable", { direction: directionText })
      : isVerified
        ? t("VerificationBadge.verified", { direction: directionText })
        : t("VerificationBadge.unverified", { direction: directionText });

  return (
    <span className="inline-flex items-center self-center">
      <Tooltip>
        <TooltipTrigger asChild>
          <a
            href={siteConfig.links.decisionLoggingDocs}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={label}
            aria-busy={isPending}
            className={cn(
              "focus-visible:ring-ring inline-flex items-center rounded-sm outline-hidden focus-visible:ring-2",
              className,
            )}
          >
            <Icon
              aria-hidden="true"
              className={cn(
                "size-4",
                colorClass,
                isPending
                  ? "animate-spin motion-reduce:animate-pulse"
                  : undefined,
              )}
            />
          </a>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </span>
  );
}
