import { randomBytes } from "node:crypto";
import type {
  EmailTemplate,
  Newsletter,
  NewsletterSendingDomain,
  Prisma,
} from "@sokosumi/database";
import {
  extractTemplateVariables,
  interpolateNewsletterBlocks,
  interpolateTemplateText,
  renderNewsletterEmail,
} from "@sokosumi/email";
import { emailTemplateContentSchema } from "@sokosumi/utils";
import slugify from "slugify";

import { sendEmail } from "@/clients/email.client";
import { getEnv } from "@/config/env";
import { conflict, notFound } from "@/helpers/error";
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
  CreateEmailTemplateRequest,
  ListEmailTemplatesQuery,
  PatchEmailTemplateRequest,
  PreviewEmailTemplateRequest,
  TestSendEmailTemplateRequest,
} from "@/schemas/email-automation.schema";
import {
  newsletterBrandSchema,
  newsletterTemplateSchema,
} from "@/schemas/newsletter.schema";
import type { NewsletterScope } from "@/services/newsletter.service";
import { requireScopedProject } from "@/services/project-social-connections.service";

export interface EmailAutomationCreator {
  creatorUserId?: string | null;
  creatorCoworkerId?: string | null;
  creatorSokoBotId?: string | null;
}

export interface ProjectEmailSenderContext {
  sender: { from: string; replyTo: string };
  domain: NewsletterSendingDomain | null;
  paused: boolean;
}

