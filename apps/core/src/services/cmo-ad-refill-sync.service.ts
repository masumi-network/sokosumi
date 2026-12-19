import * as Sentry from "@sentry/node";
import prisma from "@/lib/db/prisma";
import { reconcileAdRefill } from "./cmo-ad-renewal.service";

export async function syncAdRefills(shouldContinue: () => boolean) {
  const due = await prisma.cmoManagedAds.findMany({
    where: {
      refillCheckAt: { lte: new Date() },
      project: {
        polarSubscriptions: {
          some: {
            endedAt: null,
            status: "active",
            interval: "month",
            cancelAtPeriodEnd: false,
          },
        },
      },
    },
    orderBy: [{ refillCheckAt: "asc" }, { id: "asc" }],
    select: {
      projectId: true,
      refillCheckAt: true,
      refillSubscriptionId: true,
      project: {
        select: {
          polarSubscriptions: {
            where: { endedAt: null },
            select: { polarSubscriptionId: true },
            take: 1,
          },
        },
      },
    },
    take: 100,
  });
  let done = 0;
  let failed = 0;
  for (const {
    projectId,
    refillCheckAt,
    refillSubscriptionId,
    project,
  } of due) {
    if (!shouldContinue()) break;
    // A new plan on the same project does not inherit the previous authorization.
    if (
      project.polarSubscriptions[0]?.polarSubscriptionId !==
      refillSubscriptionId
    ) {
      await prisma.cmoManagedAds.updateMany({
        where: { projectId, refillCheckAt, refillSubscriptionId },
        data: { refillCheckAt: null },
      });
      continue;
    }
    try {
      if (await reconcileAdRefill(projectId, new Date())) {
        done++;
        continue;
      }
    } catch (error) {
      failed++;
      Sentry.captureException(error, {
        tags: { operation: "cmo-ad-refill" },
        extra: { projectId },
      });
    }
    // Move blocked or ended subscriptions behind the rest of the queue so one failure cannot starve the next project.
    await prisma.cmoManagedAds.updateMany({
      where: { projectId, refillCheckAt },
      data: { refillCheckAt: new Date(Date.now() + 4 * 60000) },
    });
  }
  return { done, failed };
}
