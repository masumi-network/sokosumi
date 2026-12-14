import type { SocialPost } from "@sokosumi/core-client";
import { Check } from "lucide-react";
import Image from "next/image";
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";

interface SocialPostAlexaBadgeProps {
  planning: SocialPost["planning"];
}

/** Compact circular avatar badge shown when a post was approved by Alexa. */
export function SocialPostAlexaBadge({ planning }: SocialPostAlexaBadgeProps) {
  const t = useTranslations("App.Projects.SocialPosts.humanReview");
  const review = planning?.humanReview;
  if (review?.status !== "approved") return null;

  const reviewer = review.reviewerName || "Alexa";
  const label = t("approvedTooltip", { reviewer });

  return (
    <Badge
      variant="outline"
      className="text-foreground gap-1.5 py-0.5 pr-2 pl-1"
      title={label}
      aria-label={label}
      data-testid="social-post-alexa-approved"
    >
      <span className="relative inline-flex size-4 shrink-0" aria-hidden="true">
        <Image
          src="/images/alexa.jpg"
          alt=""
          width={16}
          height={16}
          className="border-border size-4 rounded-full border object-cover"
        />
        <span className="bg-status-success text-primary-foreground border-background absolute -right-0.5 -bottom-0.5 flex size-2.5 items-center justify-center rounded-full border">
          <Check className="size-1.5" strokeWidth={3} />
        </span>
      </span>
      <span className="text-2xs font-medium">
        {t("approvedBadge", { reviewer })}
      </span>
    </Badge>
  );
}
