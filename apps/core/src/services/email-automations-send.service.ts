import { randomUUID } from "node:crypto";
import type {
  EmailDeliveryKind,
  EmailDeliveryStatus,
} from "@sokosumi/database";

import { sendEmail } from "@/clients/email.client";
import { conflict } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { newsletterUnsubscribeOptions } from "@/lib/newsletter/email";
import {
  utcDay,
  warmupDailyCap,
  warmupDay,
} from "@/lib/newsletter/sending-domain-warmup";
import type { EmailAutomationAnalyticsQuery } from "@/schemas/email-automation.schema";
import {
  ensureProjectNewsletter,
  renderEmailTemplateWithVariables,
  resolveProjectEmailSender,
} from "@/services/email-templates.service";
import type { NewsletterScope } from "@/services/newsletter.service";
import { newsletterAnalyticsRange } from "@/services/newsletter-analytics.service";
import { pauseNewsletterSendingDomainIfUnhealthy } from "@/services/newsletter-sending-domain-warmup.service";

const LEASE_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
const BATCH_LIMIT = 50;

function errorMessage(error: unknown): string {
  return (
    error instanceof Error ? error.message : "Email automation delivery failed"
  ).slice(0, 2000);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Portion of a warming custom domain's daily cap reserved for transactional
 * emails so marketing drip steps never crowd out VIP invites or receipts.
 */
export function transactionalWarmupReserve(dailyCap: number): number {
  return Math.min(10, Math.ceil(dailyCap * 0.2));
}

function buildDeliveryVariables(
  raw: unknown,
  subscriber: { email: string; name: string | null },
): Record<string, unknown> {
  const base = isRecord(raw) ? { ...raw } : {};
  const name =
    typeof base.name === "string" && base.name.trim()
      ? base.name.trim()
      : (subscriber.name?.trim() ?? "");
  const firstName =
    typeof base.firstName === "string" && base.firstName.trim()
      ? base.firstName.trim()
      : (name.split(/\s+/)[0] ?? "");
  return {
    ...base,
    email: subscriber.email,
    name,
    firstName,
  };
}

function nextRunAfterQuietHours(now: Date, quietHours: unknown): Date | null {
  if (!isRecord(quietHours)) return null;
  const startHour = quietHours.startHour;
  const endHour = quietHours.endHour;
  const timezone = quietHours.timezone;
  if (
    typeof startHour !== "number" ||
    typeof endHour !== "number" ||
    typeof timezone !== "string" ||
    startHour === endHour
  ) {
    return null;
  }
  let currentHour: number;
  try {
    const formatted = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour: "numeric",
      hour12: false,
    }).format(now);
    currentHour = Number.parseInt(formatted, 10) % 24;
  } catch {
    return null;
  }
  const inQuietWindow =
    startHour < endHour
      ? currentHour >= startHour && currentHour < endHour
      : currentHour >= startHour || currentHour < endHour;
  if (!inQuietWindow) return null;

  const hoursUntilEnd = (endHour - currentHour + 24) % 24 || 1;
  return new Date(now.getTime() + hoursUntilEnd * 3_600_000);
}

export interface DispatchEmailDeliveryResult {
  deliveryId: string;
  status: EmailDeliveryStatus;
  deferred?: boolean;
  providerMessageId?: string | null;
  error?: string | null;
}

/**
 * Claims and dispatches a single queued `EmailDelivery` with a 5-minute lease
 * token, bounce/unsubscribe hard blocks, and warmup cap enforcement that
 * prioritizes TRANSACTIONAL sends over SEQUENCE sends.
 */
