import { randomBytes } from "node:crypto";
import {
  Channel,
  type NewsletterIssue,
  type Prisma,
  TaskStatus,
} from "@sokosumi/database";
import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import {
  CORE_API_ERROR_KINDS,
  canArchiveTaskStatus,
  type NewsletterBrand,
} from "@sokosumi/utils";
import slugify from "slugify";
import { conflict, notFound, unprocessableEntity } from "@/helpers/error";
import {
  createPaginationMeta,
  parseCursorPagination,
} from "@/helpers/pagination";
import { jsonInput } from "@/helpers/prisma-json";
import { applyGuardedTaskStatusUpdate } from "@/helpers/task-event-charge";
import prisma from "@/lib/db/prisma";
import type { SokoBotAuthenticationContext } from "@/middleware/auth";
import {
  type CreateNewsletterIssueRequest,
  type ListNewsletterIssuesQuery,
  newsletterBrandSchema,
  type PatchNewsletterIssueRequest,
} from "@/schemas/newsletter.schema";
import {
  getNewsletter,
  type NewsletterScope,
} from "@/services/newsletter.service";
import { findNewsletterIssueIds } from "@/services/newsletter-issue-search";
import { assertNewsletterSenderConfigured } from "@/services/newsletter-sending-domain.service";
import {
  createTaskForActor,
  type TaskDomainActor,
} from "@/services/task-domain.service";
import { archiveTaskRecord } from "@/services/task-domain-archive";

type NewsletterClient = Prisma.TransactionClient | typeof prisma;

async function withApproverNames(
  issues: NewsletterIssue[],
  client: NewsletterClient = prisma,
) {
  const ids = [
    ...new Set(
      issues.flatMap((issue) =>
        issue.approvedByUserId ? [issue.approvedByUserId] : [],
      ),
    ),
  ];
  const users = ids.length
    ? await client.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true },
      })
    : [];
  const names = new Map(users.map((user) => [user.id, user.name]));
  return issues.map((issue) => ({
    ...issue,
    approvedByName: issue.approvedByUserId
      ? (names.get(issue.approvedByUserId) ?? null)
      : null,
  }));
}

export async function listNewsletterIssues(
  scope: NewsletterScope,
  query: ListNewsletterIssuesQuery,
) {
  const newsletter = await getNewsletter(scope);
  const { cursor, take } = parseCursorPagination(query);
  const range =
    query.from && query.to
      ? { gte: new Date(query.from), lt: new Date(query.to) }
      : null;
  const where: Prisma.NewsletterIssueWhereInput = {
    ...scope,
    newsletterId: newsletter.id,
    ...(query.status !== undefined ? { status: query.status } : {}),
    // An issue is delivered at its schedule; an issue sent without one, at sentAt.
    ...(range
      ? { OR: [{ scheduledAt: range }, { scheduledAt: null, sentAt: range }] }
      : {}),
  };
  async function readSearchPage(
    search: string,
  ): Promise<[NewsletterIssue[], number]> {
    const { ids, total } = await findNewsletterIssueIds(
      scope,
      newsletter.id,
      query,
      search,
      take + 1,
    );
    const issues = await prisma.newsletterIssue.findMany({
      where: { ...where, id: { in: ids } },
    });
    const byId = new Map(issues.map((issue) => [issue.id, issue]));
    return [ids.flatMap((id) => byId.get(id) ?? []), total];
  }
  const [issues, total] = query.search
    ? await readSearchPage(query.search)
    : await Promise.all([
        prisma.newsletterIssue.findMany({
          where,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          take: take + 1,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        }),
        prisma.newsletterIssue.count({ where }),
      ]);
  const page = issues.slice(0, take);
  return {
    issues: await withApproverNames(page),
    pagination: createPaginationMeta(
      page,
      total,
      take,
      issues.length > take,
      cursor,
    ),
  };
}