function sanitizeDisplayName(name: string): string {
  return name.replace(/["\\\r\n]/g, " ").trim() || "Sokosumi";
}

/**
 * Ensures the project has a backing `Newsletter` record so any Sokosumi project
 * can use transactional emails, drip sequences, subscribers, and analytics
 * without requiring manual setup of the legacy newsletter settings page first.
 */
export async function ensureProjectNewsletter(
  scope: NewsletterScope,
  client: DbClient = prisma,
): Promise<Newsletter> {
  await requireScopedProject(scope, { client });
  const existing = await client.newsletter.findUnique({ where: scope });
  if (existing) return existing;

  const [project, sendingDomain] = await Promise.all([
    client.project.findUnique({
      where: { id: scope.projectId },
      select: { name: true },
    }),
    client.newsletterSendingDomain.findUnique({
      where: { projectId: scope.projectId },
      select: { fromAddress: true, status: true },
    }),
  ]);
  const projectName = project?.name?.trim() || "Email";
  const replyTo =
    sendingDomain?.status === "VERIFIED"
      ? sendingDomain.fromAddress
      : getEnv().RESEND_FROM_EMAIL;

  for (let attempt = 0; attempt < 3; attempt++) {
    const publicSlug = `${slugify(projectName, { lower: true, strict: true }) || "email"}-${randomBytes(4).toString("hex")}`;
    try {
      return await client.newsletter.create({
        data: {
          projectId: scope.projectId,
          workspaceId: scope.workspaceId,
          name: projectName,
          senderName: projectName,
          replyTo,
          brand: jsonInput({}),
          publicSlug,
        },
      });
    } catch (error) {
      if (!isPrismaUniqueViolation(error)) throw error;
      const raceWinner = await client.newsletter.findUnique({ where: scope });
      if (raceWinner) return raceWinner;
    }
  }
  throw conflict("Could not initialize project email settings; retry saving");
}

/**
 * Resolves the sender for a project's automated emails:
 * 1. Verified custom `NewsletterSendingDomain` connected to the project.
 * 2. Fallback to `RESEND_FROM_EMAIL` when no verified custom domain exists yet.
 */
export async function resolveProjectEmailSender(
  newsletter: Pick<Newsletter, "projectId" | "senderName" | "replyTo">,
  client: Pick<DbClient, "newsletterSendingDomain"> = prisma,
): Promise<ProjectEmailSenderContext> {
  const row = await client.newsletterSendingDomain.findUnique({
    where: { projectId: newsletter.projectId },
  });
  const displayName = sanitizeDisplayName(newsletter.senderName);
  if (row && (row.status === "VERIFIED" || row.warmupPausedAt)) {
    return {
      sender: {
        from: `"${displayName}" <${row.fromAddress}>`,
        replyTo: newsletter.replyTo,
      },
      domain: row,
      paused: Boolean(row.warmupPausedAt),
    };
  }
  const fallbackEmail = getEnv().RESEND_FROM_EMAIL;
  return {
    sender: {
      from: `"${displayName}" <${fallbackEmail}>`,
      replyTo: newsletter.replyTo,
    },
    domain: null,
    paused: false,
  };
}

export async function listEmailTemplates(
  scope: NewsletterScope,
  query: ListEmailTemplatesQuery,
) {
  const newsletter = await ensureProjectNewsletter(scope);
  const { cursor, take } = parseCursorPagination(query);
  const match = query.search
    ? { contains: escapeLikeText(query.search), mode: "insensitive" as const }
    : null;
  const where: Prisma.EmailTemplateWhereInput = {
    newsletterId: newsletter.id,
    projectId: scope.projectId,
    workspaceId: scope.workspaceId,
    ...(query.category !== undefined ? { category: query.category } : {}),
    ...(query.status !== undefined ? { status: query.status } : {}),
    ...(match
      ? {
          OR: [
            { key: match },
            { name: match },
            { subjectTemplate: match },
            { triggerEvent: match },
          ],
        }
      : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.emailTemplate.findMany({
      where,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: take + 1,
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    }),
    prisma.emailTemplate.count({ where }),
  ]);
  const page = rows.slice(0, take);
  return {
    templates: page,
    pagination: createPaginationMeta(
      page,
      total,
      take,
      rows.length > take,
      cursor,
    ),
  };
}

export async function getEmailTemplate(
  scope: NewsletterScope,
  templateId: string,
  client: DbClient = prisma,
): Promise<EmailTemplate> {
  await requireScopedProject(scope, { client });
  const template = await client.emailTemplate.findFirst({
    where: {
      id: templateId,
      projectId: scope.projectId,
      workspaceId: scope.workspaceId,
    },
  });
  if (!template) throw notFound("Email template not found");
  return template;
}

export async function createEmailTemplate(
  scope: NewsletterScope,
  input: CreateEmailTemplateRequest,
  creator: EmailAutomationCreator = {},
  client: DbClient = prisma,
): Promise<EmailTemplate> {
  const newsletter = await ensureProjectNewsletter(scope, client);
  const now = new Date();
  try {
    return await client.emailTemplate.create({
      data: {
        newsletterId: newsletter.id,
        projectId: scope.projectId,
        workspaceId: scope.workspaceId,
        key: input.key,
        name: input.name,
        category: input.category,
        triggerEvent: input.triggerEvent ?? null,
        subjectTemplate: input.subjectTemplate,
        previewTextTemplate: input.previewTextTemplate ?? null,
        template: input.template,
        content: jsonInput(input.content),
        status: input.status,
        ...(input.status === "APPROVED"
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
  } catch (error) {
    if (isPrismaUniqueViolation(error)) {
      throw conflict(`Email template key "${input.key}" already exists`);
    }
    throw error;
  }
}

export async function updateEmailTemplate(
  scope: NewsletterScope,
  templateId: string,
  input: PatchEmailTemplateRequest,
  actorUserId?: string | null,
  client: DbClient = prisma,
): Promise<EmailTemplate> {
  const existing = await getEmailTemplate(scope, templateId, client);
  if (input.revision !== undefined && existing.revision !== input.revision) {
    throw conflict(
      "Email template was modified concurrently; reload and retry with its current revision",
    );
  }
  const nextStatus = input.status ?? existing.status;
  const now = new Date();
  try {
    return await client.emailTemplate.update({
      where: { id: existing.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.triggerEvent !== undefined
          ? { triggerEvent: input.triggerEvent }
          : {}),
        ...(input.subjectTemplate !== undefined
          ? { subjectTemplate: input.subjectTemplate }
          : {}),
        ...(input.previewTextTemplate !== undefined
          ? { previewTextTemplate: input.previewTextTemplate }
          : {}),
        ...(input.template !== undefined ? { template: input.template } : {}),
        ...(input.content !== undefined
          ? { content: jsonInput(input.content) }
          : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(nextStatus === "APPROVED" && existing.status !== "APPROVED"
          ? { approvedAt: now, approvedByUserId: actorUserId ?? null }
          : {}),
        revision: { increment: 1 },
      },
    });
  } catch (error) {
    if (isPrismaRecordNotFoundError(error)) {
      throw notFound("Email template not found");
    }
    throw error;
  }
}

export async function deleteEmailTemplate(
  scope: NewsletterScope,
  templateId: string,
  client: DbClient = prisma,
): Promise<void> {
  const existing = await getEmailTemplate(scope, templateId, client);
  const [stepCount, deliveryCount] = await Promise.all([
    client.emailSequenceStep.count({ where: { templateId: existing.id } }),
    client.emailDelivery.count({ where: { templateId: existing.id } }),
  ]);
  if (stepCount > 0) {
    throw conflict(
      "Email template is used by a sequence step; remove it from steps or archive the template instead",
    );
  }
  if (deliveryCount > 0) {
    throw conflict(
      "Email template has delivery history; archive it instead of deleting",
    );
  }
  await client.emailTemplate.delete({ where: { id: existing.id } });
}

export async function renderEmailTemplateWithVariables(params: {
  newsletter: Pick<Newsletter, "name" | "brand">;
  subjectTemplate: string;
  previewTextTemplate?: string | null;
  template: string;
  content: unknown;
  category: "TRANSACTIONAL" | "MARKETING";
  variables: Record<string, unknown>;
  unsubscribeUrl: string;
  brandOverride?: unknown;
}) {
  const brand = newsletterBrandSchema.parse(
    params.brandOverride ?? params.newsletter.brand,
  );
  const rawBlocks = emailTemplateContentSchema.parse(params.content);
  const subject =
    interpolateTemplateText(params.subjectTemplate, params.variables, {
      singleLine: true,
    }) || params.newsletter.name;
  const previewText = params.previewTextTemplate
    ? interpolateTemplateText(params.previewTextTemplate, params.variables, {
        singleLine: true,
      }) || null
    : null;
  const interpolatedBlocks = interpolateNewsletterBlocks(
    rawBlocks,
    params.variables,
  );
  const rendered = await renderNewsletterEmail({
    newsletter: { name: params.newsletter.name, brand },
    issue: {
      subject,
      previewText,
      template: newsletterTemplateSchema.parse(params.template),
      content: interpolatedBlocks,
    },
    unsubscribeUrl: params.unsubscribeUrl,
    showUnsubscribe: params.category !== "TRANSACTIONAL",
  });
  return {
    ...rendered,
    previewText,
    variables: extractTemplateVariables({
      subjectTemplate: params.subjectTemplate,
      previewTextTemplate: params.previewTextTemplate,
      content: rawBlocks,
    }),
  };
}

export async function previewEmailTemplate(
  scope: NewsletterScope,
  input: PreviewEmailTemplateRequest,
) {
  const newsletter = await ensureProjectNewsletter(scope);
  const saved = input.templateId
    ? await getEmailTemplate(scope, input.templateId)
    : null;
  const subjectTemplate = input.subjectTemplate ?? saved?.subjectTemplate ?? "";
  const previewTextTemplate =
    input.previewTextTemplate !== undefined
      ? input.previewTextTemplate
      : (saved?.previewTextTemplate ?? null);
  const template = input.template ?? saved?.template ?? "TEXT";
  const content = input.content ?? saved?.content ?? [];
  const category = input.category ?? saved?.category ?? "TRANSACTIONAL";
  return renderEmailTemplateWithVariables({
    newsletter,
    subjectTemplate,
    previewTextTemplate,
    template,
    content,
    category,
    variables: input.variables,
    unsubscribeUrl: "#",
    brandOverride: input.brand,
  });
}

export async function testSendEmailTemplate(
  scope: NewsletterScope,
  templateId: string,
  input: TestSendEmailTemplateRequest,
) {
  const newsletter = await ensureProjectNewsletter(scope);
  const template = await getEmailTemplate(scope, templateId);
  const { sender, paused } = await resolveProjectEmailSender(newsletter);
  if (paused) {
    throw conflict(
      "Sending domain warm-up is paused. Resume it in Newsletter settings before sending.",
    );
  }
  const rendered = await renderEmailTemplateWithVariables({
    newsletter,
    subjectTemplate: template.subjectTemplate,
    previewTextTemplate: template.previewTextTemplate,
    template: template.template,
    content: template.content,
    category: template.category,
    variables: input.variables,
    unsubscribeUrl: "#",
  });
  const recipients = Array.isArray(input.to) ? input.to : [input.to];
  const testSubject = `[TEST] ${rendered.subject}`;
  const providerMessageIds: string[] = [];
  for (const recipient of recipients) {
    const result = await sendEmail({
      to: recipient,
      subject: testSubject,
      html: rendered.html,
      text: rendered.text,
      tag: "email-automation-test",
      ...sender,
    });
    providerMessageIds.push(result.id);
  }
  return {
    sent: providerMessageIds.length,
    recipients,
    providerMessageIds,
    subject: testSubject,
  };
}
