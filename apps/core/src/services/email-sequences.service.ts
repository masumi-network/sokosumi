import type {
  EmailEnrollmentStatus,
  EmailSequence,
  Prisma,
} from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";

import { conflict, notFound, unprocessableEntity } from "@/helpers/error";
import {
  createPaginationMeta,
  parseCursorPagination,
} from "@/helpers/pagination";
import {
  isPrismaRecordNotFoundError,
  isPrismaUniqueViolation,
} from "@/helpers/prisma";
import { jsonInput } from "@/helpers/prisma-json";
import { escapeLikeText } from "@/helpers/query-params";
import prisma, { type DbClient } from "@/lib/db/prisma";
import type {
  CreateEmailEnrollmentRequest,
  CreateEmailSequenceRequest,
  ListEmailEnrollmentsQuery,
  ListEmailSequencesQuery,
  PatchEmailSequenceRequest,
  SetEmailSequenceStepsRequest,
} from "@/schemas/email-automation.schema";
import {
  type EmailAutomationCreator,
  ensureProjectNewsletter,
} from "@/services/email-templates.service";
import type { NewsletterScope } from "@/services/newsletter.service";
import { requireScopedProject } from "@/services/project-social-connections.service";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeTriggerConfig(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function normalizeStopConditions(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function normalizeQuietHours(value: unknown) {
  return isRecord(value) ? value : null;
}

async function assertTemplatesOwnedByNewsletter(
  newsletterId: string,
  templateIds: string[],
  client: DbClient,
) {
  const uniqueIds = [...new Set(templateIds)];
  if (!uniqueIds.length) return;
  const templates = await client.emailTemplate.findMany({
    where: { id: { in: uniqueIds }, newsletterId },
    select: { id: true, status: true },
  });
  if (templates.length !== uniqueIds.length) {
    throw notFound(
      "One or more email templates were not found in this project",
    );
  }
  return templates;
}

export async function listEmailSequences(
  scope: NewsletterScope,
  query: ListEmailSequencesQuery,
) {
  const newsletter = await ensureProjectNewsletter(scope);
  const { cursor, take } = parseCursorPagination(query);
  const match = query.search
    ? { contains: escapeLikeText(query.search), mode: "insensitive" as const }
    : null;
  const where: Prisma.EmailSequenceWhereInput = {
    newsletterId: newsletter.id,
    projectId: scope.projectId,
    workspaceId: scope.workspaceId,
    ...(query.status !== undefined ? { status: query.status } : {}),
    ...(query.triggerType !== undefined
      ? { triggerType: query.triggerType }
      : {}),
    ...(match
      ? { OR: [{ key: match }, { name: match }, { description: match }] }
      : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.emailSequence.findMany({
      where,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: take + 1,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      include: {
        _count: { select: { steps: true } },
      },
    }),
    prisma.emailSequence.count({ where }),
  ]);
  const page = rows.slice(0, take);
  const activeCounts = page.length
    ? await prisma.emailEnrollment.groupBy({
        by: ["sequenceId"],
        where: {
          sequenceId: { in: page.map((s) => s.id) },
          status: "ACTIVE",
        },
        _count: { _all: true },
      })
    : [];
  const activeBySequence = new Map(
    activeCounts.map((row) => [row.sequenceId, row._count._all]),
  );
  return {
    sequences: page.map(({ _count, ...sequence }) => ({
      ...sequence,
      triggerConfig: normalizeTriggerConfig(sequence.triggerConfig),
      stopConditions: normalizeStopConditions(sequence.stopConditions),
      quietHours: normalizeQuietHours(sequence.quietHours),
      stepCount: _count.steps,
      activeEnrollmentCount: activeBySequence.get(sequence.id) ?? 0,
    })),
    pagination: createPaginationMeta(
      page,
      total,
      take,
      rows.length > take,
      cursor,
    ),
  };
}

export async function getEmailSequence(
  scope: NewsletterScope,
  sequenceId: string,
  client: DbClient = prisma,
) {
  await requireScopedProject(scope, { client });
  const sequence = await client.emailSequence.findFirst({
    where: {
      id: sequenceId,
      projectId: scope.projectId,
      workspaceId: scope.workspaceId,
    },
    include: {
      steps: {
        orderBy: { position: "asc" },
        include: {
          template: {
            select: { id: true, key: true, name: true, status: true },
          },
        },
      },
    },
  });
  if (!sequence) throw notFound("Email sequence not found");
  const groups = await client.emailEnrollment.groupBy({
    by: ["status"],
    where: { sequenceId: sequence.id },
    _count: { _all: true },
  });
  const enrollmentCounts: Record<EmailEnrollmentStatus, number> = {
    ACTIVE: 0,
    COMPLETED: 0,
    EXITED: 0,
    PAUSED: 0,
    FAILED: 0,
  };
  for (const group of groups) {
    enrollmentCounts[group.status] = group._count._all;
  }
  return {
    ...sequence,
    triggerConfig: normalizeTriggerConfig(sequence.triggerConfig),
    stopConditions: normalizeStopConditions(sequence.stopConditions),
    quietHours: normalizeQuietHours(sequence.quietHours),
    stepCount: sequence.steps.length,
    activeEnrollmentCount: enrollmentCounts.ACTIVE,
    steps: sequence.steps.map(({ template, ...step }) => ({
      ...step,
      templateKey: template.key,
      templateName: template.name,
      templateStatus: template.status,
      condition: isRecord(step.condition) ? step.condition : null,
    })),
    enrollmentCounts,
  };
}

export async function createEmailSequence(
  scope: NewsletterScope,
  input: CreateEmailSequenceRequest,
  creator: EmailAutomationCreator = {},
): Promise<Awaited<ReturnType<typeof getEmailSequence>>> {
  const newsletter = await ensureProjectNewsletter(scope);
  if (input.status === "ACTIVE" && (!input.steps || input.steps.length === 0)) {
    throw unprocessableEntity(
      "An active email sequence must have at least one step",
    );
  }
  const now = new Date();
  let created: EmailSequence;
  try {
    created = await prisma.$transaction(async (tx) => {
      if (input.steps?.length) {
        const templates = await assertTemplatesOwnedByNewsletter(
          newsletter.id,
          input.steps.map((s) => s.templateId),
          tx,
        );
        if (input.status === "ACTIVE") {
          const unapproved = templates?.find((t) => t.status !== "APPROVED");
          if (unapproved) {
            throw conflict(
              "All step templates must be APPROVED before activating a sequence",
            );
          }
        }
      }
      const seq = await tx.emailSequence.create({
        data: {
          newsletterId: newsletter.id,
          projectId: scope.projectId,
          workspaceId: scope.workspaceId,
          key: input.key,
          name: input.name,
          description: input.description ?? null,
          status: input.status,
          triggerType: input.triggerType,
          triggerConfig: jsonInput(input.triggerConfig),
          stopConditions: jsonInput(input.stopConditions),
          quietHours:
            input.quietHours !== undefined && input.quietHours !== null
              ? jsonInput(input.quietHours)
              : PrismaRaw.DbNull,
          ...(input.status === "ACTIVE"
            ? {
                approvedAt: now,
                approvedByUserId: creator.creatorUserId ?? null,
              }
            : {}),
          creatorUserId: creator.creatorUserId ?? null,
          creatorCoworkerId: creator.creatorCoworkerId ?? null,
          creatorSokoBotId: creator.creatorSokoBotId ?? null,
        },
      });
      if (input.steps?.length) {
        await tx.emailSequenceStep.createMany({
          data: input.steps.map((step, index) => ({
            sequenceId: seq.id,
            position: index,
            delayMinutes: step.delayMinutes,
            templateId: step.templateId,
            condition:
              step.condition !== undefined && step.condition !== null
                ? jsonInput(step.condition)
                : PrismaRaw.DbNull,
          })),
        });
      }
      return seq;
    });
  } catch (error) {
    if (isPrismaUniqueViolation(error)) {
      throw conflict(`Email sequence key "${input.key}" already exists`);
    }
    throw error;
  }
  return getEmailSequence(scope, created.id);
}

export async function updateEmailSequence(
  scope: NewsletterScope,
  sequenceId: string,
  input: PatchEmailSequenceRequest,
  actorUserId?: string | null,
) {
  const existing = await getEmailSequence(scope, sequenceId);
  if (input.revision !== undefined && existing.revision !== input.revision) {
    throw conflict(
      "Email sequence was modified concurrently; reload and retry with its current revision",
    );
  }
  if (input.status === "ACTIVE") {
    if (existing.steps.length === 0) {
      throw conflict("Add at least one step before activating a sequence");
    }
    const unapproved = existing.steps.find(
      (step) => step.templateStatus !== "APPROVED",
    );
    if (unapproved) {
      throw conflict(
        `Template "${unapproved.templateKey ?? unapproved.templateId}" must be APPROVED before activating this sequence`,
      );
    }
  }
  const now = new Date();
  try {
    await prisma.emailSequence.update({
      where: { id: existing.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined
          ? { description: input.description }
          : {}),
        ...(input.triggerType !== undefined
          ? { triggerType: input.triggerType }
          : {}),
        ...(input.triggerConfig !== undefined
          ? { triggerConfig: jsonInput(input.triggerConfig) }
          : {}),
        ...(input.stopConditions !== undefined
          ? { stopConditions: jsonInput(input.stopConditions) }
          : {}),
        ...(input.quietHours !== undefined
          ? {
              quietHours:
                input.quietHours === null
                  ? PrismaRaw.DbNull
                  : jsonInput(input.quietHours),
            }
          : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.status === "ACTIVE" && existing.status !== "ACTIVE"
          ? { approvedAt: now, approvedByUserId: actorUserId ?? null }
          : {}),
        revision: { increment: 1 },
      },
    });
  } catch (error) {
    if (isPrismaRecordNotFoundError(error)) {
      throw notFound("Email sequence not found");
    }
    throw error;
  }
  return getEmailSequence(scope, existing.id);
}

export async function setEmailSequenceSteps(
  scope: NewsletterScope,
  sequenceId: string,
  input: SetEmailSequenceStepsRequest,
) {
  const existing = await getEmailSequence(scope, sequenceId);
  if (existing.status === "ACTIVE" && input.steps.length === 0) {
    throw conflict("Pause the sequence before removing all of its steps");
  }
  await prisma.$transaction(async (tx) => {
    const templates = await assertTemplatesOwnedByNewsletter(
      existing.newsletterId,
      input.steps.map((step) => step.templateId),
      tx,
    );
    if (existing.status === "ACTIVE") {
      const unapproved = templates?.find((t) => t.status !== "APPROVED");
      if (unapproved) {
        throw conflict(
          "Every step template in an ACTIVE sequence must be APPROVED",
        );
      }
    }
    await tx.emailSequenceStep.deleteMany({
      where: { sequenceId: existing.id },
    });
    if (input.steps.length > 0) {
      await tx.emailSequenceStep.createMany({
        data: input.steps.map((step, index) => ({
          sequenceId: existing.id,
          position: index,
          delayMinutes: step.delayMinutes,
          templateId: step.templateId,
          condition:
            step.condition !== undefined && step.condition !== null
              ? jsonInput(step.condition)
              : PrismaRaw.DbNull,
        })),
      });
    }
    await tx.emailSequence.update({
      where: { id: existing.id },
      data: { revision: { increment: 1 } },
    });
  });
  return getEmailSequence(scope, existing.id);
}

export async function activateEmailSequence(
  scope: NewsletterScope,
  sequenceId: string,
  actorUserId?: string | null,
) {
  return updateEmailSequence(
    scope,
    sequenceId,
    { status: "ACTIVE" },
    actorUserId,
  );
}

export async function pauseEmailSequence(
  scope: NewsletterScope,
  sequenceId: string,
) {
  return updateEmailSequence(scope, sequenceId, { status: "PAUSED" });
}

export async function deleteEmailSequence(
  scope: NewsletterScope,
  sequenceId: string,
): Promise<void> {
  const existing = await getEmailSequence(scope, sequenceId);
  if (existing.status === "ACTIVE") {
    throw conflict("Pause the email sequence before deleting it");
  }
  await prisma.emailSequence.delete({ where: { id: existing.id } });
}

export async function listEmailSequenceEnrollments(
  scope: NewsletterScope,
  sequenceId: string,
  query: ListEmailEnrollmentsQuery,
) {
  const sequence = await getEmailSequence(scope, sequenceId);
  const { cursor, take } = parseCursorPagination(query);
  const where: Prisma.EmailEnrollmentWhereInput = {
    sequenceId: sequence.id,
    ...(query.status !== undefined ? { status: query.status } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.emailEnrollment.findMany({
      where,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: take + 1,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: {
        subscriber: { select: { email: true, name: true } },
      },
    }),
    prisma.emailEnrollment.count({ where }),
  ]);
  const page = rows.slice(0, take);
  return {
    enrollments: page.map(({ subscriber, ...enrollment }) => ({
      ...enrollment,
      subscriberEmail: subscriber.email,
      subscriberName: subscriber.name,
      contextData: isRecord(enrollment.contextData)
        ? enrollment.contextData
        : {},
    })),
    pagination: createPaginationMeta(
      page,
      total,
      take,
      rows.length > take,
      cursor,
    ),
  };
}

export async function enrollSubscriberInSequence(
  scope: NewsletterScope,
  sequenceId: string,
  input: CreateEmailEnrollmentRequest,
) {
  const sequence = await getEmailSequence(scope, sequenceId);
  if (sequence.status !== "ACTIVE") {
    throw conflict("Activate the sequence before enrolling subscribers");
  }
  const firstStep = sequence.steps[0];
  if (!firstStep) {
    throw conflict("Sequence has no steps to run");
  }
  const email = input.email.trim().toLowerCase();
  const now = new Date();

  let subscriber = await prisma.newsletterSubscriber.findUnique({
    where: {
      newsletterId_email: { newsletterId: sequence.newsletterId, email },
    },
  });
  if (!subscriber) {
    subscriber = await prisma.newsletterSubscriber.create({
      data: {
        newsletterId: sequence.newsletterId,
        email,
        name: input.name ?? null,
        status: "ACTIVE",
        source: "API",
        consentAt: now,
        confirmedAt: now,
      },
    });
  } else if (
    subscriber.status === "UNSUBSCRIBED" ||
    subscriber.status === "BOUNCED"
  ) {
    throw conflict(
      `Subscriber is ${subscriber.status.toLowerCase()} and cannot be enrolled`,
    );
  }

  const nextRunAt = new Date(now.getTime() + firstStep.delayMinutes * 60_000);
  const contextData = {
    ...input.contextData,
    email: subscriber.email,
    ...(subscriber.name ? { name: subscriber.name } : {}),
  };

  try {
    const enrollment = await prisma.emailEnrollment.create({
      data: {
        sequenceId: sequence.id,
        subscriberId: subscriber.id,
        status: "ACTIVE",
        currentStepPosition: 0,
        nextRunAt,
        contextData: jsonInput(contextData),
      },
      include: { subscriber: { select: { email: true, name: true } } },
    });
    return {
      ...enrollment,
      subscriberEmail: enrollment.subscriber.email,
      subscriberName: enrollment.subscriber.name,
      contextData,
    };
  } catch (error) {
    if (isPrismaUniqueViolation(error)) {
      const existing = await prisma.emailEnrollment.findUnique({
        where: {
          sequenceId_subscriberId: {
            sequenceId: sequence.id,
            subscriberId: subscriber.id,
          },
        },
        include: { subscriber: { select: { email: true, name: true } } },
      });
      if (existing) {
        return {
          ...existing,
          subscriberEmail: existing.subscriber.email,
          subscriberName: existing.subscriber.name,
          contextData: isRecord(existing.contextData)
            ? existing.contextData
            : {},
        };
      }
    }
    throw error;
  }
}

export async function exitEmailEnrollment(
  scope: NewsletterScope,
  sequenceId: string,
  enrollmentId: string,
  reason = "manual_exit",
) {
  const sequence = await getEmailSequence(scope, sequenceId);
  const existing = await prisma.emailEnrollment.findFirst({
    where: { id: enrollmentId, sequenceId: sequence.id },
  });
  if (!existing) throw notFound("Email enrollment not found");
  const now = new Date();
  const updated = await prisma.emailEnrollment.update({
    where: { id: existing.id },
    data: {
      status: "EXITED",
      exitReason: reason,
      exitedAt: now,
      nextRunAt: null,
      leaseToken: null,
      leaseExpiresAt: null,
    },
    include: { subscriber: { select: { email: true, name: true } } },
  });
  return {
    ...updated,
    subscriberEmail: updated.subscriber.email,
    subscriberName: updated.subscriber.name,
    contextData: isRecord(updated.contextData) ? updated.contextData : {},
  };
}
