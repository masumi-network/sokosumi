import prisma from "@/lib/db/prisma";
import {
  WARMUP_LOOKBACK_DAYS,
  warmupPauseReason,
  warmupRates,
} from "@/lib/newsletter/sending-domain-warmup";

/** Assess only real attempts attributed to this verified custom domain. */
export async function pauseNewsletterSendingDomainIfUnhealthy(
  sendingDomainId: string,
  now = new Date(),
): Promise<void> {
  const domain = await prisma.newsletterSendingDomain.findUnique({
    where: { id: sendingDomainId },
  });
  if (
    domain?.status !== "VERIFIED" ||
    !domain.warmupStartedAt ||
    domain.warmupPausedAt
  ) {
    return;
  }
  const since = new Date(
    Math.max(
      domain.warmupStartedAt.getTime(),
      now.getTime() - WARMUP_LOOKBACK_DAYS * 86_400_000,
    ),
  );
  const where = { sendingDomainId, attemptedAt: { gte: since, lte: now } };
  const hardBounceEvents = {
    some: {
      type: "BOUNCED" as const,
      bounceType: { in: ["permanent", "hard"] },
      occurredAt: { gte: since, lte: now },
    },
  };
  const complaintEvents = {
    some: {
      type: "COMPLAINED" as const,
      occurredAt: { gte: since, lte: now },
    },
  };
  const countDeliveries = prisma.emailDelivery?.count;
  const [
    sendAttempted,
    sendHardBounced,
    sendComplained,
    deliveryAttempted,
    deliveryHardBounced,
    deliveryComplained,
  ] = await Promise.all([
    prisma.newsletterSend.count({ where }),
    prisma.newsletterSend.count({
      where: { ...where, events: hardBounceEvents },
    }),
    prisma.newsletterSend.count({
      where: { ...where, events: complaintEvents },
    }),
    countDeliveries ? countDeliveries({ where }) : Promise.resolve(0),
    countDeliveries
      ? countDeliveries({ where: { ...where, events: hardBounceEvents } })
      : Promise.resolve(0),
    countDeliveries
      ? countDeliveries({ where: { ...where, events: complaintEvents } })
      : Promise.resolve(0),
  ]);
  const attempted = sendAttempted + deliveryAttempted;
  const hardBounced = sendHardBounced + deliveryHardBounced;
  const complained = sendComplained + deliveryComplained;
  const reason = warmupPauseReason(
    warmupRates({ attempted, hardBounced, complained }),
  );
  if (!reason) return;
  await prisma.newsletterSendingDomain.updateMany({
    where: {
      id: domain.id,
      status: "VERIFIED",
      warmupStartedAt: domain.warmupStartedAt,
      warmupPausedAt: null,
    },
    data: { warmupPausedAt: now, warmupPauseReason: reason },
  });
}
