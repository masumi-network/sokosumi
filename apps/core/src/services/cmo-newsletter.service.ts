import * as Sentry from "@sentry/node";
import { type NewsletterBlock, newsletterContentSchema } from "@sokosumi/utils";
import { sendEmails } from "@/clients/email.client";
import { conflict } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import type {
  CreateCmoNewsletterIssueRequest,
  PutCmoNewsletterRequest,
  SendCmoNewsletterIssueRequest,
  UpdateCmoNewsletterIssueRequest,
} from "@/schemas/cmo-newsletter.schema";
import {
  type AddNewsletterSubscriberRequest,
  type ImportNewsletterSubscribersRequest,
  newsletterBrandSchema,
  newsletterIssueSchema,
  newsletterSchema,
  newsletterTemplateSchema,
} from "@/schemas/newsletter.schema";
import {
  CmoConflictError,
  CmoForbiddenError,
  type Cuso,
  type CusoTarget,
  cmoPayer,
  requireCuso,
} from "@/services/cmo-cuso.service";
import { readCmoPieceText } from "@/services/cmo-strategy.service";
import {
  approvedMarketingStrategy,
  listMarketingStrategyFiles,
  mayApproveMarketingStrategy,
  parseMarketingPlan,
} from "@/services/marketing-strategy.service";
import {
  addNewsletterSubscriber,
  countNewsletterSubscribers,
  getNewsletter,
  importNewsletterSubscribers,
  type NewsletterScope,
  type NewsletterSubscriberAdder,
  putNewsletter,
} from "@/services/newsletter.service";
import { getNewsletterAnalytics } from "@/services/newsletter-analytics.service";
import {
  approveNewsletterIssue,
  cancelNewsletterIssue,
  createNewsletterIssue,
  getNewsletterIssue,
  listNewsletterIssues,
  patchNewsletterIssue,
  scheduleNewsletterIssue,
  submitNewsletterIssue,
} from "@/services/newsletter-issues.service";
import { sendNewsletterIssue } from "@/services/newsletter-send.service";
import {
  checkNewsletterSendingDomain,
  getNewsletterSendingDomain,
  putNewsletterSendingDomain,
  resolveNewsletterSendingContext,
} from "@/services/newsletter-sending-domain.service";
import {
  isTestCopyProject,
  TEST_COPY_NOTHING_AT_ONCE,
} from "@/services/project-test-copy";

const MAX_RECENT_SUBSCRIBERS = 50;
const MAX_RECENT_ISSUES = 30;

function scopeOf(cuso: Cuso): NewsletterScope {
  return { projectId: cuso.projectId, workspaceId: cuso.workspaceId };
}

/**
 * Converts Markdown-like founder prose into Core's safe newsletter editor
 * blocks (`# ` -> H1, `## ` -> H2, `---` -> divider, paragraphs -> text).
 */
