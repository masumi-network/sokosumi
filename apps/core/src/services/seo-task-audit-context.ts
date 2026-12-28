import { z } from "@hono/zod-openapi";
import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { canonicalJsonKey } from "@sokosumi/masumi/schemas";
import { seoTaskRequestPacket } from "@sokosumi/utils";
import { conflict, forbidden, notFound } from "@/helpers/error";
import { requireTaskWorkerContext } from "@/helpers/task-worker-context";
import { originalSeoAuditPacket } from "@/lib/seo/related-page-selection";
import {
  type AuthenticationContext,
  requireCoworkerAuthContext,
} from "@/middleware/auth";
import {
  SEO_MAX_PAGES,
  type SeoActor,
  seoUrlSchema,
} from "@/schemas/project-seo.schema";
import type { TaskWorkerContext } from "@/schemas/task-worker-context.schema";
import { requireLockedSeoOwner, seoOwnerWhere } from "./project-seo-store";

const approvedRequestSchema = z
  .object({
    pageUrls: z.array(seoUrlSchema).min(1).max(SEO_MAX_PAGES),
  })
  .refine((input) => new Set(input.pageUrls).size === input.pageUrls.length);

/** Load only frozen seed URLs and keep their approved order for inspection. */
export async function readApprovedSeoTaskPages(
  tx: Prisma.TransactionClient,
  actor: SeoActor,
  analysis: { request: Prisma.JsonValue; pageIds: string[] },
) {
  const parsed = approvedRequestSchema.safeParse(analysis.request);
  if (!parsed.success)
    throw conflict("The approved SEO page scope is unavailable");
  const { pageUrls } = parsed.data;
  const pages = await tx.projectSeoPage.findMany({
    where: { ...seoOwnerWhere(actor), id: { in: analysis.pageIds } },
    select: { id: true, url: true },
  });
  const byUrl = new Map(pages.map((page) => [page.url, page]));
  if (
    pages.length !== pageUrls.length ||
    analysis.pageIds.length !== pageUrls.length ||
    pageUrls.some((url) => !byUrl.has(url))
  )
    throw conflict("The approved SEO pages changed");

  return { pageUrls, pages: pageUrls.map((url) => byUrl.get(url)!) };
}

/** Lock and recheck the assigned worker, owner, audit and exact frozen pages before a Task-bound operation. */
export async function requireSeoTaskAuditContext(
  auth: AuthenticationContext,
  taskId: string,
  expected: TaskWorkerContext,
  tx: Prisma.TransactionClient,
  use?: "report_comparison" | "report_publication",
) {
  const coworker = requireCoworkerAuthContext(auth);
  if (coworker.context)
    throw forbidden("Use the assigned Coworker's standalone Task key");
  const task = await requireTaskWorkerContext(auth, taskId, expected, tx);
  // A payment retry can finish an already measured report. It grants no
  // additional provider reads, indexing access or scope changes.
  if (
    use === "report_comparison" &&
    !["RUNNING", "CREDITS_TOPPED_UP"].includes(task.status)
  )
    throw forbidden("Only an audit awaiting delivery can request a comparison");
  if (
    use === "report_publication" &&
    !["RUNNING", "CREDITS_TOPPED_UP", "COMPLETED"].includes(task.status)
  )
    throw forbidden(
      "Only an audit awaiting publication can recheck a comparison",
    );
  if (!use && !["RUNNING", "COMPLETED"].includes(task.status))
    throw conflict("Indexing checks require a running or completed audit Task");
  const readAnalysis = async () => {
    const row = await tx.projectSeoAnalysis.findUnique({ where: { taskId } });
    if (
      !row ||
      row.kind !== "audit_full" ||
      row.requestedBy !== task.ownerId ||
      (row.auditId === null) === (row.projectId === null)
    )
      throw notFound("This Task has no approved full SEO audit");
    return row;
  };
  const unlocked = await readAnalysis();
  const actor: SeoActor = {
    userId: expected.ownerId,
    organizationId: expected.organizationId,
    workspaceId: expected.workspaceId,
    owner: unlocked.auditId
      ? { kind: "audit", id: unlocked.auditId }
      : { kind: "project", id: unlocked.projectId! },
  };
  // The report import locks the owner before the analysis row. The same order here cannot deadlock against it.
  const owner = await requireLockedSeoOwner(tx, actor, false);
  await tx.$executeRaw`
    UPDATE ${sharedTable("project_seo_analysis")} SET "updatedAt" = "updatedAt" WHERE "taskId" = ${taskId}
  `;
  const analysis = await readAnalysis();
  if (
    analysis.auditId !== unlocked.auditId ||
    analysis.projectId !== unlocked.projectId
  )
    throw conflict("The approved audit changed. Please retry.");
  if (owner.projectId !== task.projectId)
    throw conflict("The Task no longer belongs to the approved audit project");
  const { pageUrls } = await readApprovedSeoTaskPages(tx, actor, analysis);

  if (
    z.object({ inspectRelated: z.literal(true) }).safeParse(analysis.request)
      .success
  ) {
    let currentPacket: unknown;
    try {
      currentPacket = seoTaskRequestPacket(task.description ?? "", "seo_audit");
    } catch {
      throw conflict("The approved audit Task request changed");
    }
    if (
      canonicalJsonKey(currentPacket) !==
      canonicalJsonKey(originalSeoAuditPacket(analysis.request))
    )
      throw conflict("The approved audit Task request changed");
  }
  return { actor, task, taskId, analysis, pageUrls };
}
