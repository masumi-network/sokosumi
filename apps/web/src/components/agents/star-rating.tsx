"use client";

import { useFormatter, useTranslations } from "next-intl";

import { StarIcon } from "@/components/agents/star-icon";
import { cn } from "@/lib/utils";

interface StarRatingProps {
  averageRating: number;
  totalRatings?: number; // If provided, shows full display; if not, shows only stars
  size?: "xs" | "sm" | "md" | "lg";
  className?: string;
}

export function StarRating({
  averageRating,
  totalRatings,
  size = "md",
  className,
}: StarRatingProps) {
  const t = useTranslations("Components.Agents.Rating");
  const formatter = useFormatter();

  const textSizeClasses = {
    xs: "text-xs",
    sm: "text-sm",
    md: "text-base",
    lg: "text-lg",
  };

  const gapClasses = {
    xs: "gap-0.5",
    sm: "gap-0.5",
    md: "gap-1",
    lg: "gap-1",
  };

  const clampedRating = Math.min(
    5,
    Math.max(0, Number.isFinite(averageRating) ? averageRating : 0),
  );
  const fullStars = Math.floor(clampedRating);
  const partialFillPercent = (clampedRating % 1) * 100;
  const hasPartialStar = partialFillPercent > 0;
  const emptyStars = Math.max(0, 5 - fullStars - (hasPartialStar ? 1 : 0));

  const starFills: number[] = [];

  for (let i = 0; i < fullStars; i++) {
    starFills.push(100);
  }

  if (hasPartialStar) {
    starFills.push(partialFillPercent);
  }

  for (let i = 0; i < emptyStars; i++) {
    starFills.push(0);
  }

  const formattedAverage = formatter.number(clampedRating, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const ariaLabel = t("averageRating", { average: formattedAverage });

  if (totalRatings === undefined) {
    return (
      <div
        role="img"
        aria-label={ariaLabel}
        className={cn("flex items-center", gapClasses[size], className)}
      >
        {starFills.map((fillPercentage, index) => (
          <StarIcon key={index} fillPercentage={fillPercentage} size={size} />
        ))}
      </div>
    );
  }

  return (
    <div className={cn("flex items-center gap-1", className)}>
      <span className={cn("font-medium", textSizeClasses[size])}>
        {formattedAverage}
      </span>

      <div
        role="img"
        aria-label={ariaLabel}
        className={cn("flex items-center", gapClasses[size])}
      >
        {starFills.map((fillPercentage, index) => (
          <StarIcon key={index} fillPercentage={fillPercentage} size={size} />
        ))}
      </div>

      <span className={cn("text-muted-foreground", textSizeClasses[size])}>
        {"("}
        {formatter.number(totalRatings)}
        {")"}
      </span>
    </div>
  );
}