export function markdownToNewsletterBlocks(body: string): NewsletterBlock[] {
  const normalized = body.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const chunks = normalized.split(/\n{2,}/);
  const blocks: NewsletterBlock[] = [];
  for (const raw of chunks) {
    const chunk = raw.trim();
    if (!chunk) continue;
    if (/^-{3,}$/.test(chunk) || /^\*{3,}$/.test(chunk)) {
      blocks.push({ type: "divider" });
      continue;
    }
    const h1 = chunk.match(/^#\s+(.+)$/);
    if (h1 && !chunk.includes("\n")) {
      blocks.push({
        type: "heading",
        level: 1,
        text: h1[1]!.trim().slice(0, 1000),
      });
      continue;
    }
    const h2 = chunk.match(/^##+\s+(.+)$/);
    if (h2 && !chunk.includes("\n")) {
      blocks.push({
        type: "heading",
        level: 2,
        text: h2[1]!.trim().slice(0, 1000),
      });
      continue;
    }
    blocks.push({ type: "text", text: chunk.slice(0, 100_000) });
  }
  return blocks.slice(0, 200);
}

/** Strips a leading `# Title` line when importing a calendar Markdown file. */
function stripLeadingMarkdownTitle(text: string): string {
  const trimmed = text.replace(/\r\n/g, "\n").trim();
  const lines = trimmed.split("\n");
  if (lines[0]?.startsWith("# ")) {
    return lines.slice(1).join("\n").trim();
  }
  return trimmed;
}

async function viewerCanManageNewsletter(
  cuso: Cuso,
  userId: string,
): Promise<boolean> {
  const { organizationId } = await cmoPayer(cuso);
  return mayApproveMarketingStrategy(userId, {
    id: cuso.workspaceId,
    userId: null,
    organizationId,
  });
}

/**
 * Owner/admin write guard for CMO Newsletter. Test copies never configure,
 * confirm subscribers, or send mail (ADR 0073).
 */
export async function requireNewsletterOwner(
  target: CusoTarget,
): Promise<Cuso> {
  const cuso = await requireCuso(target);
  if (await isTestCopyProject(cuso.projectId)) {
    throw new CmoConflictError(TEST_COPY_NOTHING_AT_ONCE);
  }
  if (!(await viewerCanManageNewsletter(cuso, target.userId))) {
    throw new CmoForbiddenError(
      "Only an owner or admin manages the newsletter",
    );
  }
  return cuso;
}

async function readCalendarNewsletterDrafts(projectId: string) {
  const approved = await approvedMarketingStrategy(projectId);
  if (!approved) return [];
  const plan = parseMarketingPlan(approved.plan);
  if (!plan) return [];
  const files = await listMarketingStrategyFiles(approved);
  const items: Array<{
    entryId: string;
    title: string;
    date: string | null;
    preview: string;
  }> = [];
  for (const entry of plan.calendar) {
    if (entry.channel.toLowerCase() !== "newsletter") continue;
    if (entry.status === "skipped") continue;
    const hasFile = files.has(entry.id);
    const draft = (entry.draft ?? "").trim();
    if (!hasFile && !draft) continue;
    items.push({
      entryId: entry.id,
      title: entry.title,
      date: entry.date ?? null,
      preview: (draft || entry.brief || "Draft ready to load").slice(0, 280),
    });
  }
  return items;
}

/**
 * CMO sends only from the business's own verified sending domain so no
 * Sokosumi fallback domain ever appears in subscriber inboxes.
 */
async function requireVerifiedCmoSendingDomain(projectId: string) {
  const domain = await prisma.newsletterSendingDomain.findUnique({
    where: { projectId },
    select: { status: true, fromAddress: true, warmupPausedAt: true },
  });
  if (!domain || domain.status !== "VERIFIED") {
    throw conflict(
      "Verify your own sending address before sending emails from CMO",
    );
  }
  if (domain.warmupPausedAt) {
    throw conflict(
      "Newsletter sending domain warm-up is paused. Resume it before sending.",
    );
  }
  return domain;
}

export async function getCmoNewsletter(target: CusoTarget) {
  const cuso = await requireCuso(target);
  const scope = scopeOf(cuso);
  const [
    newsletter,
    sendingDomain,
    viewerCanManage,
    isTestCopy,
    user,
    bot,
    draftPieces,
  ] = await Promise.all([
    prisma.newsletter.findUnique({ where: scope }),
    getNewsletterSendingDomain(cuso.projectId),
    viewerCanManageNewsletter(cuso, target.userId),
    isTestCopyProject(cuso.projectId),
    prisma.user.findUnique({
      where: { id: target.userId },
      select: { email: true, name: true },
    }),
    prisma.sokoBot.findUnique({
      where: { id: cuso.sokoBotId },
      select: { ingestTimezone: true },
    }),
    readCalendarNewsletterDrafts(cuso.projectId),
  ]);

  // CMO requires a verified own sending domain so Sokosumi's shared domain never leaks.
  const fallbackAvailable = false;

  if (!newsletter) {
    return {
      newsletter: null,
      defaultName: `${cuso.businessName} Newsletter`,
      defaultSenderName: cuso.businessName,
      defaultReplyTo: user?.email ?? null,
      subscriberCounts: { PENDING: 0, ACTIVE: 0, UNSUBSCRIBED: 0, BOUNCED: 0 },
      subscribers: [],
      sendingDomain: {
        sendingDomain,
        canManage: viewerCanManage && !isTestCopy,
        fallbackAvailable,
      },
      issues: [],
      draftPieces,
      analytics: null,
      viewerCanManage,
      isTestCopy,
      timeZone: bot?.ingestTimezone || "UTC",
    };
  }

  const [subscriberCounts, subscribers, issuesPage, analyticsResult] =
    await Promise.all([
      countNewsletterSubscribers(newsletter.id),
      viewerCanManage
        ? prisma.newsletterSubscriber.findMany({
            where: { newsletterId: newsletter.id },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            take: MAX_RECENT_SUBSCRIBERS,
            select: {
              id: true,
              email: true,
              name: true,
              status: true,
              source: true,
              createdAt: true,
            },
          })
        : Promise.resolve([]),
      listNewsletterIssues(scope, { limit: MAX_RECENT_ISSUES }),
      getNewsletterAnalytics(scope, {}),
    ]);

  return {
    newsletter: newsletterSchema.parse(newsletter),
    defaultName: `${cuso.businessName} Newsletter`,
    defaultSenderName: cuso.businessName,
    defaultReplyTo: user?.email ?? null,
    subscriberCounts,
    subscribers,
    sendingDomain: {
      sendingDomain,
      canManage: viewerCanManage && !isTestCopy,
      fallbackAvailable,
    },
    issues: issuesPage.issues.map((issue) =>
      newsletterIssueSchema.parse(issue),
    ),
    draftPieces,
    analytics: {
      sent: analyticsResult.totals.sent,
      delivered: analyticsResult.totals.delivered,
      uniqueOpens: analyticsResult.totals.uniqueOpens,
      uniqueClicks: analyticsResult.totals.uniqueClicks,
      openRate: analyticsResult.totals.openRate,
      clickRate: analyticsResult.totals.clickRate,
      unsubscribes: analyticsResult.totals.unsubscribes ?? 0,
      bounces: analyticsResult.totals.bounces,
    },
    viewerCanManage,
    isTestCopy,
    timeZone: bot?.ingestTimezone || "UTC",
  };
}

export async function saveCmoNewsletterSettings(
  target: CusoTarget,
  input: PutCmoNewsletterRequest,
) {
  const cuso = await requireNewsletterOwner(target);
  const scope = scopeOf(cuso);
  const existing = await prisma.newsletter.findUnique({ where: scope });
  const existingBrand = existing
    ? newsletterBrandSchema.parse(existing.brand)
    : {};
  await putNewsletter(scope, {
    name: input.name,
    senderName: input.senderName,
    replyTo: input.replyTo,
    brand: input.brand ?? existingBrand,
    welcomeEmailEnabled:
      input.welcomeEmailEnabled ?? existing?.welcomeEmailEnabled ?? false,
    welcomeSubject:
      input.welcomeSubject !== undefined
        ? input.welcomeSubject
        : (existing?.welcomeSubject ?? null),
    welcomeBody:
      input.welcomeBody !== undefined
        ? input.welcomeBody
        : (existing?.welcomeBody ?? null),
  });
  return getCmoNewsletter(target);
}

export async function addCmoNewsletterSubscriber(
  target: CusoTarget,
  input: AddNewsletterSubscriberRequest,
  requester: NewsletterSubscriberAdder["requester"],
) {
  const cuso = await requireNewsletterOwner(target);
  if (input.consent === "ASK") {
    await requireVerifiedCmoSendingDomain(cuso.projectId);
  }
  const scope = scopeOf(cuso);
  await addNewsletterSubscriber(scope, input, {
    actor: {
      workspaceId: cuso.workspaceId,
      userId: target.userId,
      sokoBotId: null,
    },
    requester,
  });
  return getCmoNewsletter(target);
}

export async function importCmoNewsletterSubscribers(
  target: CusoTarget,
  input: ImportNewsletterSubscribersRequest,
  request: Request,
) {
  const cuso = await requireNewsletterOwner(target);
  if (input.consent === "ASK") {
    await requireVerifiedCmoSendingDomain(cuso.projectId);
  }
  const scope = scopeOf(cuso);
  const result = await importNewsletterSubscribers(scope, input, {
    actor: {
      workspaceId: cuso.workspaceId,
      userId: target.userId,
      sokoBotId: null,
    },
    requester: request,
  });
  return {
    result,
    state: await getCmoNewsletter(target),
  };
}

export async function createCmoNewsletterIssue(
  target: CusoTarget,
  input: CreateCmoNewsletterIssueRequest,
) {
  const cuso = await requireNewsletterOwner(target);
  const scope = scopeOf(cuso);
  let body = input.body?.trim() ?? "";
  if (!body && input.entryId) {
    const pieceText = await readCmoPieceText({
      ...target,
      entryId: input.entryId,
    });
    body = stripLeadingMarkdownTitle(pieceText);
  }
  const content = markdownToNewsletterBlocks(body);
  if (content.length === 0) {
    throw conflict("Write some newsletter text before saving an issue");
  }
  await createNewsletterIssue(scope, {
    subject: input.subject,
    previewText: input.previewText ?? null,
    template: "TEXT",
    content,
  });
  return getCmoNewsletter(target);
}

export async function updateCmoNewsletterIssue(
  target: CusoTarget,
  issueId: string,
  input: UpdateCmoNewsletterIssueRequest,
) {
  const cuso = await requireNewsletterOwner(target);
  const scope = scopeOf(cuso);
  const content =
    input.body !== undefined
      ? markdownToNewsletterBlocks(input.body)
      : undefined;
  if (content !== undefined && content.length === 0) {
    throw conflict("Write some newsletter text before saving an issue");
  }
  await patchNewsletterIssue(scope, issueId, {
    revision: input.revision,
    ...(input.subject !== undefined ? { subject: input.subject } : {}),
    ...(input.previewText !== undefined
      ? { previewText: input.previewText }
      : {}),
    ...(content !== undefined ? { content } : {}),
  });
  return getCmoNewsletter(target);
}

/**
 * First-party CMO approval & send/schedule flow (ADR 0077):
 * - Owner/admin only, non-test-copy only.
 * - Transitions DRAFT -> NEEDS_APPROVAL without creating a Sokosumi Task,
 *   records human approval, and schedules or sends immediately.
 */
export async function sendCmoNewsletterIssue(
  target: CusoTarget,
  issueId: string,
  input: SendCmoNewsletterIssueRequest,
) {
  const cuso = await requireNewsletterOwner(target);
  const scope = scopeOf(cuso);
  let issue = await getNewsletterIssue(scope, issueId);
  if (issue.revision !== input.revision) {
    throw conflict("Newsletter issue changed; refresh and try again");
  }
  if (issue.status !== "DRAFT" && issue.status !== "NEEDS_APPROVAL") {
    throw conflict("Only draft or needs-approval issues can be sent");
  }
  // Pre-check sender and active subscribers before mutating status or revision.
  await requireVerifiedCmoSendingDomain(cuso.projectId);
  const activeCount = await prisma.newsletterSubscriber.count({
    where: { newsletterId: issue.newsletterId, status: "ACTIVE" },
  });
  if (activeCount === 0) {
    throw conflict("Add at least one active subscriber before sending");
  }
  const sendNow = !input.scheduledAt;
  const scheduledAt = input.scheduledAt
    ? new Date(input.scheduledAt)
    : new Date();
  let timezone = input.timezone;
  if (!timezone) {
    const bot = await prisma.sokoBot.findUnique({
      where: { id: cuso.sokoBotId },
      select: { ingestTimezone: true },
    });
    timezone = bot?.ingestTimezone || "UTC";
  }
  // Skip Sokosumi approval Task creation (`context = null`) so zero Tasks leak.
  if (issue.status === "DRAFT") {
    issue = await submitNewsletterIssue(scope, issueId, issue.revision, null);
  }
  if (!issue.approvedAt || !issue.approvedByUserId) {
    issue = await approveNewsletterIssue(
      scope,
      issueId,
      issue.revision,
      target.userId,
    );
  }
  const scheduled = await scheduleNewsletterIssue(
    scope,
    issueId,
    issue.revision,
    scheduledAt,
    timezone,
    sendNow,
  );
  if (sendNow) {
    try {
      await sendNewsletterIssue(scheduled.id);
    } catch (error) {
      // Keep the scheduled issue available to the cron worker if the inline attempt fails.
      Sentry.captureException(error);
    }
  }
  return getCmoNewsletter(target);
}

export async function cancelCmoNewsletterIssue(
  target: CusoTarget,
  issueId: string,
  revision: number,
) {
  const cuso = await requireNewsletterOwner(target);
  const scope = scopeOf(cuso);
  await cancelNewsletterIssue(scope, issueId, revision);
  return getCmoNewsletter(target);
}

export async function setCmoNewsletterSendingDomain(
  target: CusoTarget,
  fromAddress: string,
) {
  const cuso = await requireNewsletterOwner(target);
  await putNewsletterSendingDomain(cuso.projectId, fromAddress);
  return getCmoNewsletter(target);
}

export async function verifyCmoNewsletterSendingDomain(target: CusoTarget) {
  const cuso = await requireNewsletterOwner(target);
  await checkNewsletterSendingDomain(cuso.projectId);
  return getCmoNewsletter(target);
}

/**
 * Sends a single preview email of an issue strictly to the authenticated
 * owner/admin's own email address from their verified custom sending domain.
 * Never mutates issue state, revision, or subscriber send records.
 */
export async function sendCmoNewsletterTestEmail(
  target: CusoTarget,
  issueId: string,
): Promise<{ sentTo: string }> {
  const cuso = await requireNewsletterOwner(target);
  const scope = scopeOf(cuso);
  await requireVerifiedCmoSendingDomain(cuso.projectId);
  const [newsletter, issue, user] = await Promise.all([
    getNewsletter(scope),
    getNewsletterIssue(scope, issueId),
    prisma.user.findUnique({
      where: { id: target.userId },
      select: { email: true, emailVerified: true },
    }),
  ]);
  const recipient = user?.email?.trim();
  if (!recipient) {
    throw conflict(
      "Add an email address on your account before sending a test",
    );
  }
  if (!user?.emailVerified) {
    throw conflict("Verify your account email address before sending a test");
  }
  const { sender } = await resolveNewsletterSendingContext(newsletter);
  const brand = newsletterBrandSchema.parse(newsletter.brand);
  const content = newsletterContentSchema.parse(issue.content);
  const template = newsletterTemplateSchema.parse(issue.template);
  const { renderNewsletterEmail } = await import("@sokosumi/email");
  const rendered = await renderNewsletterEmail({
    newsletter: {
      name: newsletter.name,
      brand,
    },
    issue: {
      subject: `[Test] ${issue.subject}`,
      previewText: issue.previewText,
      template,
      content,
    },
    unsubscribeUrl: "#",
  });
  await sendEmails([
    {
      to: recipient,
      ...rendered,
      tag: "newsletter-test",
      ...sender,
    },
  ]);
  return { sentTo: recipient };
}