export async function createNewsletterIssue(
  scope: NewsletterScope,
  input: CreateNewsletterIssueRequest,
  {
    client = prisma,
    creatorSokoBotId,
  }: {
    client?: NewsletterClient;
    creatorSokoBotId?: string;
  } = {},
) {
  const newsletter = await getNewsletter(scope, client);
  for (let attempt = 0; ; attempt++) {
    const publicSlug = `${slugify(input.subject, { lower: true, strict: true }) || "issue"}-${randomBytes(4).toString("hex")}`;
    try {
      return await client.newsletterIssue.create({
        data: {
          ...scope,
          newsletterId: newsletter.id,
          subject: input.subject,
          template: input.template,
          content: jsonInput(input.content),
          ...(input.previewText !== undefined
            ? { previewText: input.previewText }
            : {}),
          publicSlug,
          ...(creatorSokoBotId ? { creatorSokoBotId } : {}),
        },
      });
    } catch (error) {
      if (!isPrismaUniqueViolation(error)) throw error;
      if (attempt >= 2) throw conflict("Issue slug is taken; retry creating");
    }
  }
}

export async function getNewsletterIssue(
  scope: NewsletterScope,
  issueId: string,
  client: NewsletterClient = prisma,
) {
  const newsletter = await getNewsletter(scope, client);
  const issue = await client.newsletterIssue.findUnique({
    where: { ...scope, id: issueId, newsletterId: newsletter.id },
  });
  if (!issue) throw notFound("Newsletter issue not found");
  return (await withApproverNames([issue], client))[0]!;
}

/**
 * Renders issue content with the sending renderer and the newsletter's brand,
 * or a draft design when the studio passes one. Never saves or sends
 * anything; the unsubscribe link is a placeholder.
 */
export async function renderNewsletterIssuePreview(
  scope: NewsletterScope,
  issue: CreateNewsletterIssueRequest,
  brand?: NewsletterBrand,
) {
  const newsletter = await getNewsletter(scope);
  const { renderNewsletterEmail } = await import("@sokosumi/email");
  return renderNewsletterEmail({
    newsletter: {
      name: newsletter.name,
      brand: brand ?? newsletterBrandSchema.parse(newsletter.brand),
    },
    issue,
    unsubscribeUrl: "#",
  });
}

/** Runs in the caller's transaction when given one, else in its own. */
function inTransaction<T>(
  client: Prisma.TransactionClient | undefined,
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  return client ? operation(client) : prisma.$transaction(operation);
}

export async function patchNewsletterIssue(
  scope: NewsletterScope,
  issueId: string,
  input: PatchNewsletterIssueRequest,
  client?: Prisma.TransactionClient,
) {
  const issue = await getNewsletterIssue(scope, issueId, client);
  if (issue.status !== "DRAFT" && issue.status !== "NEEDS_APPROVAL") {
    throw conflict("Only draft or needs-approval issues can be edited");
  }
  if (issue.revision !== input.revision) {
    throw conflict("Newsletter issue changed; refresh and try again");
  }
  const { revision, subject, previewText, template, content } = input;
  // Guard both revision and status against concurrent edits or scheduling.
  return inTransaction(client, async (tx) => {
    const { count } = await tx.newsletterIssue.updateMany({
      where: {
        ...scope,
        id: issueId,
        newsletterId: issue.newsletterId,
        revision,
        status: { in: ["DRAFT", "NEEDS_APPROVAL"] },
      },
      data: {
        ...(subject !== undefined ? { subject } : {}),
        ...(previewText !== undefined ? { previewText } : {}),
        ...(template !== undefined ? { template } : {}),
        ...(content !== undefined ? { content: jsonInput(content) } : {}),
        status: "DRAFT",
        approvedAt: null,
        approvedByUserId: null,
        revision: { increment: 1 },
      },
    });
    if (!count)
      throw conflict("Newsletter issue changed; refresh and try again");
    await setApprovalTaskStatus(tx, issue, TaskStatus.READY);
    return tx.newsletterIssue.findUniqueOrThrow({ where: { id: issueId } });
  });
}

