"use client";

import { ArrowUp } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";

import { StarIcon } from "@/components/agents/star-icon";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { createAgentRating } from "@/lib/actions/agent/create-agent-rating";
import { cn } from "@/lib/utils";

interface AgentRatingFormProps {
  agentId: string;
  existingRating?: number | null;
  existingComment?: string | null;
  onSuccess?: () => void;
  className?: string;
}

export function AgentRatingForm({
  agentId,
  existingRating = null,
  existingComment = null,
  onSuccess,
  className,
}: AgentRatingFormProps) {
  const t = useTranslations("Components.Agents.Rating");
  const ratingLabelId = useId();
  const commentId = useId();
  const syncKey = `${agentId}:${existingRating ?? ""}:${existingComment ?? ""}`;
  const [prevSyncKey, setPrevSyncKey] = useState(syncKey);
  const [rating, setRating] = useState(existingRating ?? 0);
  const [comment, setComment] = useState(existingComment ?? "");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);

  if (prevSyncKey !== syncKey) {
    setPrevSyncKey(syncKey);
    setRating(existingRating ?? 0);
    setComment(existingComment ?? "");
  }

  const getErrorMessage = (code: string) => {
    switch (code) {
      case "UNAUTHORIZED":
        return t("Errors.unauthorized");
      case "NOT_ELIGIBLE":
        return t("Errors.notEligible");
      case "AGENT_NOT_FOUND":
        return t("Errors.agentNotFound");
      case "INVALID_RATING":
        return t("Errors.invalidRating");
      case "INVALID_INPUT":
        return t("Errors.invalidInput");
      default:
        return t("errorMessage");
    }
  };

  const handleSubmit = async () => {
    if (isSubmittingRef.current) {
      return;
    }

    if (rating === 0) {
      toast.error(t("selectRating"));
      return;
    }

    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {
      const result = await createAgentRating(
        agentId,
        rating,
        comment || undefined,
      );

      if (result.ok) {
        toast.success(t("successMessage"));
        onSuccess?.();
      } else {
        toast.error(getErrorMessage(result.error.code));
      }
    } catch (error) {
      console.error("Error submitting rating:", error);
      toast.error(t("errorMessage"));
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const commentMaxLength = 1000;

  return (
    <div className={cn("space-y-4", className)}>
      <div>
        <span id={ratingLabelId} className="mb-2 block text-sm font-medium">
          {t("ratingLabel")}
        </span>
        <div
          role="group"
          aria-labelledby={ratingLabelId}
          className="flex items-center gap-1"
        >
          {Array.from({ length: 5 }, (_, index) => {
            const starValue = index + 1;
            return (
              <button
                key={starValue}
                type="button"
                onClick={() => setRating(starValue)}
                aria-label={t("averageRating", { average: starValue })}
                aria-pressed={rating === starValue}
                className="press hover:bg-muted focus-visible:ring-ring inline-flex size-10 items-center justify-center rounded transition-colors outline-hidden focus-visible:ring-2 md:size-8"
                disabled={isSubmitting}
              >
                <StarIcon
                  fillPercentage={index < rating ? 100 : 0}
                  size="lg"
                  className="transition-colors"
                />
              </button>
            );
          })}
          <span className="text-muted-foreground ml-2 text-sm">
            {rating > 0 && `${rating}/5`}
          </span>
        </div>
      </div>

      <div>
        <label htmlFor={commentId} className="mb-2 block text-sm font-medium">
          {t("commentLabel")}
        </label>
        <Textarea
          id={commentId}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          placeholder={t("commentPlaceholder")}
          className="min-h-[80px]"
          disabled={isSubmitting}
          maxLength={commentMaxLength}
        />
        {comment.length > 0 && (
          <p className="text-muted-foreground mt-1 text-right text-xs">
            {`${comment.length}/${commentMaxLength}`}
          </p>
        )}
      </div>

      <div className="mt-2 flex items-center gap-3">
        <Button
          onClick={handleSubmit}
          disabled={rating === 0}
          loading={isSubmitting}
          className="hit-area ml-auto size-7 rounded-full"
          size="icon"
          aria-label={t("submitButton")}
        >
          <ArrowUp className="size-3.5" aria-hidden />
        </Button>
      </div>
    </div>
  );
}
