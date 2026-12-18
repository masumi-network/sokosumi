import type {
  AgentMyReview as CoreAgentMyReview,
  AgentRatingDistribution as CoreAgentRatingDistribution,
  AgentReviews as CoreAgentReviews,
} from "@sokosumi/core-client";

/** The caller's own rating for an agent; consumers only need rating + comment. */
interface UserAgentRatingSummary {
  rating: number;
  comment: string | null;
}

export function mapCoreAgentRatingDistribution(
  distribution: CoreAgentRatingDistribution,
): Record<number, number> {
  return {
    1: distribution[1] ?? 0,
    2: distribution[2] ?? 0,
    3: distribution[3] ?? 0,
    4: distribution[4] ?? 0,
    5: distribution[5] ?? 0,
  };
}

export function mapCoreMyAgentReview(
  review: CoreAgentMyReview | null,
): UserAgentRatingSummary | null {
  if (!review) {
    return null;
  }

  return {
    rating: review.rating,
    comment: review.comment ?? null,
  };
}

export function mapCoreAgentReviews(reviews: CoreAgentReviews) {
  return {
    ratingDistribution: mapCoreAgentRatingDistribution(reviews.distribution),
    ratingsWithComments: reviews.ratingsWithComments,
  };
}