async function setApprovalTaskStatus(
  tx: Prisma.TransactionClient,
  issue: NewsletterIssue,
  status: "READY" | "COMPLETED",
  userId: string | null = null,
) {
  if (!issue.taskId) return;
  const task = await tx.task.findFirst({
    where: {
      id: issue.taskId,
      projectId: issue.projectId,
      workspaceId: issue.workspaceId,
      archivedAt: null,
    },
  });
  // An archived or moved Task must not block editing or cancelling delivery.
  if (!task) return null;
  if (task.status === status) return task;
  await applyGuardedTaskStatusUpdate({
    tx,
    taskId: task.id,
    expectedStatus: task.status,
    eventStatus: status,
  });
  await tx.taskEvent.create({
    data: { taskId: task.id, status, userId, channel: Channel.SOKOSUMI },
  });
  return task;
}

async function transitionNewsletterIssue(
  scope: NewsletterScope,
  issueId: string,
  revision: number,
  status: NewsletterIssue["status"],
  data: Prisma.NewsletterIssueUpdateManyMutationInput,
  effect?: (
    issue: NewsletterIssue,
    tx: Prisma.TransactionClient,
  ) => Promise<void>,
  client?: Prisma.TransactionClient,
) {
  const issue = await getNewsletterIssue(scope, issueId, client);
  if (issue.status !== status || issue.revision !== revision) {
    throw conflict("Newsletter issue changed; refresh and try again");
  }
  const updated = await inTransaction(client, async (tx) => {
    const { count } = await tx.newsletterIssue.updateMany({
      where: {
        ...scope,
        id: issue.id,
        newsletterId: issue.newsletterId,
        revision,
        status,
      },
      data: { ...data, revision: { increment: 1 } },
    });
    if (!count)
      throw conflict("Newsletter issue changed; refresh and try again");
    await effect?.(issue, tx);
    return tx.newsletterIssue.findUniqueOrThrow({ where: { id: issueId } });
  });
  return (await withApproverNames([updated], client))[0]!;
}

export interface NewsletterTaskContext {
  actor: TaskDomainActor;
  ownerId: string | null;
  organizationId: string | null;
  humanUserId: string | null;
}

/**
 * A Soko Bot's approval Task keeps the bot as its submitter, under its owner
 * (none for a shared bot), and is left for a person to pick up.
 */
export function sokoBotNewsletterTaskContext(
  auth: SokoBotAuthenticationContext,
): NewsletterTaskContext {
  return {
    actor: { kind: "soko_bot", sokoBotId: auth.sokoBotId },
    ownerId: auth.userId,
    organizationId: auth.organizationId,
    humanUserId: null,
  };
}

/** Runs in the caller's transaction when given one, else in its own. Pass `null` for `context` when a first-party screen (such as CMO) approves directly without creating a Sokosumi Task. */
export function submitNewsletterIssue(
  scope: NewsletterScope,
  issueId: string,
  revision: number,
  context: NewsletterTaskContext | null,
  client?: Prisma.TransactionClient,
) {
  return transitionNewsletterIssue(
    scope,
    issueId,
    revision,
    "DRAFT",
    {
      status: "NEEDS_APPROVAL",
      approvedAt: null,
      approvedByUserId: null,
    },
    async (issue, tx) => {
      if (!context) return;
      if (issue.taskId) {
        const task = await setApprovalTaskStatus(
          tx,
          issue,
          TaskStatus.READY,
          context.humanUserId,
        );
        if (task) {
          await tx.task.update({
            where: { id: task.id },
            data: {
              name: `Approve newsletter: ${issue.subject}`,
              assigneeId: null,
              assigneeSokoBotId: null,
              assigneeUserId: context.humanUserId,
            },
          });
          return;
        }
      }
      const task = await createTaskForActor(
        {
          actor: context.actor,
          ownerId: context.ownerId,
          organizationId: context.organizationId,
          ...scope,
          name: `Approve newsletter: ${issue.subject}`,
          assigneeUserId: context.humanUserId,
          status: TaskStatus.READY,
        },
        tx,
      );
      await tx.newsletterIssue.update({
        where: { id: issue.id },
        data: { taskId: task.id },
      });
    },
    client,
  );
}

