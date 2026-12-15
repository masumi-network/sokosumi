import type { Prisma } from "@sokosumi/database";
import { z } from "zod";

const reviews = z.record(
  z.string(),
  z.union([z.literal("always"), z.iso.datetime()]),
);

export function channelReviews(value: unknown): Record<string, string> {
  return reviews.safeParse(value).data ?? {};
}

/** Read after taking the same Project lock for both scheduling and rule changes. */
export async function readChannelReviews(
  tx: Prisma.TransactionClient,
  projectId: string,
): Promise<Record<string, string>> {
  const project = await tx.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { cmoChannelReviews: true },
  });
  return channelReviews(project.cmoChannelReviews);
}

export function requiresChannelReview(
  rules: Record<string, string>,
  provider: string,
  scheduledAt: Date,
): boolean {
  const rule = rules[provider.toLowerCase()];
  return (
    rule === "always" ||
    (rule !== undefined && scheduledAt.getTime() < Date.parse(rule))
  );
}