export async function dispatchEmailDelivery(
  deliveryId: string,
): Promise<DispatchEmailDeliveryResult> {
  const now = new Date();
  const leaseToken = randomUUID();
  const claimed = await prisma.emailDelivery.updateMany({
    where: {
      id: deliveryId,
      status: "QUEUED",
      attemptedAt: null,
      OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
    },
    data: {
      leaseToken,
      leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
    },
  });
  if (!claimed.count) {
    const current = await prisma.emailDelivery.findUnique({
      where: { id: deliveryId },
      select: { status: true, providerMessageId: true, error: true },
    });
    return {
      deliveryId,
      status: current?.status ?? "QUEUED",
      deferred: current?.status === "QUEUED",
      providerMessageId: current?.providerMessageId ?? null,
      error: current?.error ?? null,
    };
  }

  const fence = { id: deliveryId, status: "QUEUED" as const, leaseToken };

  const delivery = await prisma.emailDelivery.findUnique({
    where: { id: deliveryId },
    include: {
      newsletter: true,
      template: true,
      subscriber: true,
    },
  });
  if (!delivery) {
    return { deliveryId, status: "FAILED", error: "Delivery not found" };
  }

  // Hard deliverability guardrails rechecked immediately prior to send.
  if (delivery.subscriber.status === "BOUNCED") {
    const reason = "Subscriber email previously bounced";
    await prisma.emailDelivery.updateMany({
      where: fence,
      data: {
        status: "SKIPPED",
        error: reason,
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
    return { deliveryId, status: "SKIPPED", error: reason };
  }

  const isMarketing =
    delivery.kind === "SEQUENCE" || delivery.template.category === "MARKETING";
  if (isMarketing && delivery.subscriber.status !== "ACTIVE") {
    const reason = `Subscriber is ${delivery.subscriber.status.toLowerCase()}`;
    await prisma.emailDelivery.updateMany({
      where: fence,
      data: {
        status: "SKIPPED",
        error: reason,
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
    return { deliveryId, status: "SKIPPED", error: reason };
  }

  const { sender, domain, paused } = await resolveProjectEmailSender(
    delivery.newsletter,
  );
  if (paused) {
    const reason =
      "Sending domain warm-up is paused. Resume it in Newsletter settings.";
    await prisma.emailDelivery.updateMany({
      where: fence,
      data: {
        error: reason,
        leaseToken: null,
        leaseExpiresAt: new Date(Date.now() + LEASE_MS),
      },
    });
    return { deliveryId, status: "QUEUED", deferred: true, error: reason };
  }

  const variables = buildDeliveryVariables(
    delivery.variables,
    delivery.subscriber,
  );
  const unsubscribe = isMarketing
    ? newsletterUnsubscribeOptions({
        newsletterId: delivery.newsletterId,
        subscriberId: delivery.subscriberId,
      })
    : { unsubscribeUrl: "#", headers: undefined };

  const rendered = await renderEmailTemplateWithVariables({
    newsletter: delivery.newsletter,
    subjectTemplate: delivery.template.subjectTemplate,
    previewTextTemplate: delivery.template.previewTextTemplate,
    template: delivery.template.template,
    content: delivery.template.content,
    category: delivery.template.category,
    variables,
    unsubscribeUrl: unsubscribe.unsubscribeUrl,
  });

  // Atomically reserve warmup capacity and stamp attemptedAt before calling Resend.
  const reservation = await serializableTransaction(async (tx) => {
    const attemptedAt = new Date();
    if (domain) {
      const current = await tx.newsletterSendingDomain.findUnique({
        where: { id: domain.id },
      });
      if (
        !current ||
        current.status !== "VERIFIED" ||
        current.projectId !== delivery.newsletter.projectId ||
        current.warmupPausedAt
      ) {
        return {
          allowed: false as const,
          reason:
            "Sending domain warm-up is paused or the domain is unavailable",
          retryAt: new Date(attemptedAt.getTime() + LEASE_MS),
        };
      }
      const day = utcDay(attemptedAt);
      const cap = current.warmupStartedAt
        ? warmupDailyCap(warmupDay(current.warmupStartedAt, attemptedAt))
        : null;
      const used =
        current.warmupSentOnDayUtc?.getTime() === day.getTime()
          ? current.warmupSentCount
          : 0;
      if (cap !== null) {
        const effectiveCap =
          delivery.kind === "SEQUENCE"
            ? Math.max(0, cap - transactionalWarmupReserve(cap))
            : cap;
        if (used >= effectiveCap) {
          return {
            allowed: false as const,
            reason:
              delivery.kind === "SEQUENCE"
                ? "Daily warm-up headroom reserved for transactional emails"
                : "Sending domain daily warm-up limit reached",
            retryAt: new Date(day.getTime() + DAY_MS),
          };
        }
      }
      await tx.newsletterSendingDomain.update({
        where: { id: current.id },
        data: { warmupSentOnDayUtc: day, warmupSentCount: used + 1 },
      });
    }

    const reserved = await tx.emailDelivery.updateMany({
      where: { ...fence, attemptedAt: null },
      data: {
        attemptedAt,
        sendingDomainId: domain?.id ?? null,
        leaseExpiresAt: new Date(attemptedAt.getTime() + LEASE_MS),
      },
    });
    if (!reserved.count) {
      throw conflict("Email delivery lease was lost before dispatch");
    }
    return { allowed: true as const };
  }, "Sending domain capacity changed; retry email delivery");

  if (!reservation.allowed) {
    await prisma.emailDelivery.updateMany({
      where: fence,
      data: {
        error: reservation.reason,
        leaseToken: null,
        leaseExpiresAt: reservation.retryAt,
      },
    });
    return {
      deliveryId,
      status: "QUEUED",
      deferred: true,
      error: reservation.reason,
    };
  }

  try {
    const sent = await sendEmail({
      to: delivery.subscriber.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      tag:
        delivery.kind === "TRANSACTIONAL"
          ? "email-transactional"
          : "email-sequence",
      idempotencyKey: delivery.idempotencyKey,
      ...sender,
      ...(unsubscribe.headers ? { headers: unsubscribe.headers } : {}),
    });

    await prisma.emailDelivery.updateMany({
      where: { id: deliveryId, leaseToken },
      data: {
        status: "SENT",
        providerMessageId: sent.id,
        sentAt: new Date(),
        error: null,
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });

    if (domain) {
      await pauseNewsletterSendingDomainIfUnhealthy(domain.id);
    }

    return {
      deliveryId,
      status: "SENT",
      providerMessageId: sent.id,
    };
  } catch (error) {
    const message = errorMessage(error);
    await prisma.emailDelivery.updateMany({
      where: { id: deliveryId, leaseToken },
      data: {
        status: "FAILED",
        error: message,
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
    return { deliveryId, status: "FAILED", error: message };
  }
}

async function shouldExecuteStepCondition(
  condition: unknown,
  enrollment: {
    id: string;
    sequenceId: string;
    subscriberId: string;
    contextData: unknown;
  },
): Promise<boolean> {
  if (!isRecord(condition)) return true;

  if (typeof condition.ifNotClickedStep === "number") {
    const priorStep = await prisma.emailSequenceStep.findUnique({
      where: {
        sequenceId_position: {
          sequenceId: enrollment.sequenceId,
          position: condition.ifNotClickedStep,
        },
      },
      select: { id: true },
    });
    if (priorStep) {
      const clicked = await prisma.newsletterEvent.count({
        where: {
          subscriberId: enrollment.subscriberId,
          type: "CLICKED",
          delivery: { enrollmentId: enrollment.id, stepId: priorStep.id },
        },
      });
      if (clicked > 0) return false;
    }
  }

  if (typeof condition.ifNotOpenedStep === "number") {
    const priorStep = await prisma.emailSequenceStep.findUnique({
      where: {
        sequenceId_position: {
          sequenceId: enrollment.sequenceId,
          position: condition.ifNotOpenedStep,
        },
      },
      select: { id: true },
    });
    if (priorStep) {
      const opened = await prisma.newsletterEvent.count({
        where: {
          subscriberId: enrollment.subscriberId,
          type: "OPENED",
          delivery: { enrollmentId: enrollment.id, stepId: priorStep.id },
        },
      });
      if (opened > 0) return false;
    }
  }

  const context = isRecord(enrollment.contextData)
    ? enrollment.contextData
    : {};

  if (typeof condition.ifFieldEmpty === "string") {
    const value = context[condition.ifFieldEmpty];
    const isEmpty =
      value === undefined || value === null || value === "" || value === false;
    if (!isEmpty) return false;
  }

  if (isRecord(condition.ifFieldEquals)) {
    const field = condition.ifFieldEquals.field;
    if (typeof field === "string") {
      if (context[field] !== condition.ifFieldEquals.value) return false;
    }
  }

  return true;
}

/**
 * Claims and advances one due `EmailEnrollment` by evaluating quiet hours,
 * subscriber eligibility, and step conditions, then dispatching the step's
 * template and scheduling the next step.
 */
export async function processEmailEnrollment(enrollmentId: string) {
  const now = new Date();
  const leaseToken = randomUUID();
  const claimed = await prisma.emailEnrollment.updateMany({
    where: {
      id: enrollmentId,
      status: "ACTIVE",
      nextRunAt: { lte: now },
      OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
    },
    data: {
      leaseToken,
      leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
    },
  });
  if (!claimed.count) return;

  const fence = { id: enrollmentId, status: "ACTIVE" as const, leaseToken };

  const enrollment = await prisma.emailEnrollment.findUnique({
    where: { id: enrollmentId },
    include: {
      subscriber: true,
      sequence: {
        include: {
          steps: {
            orderBy: { position: "asc" },
            include: { template: true },
          },
        },
      },
    },
  });
  if (!enrollment) return;

  try {
    if (enrollment.sequence.status !== "ACTIVE") {
      await prisma.emailEnrollment.updateMany({
        where: fence,
        data: { leaseToken: null, leaseExpiresAt: null },
      });
      return;
    }

    if (enrollment.subscriber.status !== "ACTIVE") {
      await prisma.emailEnrollment.updateMany({
        where: fence,
        data: {
          status: "EXITED",
          exitReason: `subscriber_${enrollment.subscriber.status.toLowerCase()}`,
          exitedAt: now,
          nextRunAt: null,
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
      return;
    }

    const quietReschedule = nextRunAfterQuietHours(
      now,
      enrollment.sequence.quietHours,
    );
    if (quietReschedule) {
      await prisma.emailEnrollment.updateMany({
        where: fence,
        data: {
          nextRunAt: quietReschedule,
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
      return;
    }

    const step = enrollment.sequence.steps.find(
      (candidate) => candidate.position === enrollment.currentStepPosition,
    );
    if (!step) {
      await prisma.emailEnrollment.updateMany({
        where: fence,
        data: {
          status: "COMPLETED",
          completedAt: now,
          nextRunAt: null,
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
      return;
    }

    const nextStep = enrollment.sequence.steps.find(
      (candidate) => candidate.position > step.position,
    );

    const advance = async () => {
      const doneAt = new Date();
      if (nextStep) {
        await prisma.emailEnrollment.updateMany({
          where: fence,
          data: {
            currentStepPosition: nextStep.position,
            nextRunAt: new Date(
              doneAt.getTime() + nextStep.delayMinutes * 60_000,
            ),
            lastError: null,
            leaseToken: null,
            leaseExpiresAt: null,
          },
        });
      } else {
        await prisma.emailEnrollment.updateMany({
          where: fence,
          data: {
            status: "COMPLETED",
            completedAt: doneAt,
            nextRunAt: null,
            lastError: null,
            leaseToken: null,
            leaseExpiresAt: null,
          },
        });
      }
    };

    const conditionMet = await shouldExecuteStepCondition(
      step.condition,
      enrollment,
    );
    const idempotencyKey = `enrollment:${enrollment.id}:step:${step.id}`;

    if (!conditionMet) {
      await prisma.emailDelivery.createMany({
        data: [
          {
            newsletterId: enrollment.sequence.newsletterId,
            templateId: step.templateId,
            enrollmentId: enrollment.id,
            stepId: step.id,
            subscriberId: enrollment.subscriberId,
            idempotencyKey,
            kind: "SEQUENCE",
            variables: isRecord(enrollment.contextData)
              ? enrollment.contextData
              : {},
            status: "SKIPPED",
            error: "Step condition was not met",
          },
        ],
        skipDuplicates: true,
      });
      await advance();
      return;
    }

    if (step.template.status !== "APPROVED") {
      await prisma.emailEnrollment.updateMany({
        where: fence,
        data: {
          lastError: `Step template "${step.template.key}" is ${step.template.status}`,
          leaseToken: null,
          leaseExpiresAt: new Date(now.getTime() + LEASE_MS),
        },
      });
      return;
    }

    await prisma.emailDelivery.createMany({
      data: [
        {
          newsletterId: enrollment.sequence.newsletterId,
          templateId: step.templateId,
          enrollmentId: enrollment.id,
          stepId: step.id,
          subscriberId: enrollment.subscriberId,
          idempotencyKey,
          kind: "SEQUENCE",
          variables: isRecord(enrollment.contextData)
            ? enrollment.contextData
            : {},
          status: "QUEUED",
        },
      ],
      skipDuplicates: true,
    });

    const delivery = await prisma.emailDelivery.findUnique({
      where: { idempotencyKey },
      select: { id: true, status: true },
    });
    if (!delivery) return;

    const result =
      delivery.status === "QUEUED"
        ? await dispatchEmailDelivery(delivery.id)
        : { deliveryId: delivery.id, status: delivery.status };

    if (result.status === "SENT" || result.status === "SKIPPED") {
      await advance();
    } else if (result.status === "FAILED") {
      await prisma.emailEnrollment.updateMany({
        where: fence,
        data: {
          status: "FAILED",
          lastError: result.error ?? "Sequence step delivery failed",
          nextRunAt: null,
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
    } else {
      // Deferred (e.g. warmup cap reached): release lease and keep current step pending.
      await prisma.emailEnrollment.updateMany({
        where: fence,
        data: {
          lastError: result.error ?? null,
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
    }
  } catch (error) {
    await prisma.emailEnrollment.updateMany({
      where: fence,
      data: {
        lastError: errorMessage(error),
        leaseToken: null,
        leaseExpiresAt: null,
      },
    });
    throw error;
  }
}

/**
 * Minute cron worker for automated emails:
 * 1. Dispatches queued TRANSACTIONAL deliveries first (highest priority).
 * 2. Dispatches queued SEQUENCE deliveries second.
 * 3. Advances due ACTIVE EmailEnrollments.
 */
export async function sendDueEmailAutomations(
  options: { shouldContinue?: () => boolean } = {},
) {
  const now = new Date();

  const dispatchQueuedByKind = async (kind: EmailDeliveryKind) => {
    const due = await prisma.emailDelivery.findMany({
      where: {
        status: "QUEUED",
        kind,
        attemptedAt: null,
        OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: BATCH_LIMIT,
      select: { id: true },
    });
    for (const row of due) {
      if (options.shouldContinue && !options.shouldContinue()) return false;
      await dispatchEmailDelivery(row.id);
    }
    return true;
  };

  if (!(await dispatchQueuedByKind("TRANSACTIONAL"))) return;
  if (!(await dispatchQueuedByKind("SEQUENCE"))) return;

  const dueEnrollments = await prisma.emailEnrollment.findMany({
    where: {
      status: "ACTIVE",
      nextRunAt: { lte: now },
      sequence: { status: "ACTIVE" },
      OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
    },
    orderBy: [{ nextRunAt: "asc" }, { id: "asc" }],
    take: BATCH_LIMIT,
    select: { id: true },
  });
  for (const enrollment of dueEnrollments) {
    if (options.shouldContinue && !options.shouldContinue()) break;
    await processEmailEnrollment(enrollment.id);
  }
}

interface MetricAccumulator {
  queued: number;
  sent: number;
  skipped: number;
  failed: number;
  deliveredIds: Set<string>;
  openedSubscribers: Set<string>;
  clickedSubscribers: Set<string>;
  bouncedSubscribers: Set<string>;
  complainedSubscribers: Set<string>;
}

function createAccumulator(): MetricAccumulator {
  return {
    queued: 0,
    sent: 0,
    skipped: 0,
    failed: 0,
    deliveredIds: new Set(),
    openedSubscribers: new Set(),
    clickedSubscribers: new Set(),
    bouncedSubscribers: new Set(),
    complainedSubscribers: new Set(),
  };
}

function finalizeMetrics(acc: MetricAccumulator) {
  const delivered = acc.deliveredIds.size;
  const uniqueOpens = acc.openedSubscribers.size;
  const uniqueClicks = acc.clickedSubscribers.size;
  const denominator = delivered || acc.sent;
  return {
    queued: acc.queued,
    sent: acc.sent,
    skipped: acc.skipped,
    failed: acc.failed,
    delivered,
    uniqueOpens,
    uniqueClicks,
    bounces: acc.bouncedSubscribers.size,
    complaints: acc.complainedSubscribers.size,
    openRate: denominator ? uniqueOpens / denominator : 0,
    clickRate: denominator ? uniqueClicks / denominator : 0,
  };
}

export async function getEmailAutomationAnalytics(
  scope: NewsletterScope,
  query: EmailAutomationAnalyticsQuery,
) {
  const range = newsletterAnalyticsRange({
    from: query.from,
    to: query.to,
    limit: 20,
  });
  const newsletter = await ensureProjectNewsletter(scope);

  const [templates, sequences, deliveries] = await Promise.all([
    prisma.emailTemplate.findMany({
      where: {
        newsletterId: newsletter.id,
        ...(query.templateId ? { id: query.templateId } : {}),
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        key: true,
        name: true,
        category: true,
        status: true,
      },
    }),
    prisma.emailSequence.findMany({
      where: {
        newsletterId: newsletter.id,
        ...(query.sequenceId ? { id: query.sequenceId } : {}),
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      include: {
        steps: {
          orderBy: { position: "asc" },
          include: {
            template: { select: { id: true, key: true, name: true } },
          },
        },
        enrollments: {
          select: { status: true },
        },
      },
    }),
    prisma.emailDelivery.findMany({
      where: {
        newsletterId: newsletter.id,
        createdAt: { gte: range.start, lt: range.end },
        ...(query.templateId ? { templateId: query.templateId } : {}),
        ...(query.sequenceId
          ? { enrollment: { sequenceId: query.sequenceId } }
          : {}),
      },
      select: {
        id: true,
        templateId: true,
        stepId: true,
        subscriberId: true,
        status: true,
        events: {
          select: { type: true, subscriberId: true },
        },
      },
    }),
  ]);

  const totalsAcc = createAccumulator();
  const byTemplate = new Map<string, MetricAccumulator>();
  const byStep = new Map<string, MetricAccumulator>();

  const recordDelivery = (
    acc: MetricAccumulator,
    delivery: (typeof deliveries)[number],
  ) => {
    if (delivery.status === "QUEUED") acc.queued += 1;
    else if (delivery.status === "SENT") acc.sent += 1;
    else if (delivery.status === "SKIPPED") acc.skipped += 1;
    else if (delivery.status === "FAILED") acc.failed += 1;

    for (const event of delivery.events) {
      const subKey = event.subscriberId ?? delivery.subscriberId;
      if (event.type === "DELIVERED") acc.deliveredIds.add(delivery.id);
      else if (event.type === "OPENED") acc.openedSubscribers.add(subKey);
      else if (event.type === "CLICKED") acc.clickedSubscribers.add(subKey);
      else if (event.type === "BOUNCED") acc.bouncedSubscribers.add(subKey);
      else if (event.type === "COMPLAINED")
        acc.complainedSubscribers.add(subKey);
    }
  };

  for (const delivery of deliveries) {
    recordDelivery(totalsAcc, delivery);

    let tplAcc = byTemplate.get(delivery.templateId);
    if (!tplAcc) {
      tplAcc = createAccumulator();
      byTemplate.set(delivery.templateId, tplAcc);
    }
    recordDelivery(tplAcc, delivery);

    if (delivery.stepId) {
      let stepAcc = byStep.get(delivery.stepId);
      if (!stepAcc) {
        stepAcc = createAccumulator();
        byStep.set(delivery.stepId, stepAcc);
      }
      recordDelivery(stepAcc, delivery);
    }
  }

  return {
    from: range.from,
    to: range.to,
    totals: finalizeMetrics(totalsAcc),
    templates: templates.map((template) => ({
      templateId: template.id,
      key: template.key,
      name: template.name,
      category: template.category,
      status: template.status,
      ...finalizeMetrics(byTemplate.get(template.id) ?? createAccumulator()),
    })),
    sequences: sequences.map((sequence) => {
      const counts = {
        total: sequence.enrollments.length,
        active: 0,
        completed: 0,
        exited: 0,
        paused: 0,
        failed: 0,
      };
      for (const enrollment of sequence.enrollments) {
        if (enrollment.status === "ACTIVE") counts.active += 1;
        else if (enrollment.status === "COMPLETED") counts.completed += 1;
        else if (enrollment.status === "EXITED") counts.exited += 1;
        else if (enrollment.status === "PAUSED") counts.paused += 1;
        else if (enrollment.status === "FAILED") counts.failed += 1;
      }
      return {
        sequenceId: sequence.id,
        key: sequence.key,
        name: sequence.name,
        status: sequence.status,
        enrollments: counts,
        steps: sequence.steps.map((step) => ({
          stepId: step.id,
          position: step.position,
          delayMinutes: step.delayMinutes,
          templateId: step.templateId,
          templateKey: step.template.key,
          templateName: step.template.name,
          ...finalizeMetrics(byStep.get(step.id) ?? createAccumulator()),
        })),
      };
    }),
  };
}