export function approveNewsletterIssue(
  scope: NewsletterScope,
  issueId: string,
  revision: number,
  userId: string,
) {
  return transitionNewsletterIssue(
    scope,
    issueId,
    revision,
    "NEEDS_APPROVAL",
    {
      approvedByUserId: userId,
      approvedAt: new Date(),
    },
    async (issue, tx) => {
      if (issue.approvedAt)
        throw conflict("Newsletter issue is already approved");
      await setApprovalTaskStatus(tx, issue, TaskStatus.COMPLETED, userId);
    },
  );
}

export function scheduleNewsletterIssue(
  scope: NewsletterScope,
  issueId: string,
  revision: number,
  scheduledAt: Date,
  timezone: string,
  sendNow = false,
) {
  const now = Date.now();
  if (
    !sendNow &&
    (scheduledAt.getTime() < now + 60_000 ||
      scheduledAt.getTime() > now + 365 * 24 * 60 * 60_000)
  ) {
    throw unprocessableEntity(
      "Schedule between one minute and one year from now",
    );
  }
  return transitionNewsletterIssue(
    scope,
    issueId,
    revision,
    "NEEDS_APPROVAL",
    {
      status: "SCHEDULED",
      scheduledAt,
      timezone,
    },
    async (issue, tx) => {
      if (!issue.approvedAt || !issue.approvedByUserId) {
        throw conflict("A human must approve this newsletter issue first", {
          kind: CORE_API_ERROR_KINDS.NEWSLETTER_APPROVAL_REQUIRED,
        });
      }
      await assertNewsletterSenderConfigured(issue.projectId, tx);
      const subscribers = await tx.newsletterSubscriber.count({
        where: { newsletterId: issue.newsletterId, status: "ACTIVE" },
      });
      if (!subscribers) {
        throw conflict("Add at least one active subscriber before sending", {
          kind: CORE_API_ERROR_KINDS.NEWSLETTER_NO_ACTIVE_SUBSCRIBERS,
        });
      }
    },
  );
}

export function cancelNewsletterIssue(
  scope: NewsletterScope,
  issueId: string,
  revision: number,
) {
  return transitionNewsletterIssue(
    scope,
    issueId,
    revision,
    "SCHEDULED",
    {
      status: "DRAFT",
      scheduledAt: null,
      timezone: null,
      approvedAt: null,
      approvedByUserId: null,
    },
    async (issue, tx) => {
      await setApprovalTaskStatus(tx, issue, TaskStatus.READY);
    },
  );
}

export async function deleteNewsletterIssue(
  scope: NewsletterScope,
  issueId: string,
  {
    revision,
    client,
  }: { revision?: number; client?: Prisma.TransactionClient } = {},
) {
  const issue = await getNewsletterIssue(scope, issueId, client);
  if (issue.status !== "DRAFT" && issue.status !== "CANCELED") {
    throw conflict("Only draft or canceled issues can be deleted");
  }
  if (revision !== undefined && issue.revision !== revision) {
    throw conflict("Newsletter issue changed; refresh and try again");
  }
  const where: Prisma.NewsletterIssueWhereInput = {
    ...scope,
    id: issueId,
    newsletterId: issue.newsletterId,
    revision: issue.revision,
    status: { in: ["DRAFT", "CANCELED"] },
  };
  await inTransaction(client, async (tx) => {
    const { count } = await tx.newsletterIssue.deleteMany({ where });
    if (!count) throw conflict("Only draft or canceled issues can be deleted");
    if (!issue.taskId) return;
    // Close the approval Task so no open review is left for a deleted issue.
    const task = await tx.task.findFirst({
      where: {
        id: issue.taskId,
        projectId: issue.projectId,
        workspaceId: issue.workspaceId,
        archivedAt: null,
      },
    });
    if (task && canArchiveTaskStatus(task.status))
      await archiveTaskRecord(tx, task);
  });
}
