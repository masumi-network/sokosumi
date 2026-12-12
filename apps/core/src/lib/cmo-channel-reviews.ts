import { z } from "zod";

const reviews = z.record(
  z.string(),
  z.union([z.literal("always"), z.iso.datetime()]),
);

export function channelReviews(value: unknown): Record<string, string> {
  return reviews.parse(value ?? {});
}

export function requiresChannelReview(
  value: unknown,
  provider: string,
  scheduledAt: Date,
): boolean {
  const rule = channelReviews(value)[provider.toLowerCase()];
  return (
    rule === "always" ||
    (rule !== undefined && scheduledAt.getTime() < Date.parse(rule))
  );
}
