import type { EmailDeliveryStatus } from "@sokosumi/database";

import { isPrismaUniqueViolation } from "@/helpers/prisma";
import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import type { EmitEmailEventRequest } from "@/schemas/email-automation.schema";
import { dispatchEmailDelivery } from "@/services/email-automations-send.service";
import { ensureProjectNewsletter } from "@/services/email-templates.service";
import type { NewsletterScope } from "@/services/newsletter.service";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sequenceTriggerMatchesEvent(
  triggerConfig: unknown,
  event: string,
): boolean {
  if (!isRecord(triggerConfig)) return false;
  return triggerConfig.event === event;
}

function stopConditionsMatchEvent(
  stopConditions: unknown,
  event: string,
): boolean {
  if (!Array.isArray(stopConditions)) return false;
  for (const condition of stopConditions) {
    if (!isRecord(condition)) continue;
    if (condition.event === event) return true;
    if (Array.isArray(condition.events) && condition.events.includes(event)) {
      return true;
    }
  }
  return false;
}

/**
 * Ingests a project email event:
 * 1. Upserts the recipient as a `NewsletterSubscriber` (preserving UNSUBSCRIBED / BOUNCED blocks).
 * 2. Exits any active `EmailEnrollment` whose sequence `stopConditions` match `input.event`.
 * 3. Queues (and optionally immediately dispatches) every `APPROVED` template subscribed to `input.event`.
 * 4. Enrolls active subscribers in every `ACTIVE` `EVENT` sequence subscribed to `input.event`.
 */
export async function emitProjectEmailEvent(
  scope: NewsletterScope,
  input: EmitEmailEventRequest,
) {
  const newsletter = await ensureProjectNewsletter(scope);
  const email = input.email.trim().toLowerCase();
  const now = new Date();

  let subscriber = await prisma.newsletterSubscriber.findUnique({
    where: { newsletterId_email: { newsletterId: newsletter.id, email } },
  });
  if (!subscriber) {
    try {
      subscriber = await prisma.newsletterSubscriber.create({
        data: {
          newsletterId: newsletter.id,
          email,
          name: input.name ?? null,
          status: "ACTIVE",
          source: "API",
          consentAt: now,
          confirmedAt: now,
        },
      });
    } catch (error) {
      if (!isPrismaUniqueViolation(error)) throw error;
      subscriber = await prisma.newsletterSubscriber.findUnique({
        where: { newsletterId_email: { newsletterId: newsletter.id, email } },
      });
      if (!subscriber) throw error;
    }
  } else if (input.name && !subscriber.name && subscriber.status === "ACTIVE") {
    subscriber = await prisma.newsletterSubscriber.update({
      where: { id: subscriber.id },
      data: { name: input.name },
    });
  }

  // 1. Evaluate stopConditions on existing active enrollments for this subscriber.
  const activeEnrollments = await prisma.emailEnrollment.findMany({
    where: {
      subscriberId: subscriber.id,
      status: "ACTIVE",
      sequence: { newsletterId: newsletter.id },
    },
    include: {
      sequence: { select: { stopConditions: true } },
    },
  });
  const toExitIds = activeEnrollments
    .filter((enrollment) =>
      stopConditionsMatchEvent(enrollment.sequence.stopConditions, input.event),
    )
    .map((enrollment) => enrollment.id);

  let exitedEnrollments = 0;
  if (toExitIds.length > 0) {
    const exited = await prisma.emailEnrollment.updateMany({
      where: { id: { in: toExitIds }, status: "ACTIVE" },
      data: {
        status: "EXITED",
        exitReason: `event:${input.event}`,
        exitedAt: now,
        nextRunAt: null,
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
    exitedEnrollments = exited.count;
  }

  const variables = {
    ...input.data,
    event: input.event,
    email: subscriber.email,
    ...(subscriber.name ? { name: subscriber.name } : {}),
  };

  // 2. Match approved templates triggered by this event.
  const matchingTemplates = await prisma.emailTemplate.findMany({
    where: {
      newsletterId: newsletter.id,
      triggerEvent: input.event,
      status: "APPROVED",
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });

  const queuedDeliveries: Array<{
    deliveryId: string;
    templateId: string;
    templateKey: string;
    status: EmailDeliveryStatus;
  }> = [];

  for (const template of matchingTemplates) {
    if (subscriber.status === "BOUNCED") continue;
    if (template.category === "MARKETING" && subscriber.status !== "ACTIVE") {
      continue;
    }

    const idempotencyKey = `${input.idempotencyKey}:tpl:${template.id}`;
    await prisma.emailDelivery.createMany({
      data: [
        {
          newsletterId: newsletter.id,
          templateId: template.id,
          subscriberId: subscriber.id,
          idempotencyKey,
          kind: "TRANSACTIONAL",
          variables: jsonInput(variables),
          status: "QUEUED",
        },
      ],
      skipDuplicates: true,
    });

    const delivery = await prisma.emailDelivery.findUnique({
      where: { idempotencyKey },
      select: { id: true, status: true },
    });
    if (!delivery) continue;

    let finalStatus: EmailDeliveryStatus = delivery.status;
    if (input.dispatchImmediately && delivery.status === "QUEUED") {
      try {
        const result = await dispatchEmailDelivery(delivery.id);
        finalStatus = result.status;
      } catch {
        // Leave queued for the minute cron worker to retry safely.
      }
    }
    queuedDeliveries.push({
      deliveryId: delivery.id,
      templateId: template.id,
      templateKey: template.key,
      status: finalStatus,
    });
  }

  // 3. Match active EVENT sequences and enroll active subscribers.
  const enrolledSequences: Array<{
    enrollmentId: string;
    sequenceId: string;
    sequenceKey: string;
    nextRunAt: Date | null;
  }> = [];

  if (subscriber.status === "ACTIVE") {
    const sequences = await prisma.emailSequence.findMany({
      where: {
        newsletterId: newsletter.id,
        status: "ACTIVE",
        triggerType: "EVENT",
      },
      include: {
        steps: {
          orderBy: { position: "asc" },
          take: 1,
        },
      },
    });
    for (const sequence of sequences) {
      if (!sequenceTriggerMatchesEvent(sequence.triggerConfig, input.event)) {
        continue;
      }
      const firstStep = sequence.steps[0];
      if (!firstStep) continue;
      const nextRunAt = new Date(
        now.getTime() + firstStep.delayMinutes * 60_000,
      );
      await prisma.emailEnrollment.createMany({
        data: [
          {
            sequenceId: sequence.id,
            subscriberId: subscriber.id,
            status: "ACTIVE",
            currentStepPosition: firstStep.position,
            nextRunAt,
            contextData: jsonInput(variables),
          },
        ],
        skipDuplicates: true,
      });
      const enrollment = await prisma.emailEnrollment.findUnique({
        where: {
          sequenceId_subscriberId: {
            sequenceId: sequence.id,
            subscriberId: subscriber.id,
          },
        },
        select: { id: true, nextRunAt: true },
      });
      if (enrollment) {
        enrolledSequences.push({
          enrollmentId: enrollment.id,
          sequenceId: sequence.id,
          sequenceKey: sequence.key,
          nextRunAt: enrollment.nextRunAt,
        });
      }
    }
  }

  return {
    event: input.event,
    subscriberId: subscriber.id,
    subscriberStatus: subscriber.status,
    queuedDeliveries,
    enrolledSequences,
    exitedEnrollments,
  };
}
