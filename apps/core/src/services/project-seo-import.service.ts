import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  isOwnedTaskFileUrl,
  isVercelBlobPublicHost,
  seoReportFileFormat,
} from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import {
  badRequest,
  conflict,
  notFound,
  unprocessableEntity,
} from "@/helpers/error";
import { requireAssignedOrganizationSeat } from "@/helpers/organization-assigned-seat";
import { jsonInput } from "@/helpers/prisma-json";
import {
  failedPageRuns,
  failedSeoSources,
  failedSeoSpecialists,
  reportObject,
  SEO_REPORT_IMPORT_REJECTED,
  skippedPages,
  withoutApprovedSearchConsole,
} from "@/helpers/project-seo-public-report";
import {
  assertSeoArtifactMatchesRequest,
  parsePublicSeoArtifact,
} from "@/helpers/project-seo-report";
import { readAuditPlan } from "@/helpers/seo-audit-plan";
import { assertCrawlNextMatchesRequest } from "@/helpers/seo-crawl-next-report";
import { databaseNow } from "@/lib/db/database-now";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import type { SeoActor } from "@/schemas/project-seo.schema";
import { SEO_MAX_PAGES } from "@/schemas/seo-page.schema";
import { storedSeoAuditSearchConsoleSchema } from "@/schemas/seo-task-indexing.schema";
import { SEO_TASK_ENDED_WITHOUT_RESULT } from "./project-seo-analysis-concurrency";
import { contradicts, readIssues } from "./project-seo-audit-recheck";
import {
  newerReadIssues,
  recheckSeoAuditSafely,
} from "./project-seo-audit-recheck-run";
import {
  BATCH_CHECK_KINDS,
  seoCheckSummary,
} from "./project-seo-check-summary";
import { PAGE_RULE_KINDS } from "./project-seo-fix-results";
import { notifySeoMonitorClicksDropSafely } from "./project-seo-monitor-clicks";
import { notifySeoMonitorWorseSafely } from "./project-seo-monitor-notify";
import { seoRankPoints } from "./project-seo-rank-points";
import {
  commitSeoMutation,
  normalizeSeoUrl,
  requireLockedSeoOwner,
  requireSeoOwner,
  SEO_ARTIFACT_MAX_BYTES,
  SEO_ARTIFACT_TIMEOUT_MS,
  SEO_MULTI_PAGE_REPORT_MAX_BYTES,
  type SeoMutationHooks,
  seoOwnerData,
  seoOwnerUnique,
  seoOwnerWhere,
  sha256,
} from "./project-seo-store";
import {
  approvedAuditPageUrls,
  readSiteSearchConsole,
  saveSiteSearchConsole,
} from "./seo-site-search-console";
import { readTaskSearchPlan, saveTaskSearchPlan } from "./seo-task-search-plan";

const omitRecheckState = { needsAuditRecheck: true } as const;

async function requireSourceFile(
  actor: SeoActor,
  input: { taskId: string; fileId: string },
  client: Prisma.TransactionClient = prisma,
) {
  const analysis = await client.projectSeoAnalysis.findUnique({
    where: { taskId: input.taskId },
  });
  if (
    analysis &&
    (analysis.requestedBy !== actor.userId ||
      (actor.owner.kind === "audit"
        ? analysis.auditId !== actor.owner.id || analysis.projectId !== null
        : analysis.projectId !== actor.owner.id || analysis.auditId !== null))
  )
    throw notFound("The analysis belongs to another SEO workspace");
  // A dispatched check may finish after its Project closes. Retain that evidence,
  // while ad-hoc imports still require an open Project.
  const owner = await requireSeoOwner(actor, client, !analysis);
  const task = await client.task.findFirst({
    where: {
      id: input.taskId,
      workspaceId: actor.workspaceId,
      ownerId: actor.userId,
      visibility: "PUBLIC",
      archivedAt: null,
      status: "COMPLETED",
      OR: owner.projectId
        ? [{ projectId: owner.projectId }, { projectId: null }]
        : [{ projectId: null }],
    },
    select: {
      id: true,
      assigneeId: true,
      files: {
        where: { id: input.fileId },
        select: {
          id: true,
          name: true,
          fileUrl: true,
          mimeType: true,
          size: true,
          status: true,
          uploadedByCoworkerId: true,
        },
      },
    },
  });
  const file = task?.files[0];
  const maxBytes =
    analysis?.kind === "audit_full" || analysis?.kind === "crawl_next"
      ? SEO_MULTI_PAGE_REPORT_MAX_BYTES
      : SEO_ARTIFACT_MAX_BYTES;
  if (
    !task?.assigneeId ||
    !file ||
    file.status !== "READY" ||
    file.uploadedByCoworkerId !== task.assigneeId ||
    seoReportFileFormat(task.id, file.name, file.mimeType) !== "json" ||
    !file.fileUrl ||
    !isOwnedTaskFileUrl(file.fileUrl, task.id) ||
    !isVercelBlobPublicHost(new URL(file.fileUrl).hostname) ||
    new URL(file.fileUrl).protocol !== "https:"
  )
    throw notFound(
      "A completed public SEO report from this Task's Coworker is required",
    );
  if (file.size === null || file.size <= 0n || file.size > BigInt(maxBytes))
    throw badRequest("The SEO report has an invalid size");
  return { task, file, fileUrl: file.fileUrl, analysis, maxBytes };
}

async function readSeoArtifact(
  url: string,
  fetchImpl: typeof fetch,
  maxBytes: number,
): Promise<string> {
  const response = await fetchImpl(url, {
    redirect: "error",
    signal: AbortSignal.timeout(SEO_ARTIFACT_TIMEOUT_MS),
    headers: { accept: "application/json" },
  });
  if (!response.ok || !response.body)
    throw unprocessableEntity("The SEO report file is not available yet");
  const declared = Number(response.headers.get("content-length"));
  const reader = response.body.getReader();
  // Decode incrementally so a large report does not also need a second contiguous byte buffer.
  const decoder = new TextDecoder();
  let length = 0;
  let text = "";
  try {
    if (Number.isFinite(declared) && declared > maxBytes)
      throw badRequest("The SEO report exceeds the import limit");
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > maxBytes)
        throw badRequest("The SEO report exceeds the import limit");
      text += decoder.decode(next.value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
  return text + decoder.decode();
}

function recoveryStrategy(
  observation: {
    kind: string;
    source: string;
    sourceTaskId: string | null;
    sourceFileId: string | null;
    payload: unknown;
  },
  input: { taskId: string; fileId: string },
) {
  const stored = reportObject(observation.payload);
  const strategy = reportObject(stored?.strategy);
  if (
    observation.kind !== "audit_full" ||
    observation.source !== "seo_coworker" ||
    observation.sourceTaskId !== input.taskId ||
    observation.sourceFileId !== input.fileId ||
    !stored ||
    !strategy
  )
    throw conflict("This observation has no recoverable site strategy");
  return {
    stored,
    strategy,
    missing: strategy.markets == null && strategy.marketNote == null,
  };
}

export async function importProjectSeoAudit(
  actor: SeoActor,
  input: {
    taskId: string;
    fileId: string;
    recoverMarkets?: boolean;
    recoverPageSpeed?: true;
  },
  options: SeoMutationHooks & { fetchImpl?: typeof fetch } = {},
) {
  const { task, file, fileUrl, analysis, maxBytes } = await requireSourceFile(
    actor,
    input,
  );
  const sourceKey = `task-file:${file.id}`;
  const existing = await prisma.projectSeoObservation.findUnique({
    where: seoOwnerUnique(actor, "sourceKey", { sourceKey }),
    omit: omitRecheckState,
  });
  const recover = input.recoverMarkets || input.recoverPageSpeed;
  if (recover && !existing)
    throw notFound("The imported full audit was not found");
  if (
    input.recoverPageSpeed &&
    existing &&
    (existing.kind !== "audit_full" ||
      existing.source !== "seo_coworker" ||
      existing.sourceTaskId !== input.taskId ||
      existing.sourceFileId !== input.fileId)
  )
    throw conflict("This observation has no recoverable PageSpeed section");
  if (
    existing &&
    (!recover ||
      (input.recoverMarkets && !recoveryStrategy(existing, input).missing) ||
      (input.recoverPageSpeed &&
        reportObject(existing.payload)?.pageSpeed !== undefined))
  ) {
    const replay = await serializableTransaction(async (tx) => {
      await requireLockedSeoOwner(tx, actor, !analysis);
      await requireSourceFile(actor, input, tx);
      await options.authorize?.(tx);
      return commitSeoMutation(tx, existing, options);
    }, "The report import changed. Please retry.");
    // A replay runs the recheck again: the first one can have failed after the import committed.
    await recheckSeoAuditSafely(existing.id);
    return replay;
  }
  const body = await readSeoArtifact(
    fileUrl,
    options.fetchImpl ?? fetch,
    maxBytes,
  );
  const artifactHash = sha256(body);
  if (recover && existing?.artifactHash !== artifactHash)
    throw conflict("The source report changed after it was imported");
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    throw badRequest("The SEO report is not valid JSON");
  }
  // Only an audit approved with Search Console may return Search Console sections.
  const access = storedSeoAuditSearchConsoleSchema.safeParse(analysis?.request)
    .data?.searchConsoleAccess;
  const taskReport = raw;
  if (access) raw = withoutApprovedSearchConsole(raw);
  const payload = parsePublicSeoArtifact(raw);
  const taskPlan = readTaskSearchPlan(taskReport, payload, access?.propertyId);
  const siteSearchConsole = readSiteSearchConsole(
    taskReport,
    access ?? undefined,
    // The audit's frozen seed pages, as its live Search Console reads use: not the pages the report names.
    approvedAuditPageUrls(analysis?.request),
  );
  // The worker's plan binds to the audit's own pages and actions. A plan that is not readable is left out.
  const plan = readAuditPlan(raw, payload);
  if (plan) payload.plan = plan;
  if (input.recoverPageSpeed && payload.kind !== "audit_full")
    throw conflict("The saved report is not a full audit");
  if (input.recoverMarkets && reportObject(raw)?.kind !== "site")
    throw conflict("The saved report is not a site audit");
  if (
    payload.strategy &&
    !payload.strategy.markets &&
    !payload.strategy.marketNote
  )
    payload.strategy.marketNote = "unavailable";
  if (payload.requestId && (!analysis || payload.requestId !== analysis.id))
    throw badRequest("The SEO result does not match its requested analysis");
  // A crawl continuation is never imported without its request: only the request names the crawl it goes on from.
  if (payload.kind === "crawl_next" || analysis?.kind === "crawl_next")
    assertCrawlNextMatchesRequest(payload, analysis);
  else if (analysis) assertSeoArtifactMatchesRequest(raw, payload, analysis);
  else if (payload.pageUrls.length > SEO_MAX_PAGES)
    throw badRequest(
      "An expanded site report requires its original audit request",
    );
  let createdId: string | null = null;
  const result = await serializableTransaction(async (tx) => {
    createdId = null;
    await requireLockedSeoOwner(tx, actor, !analysis);
    await options.authorize?.(tx);
    const current = await requireSourceFile(actor, input, tx);
    if (
      current.file.fileUrl !== fileUrl ||
      current.task.assigneeId !== task.assigneeId ||
      current.file.size !== file.size
    )
      throw conflict("The source report changed during import");
    const prior = await tx.projectSeoObservation.findUnique({
      where: seoOwnerUnique(actor, "sourceKey", { sourceKey }),
      omit: omitRecheckState,
    });
    if (prior) {
      if (prior.artifactHash !== artifactHash)
        throw conflict("The source report changed after it was imported");
      if (input.recoverPageSpeed) {
        const stored = reportObject(prior.payload);
        if (existing?.id !== prior.id || !stored)
          throw conflict("The imported observation changed");
        if (stored.pageSpeed === undefined) {
          const updated = await tx.projectSeoObservation.update({
            where: { id: prior.id },
            omit: omitRecheckState,
            data: {
              payload: jsonInput({
                ...stored,
                pageSpeed: payload.pageSpeed ?? [],
              }),
            },
          });
          return commitSeoMutation(tx, updated, options);
        }
      }
      if (input.recoverMarkets) {
        if (prior.id !== existing?.id)
          throw conflict("The imported observation changed");
        const { stored, strategy, missing } = recoveryStrategy(prior, input);
        if (missing) {
          const marketFields = payload.strategy?.markets
            ? { markets: payload.strategy.markets }
            : { marketNote: payload.strategy?.marketNote ?? "unavailable" };
          const updated = await tx.projectSeoObservation.update({
            where: { id: prior.id },
            omit: omitRecheckState,
            data: {
              payload: jsonInput({
                ...stored,
                strategy: { ...strategy, ...marketFields },
              }),
            },
          });
          return commitSeoMutation(tx, updated, options);
        }
      }
      return commitSeoMutation(tx, prior, options);
    }
    if (recover) throw conflict("The imported observation changed");
    // One paid continuation is one crawl: a second Report file of its Task keeps the first accepted one.
    if (payload.kind === "crawl_next") {
      const first = await tx.projectSeoObservation.findFirst({
        omit: omitRecheckState,
        where: {
          ...seoOwnerWhere(actor),
          kind: "crawl_next",
          sourceTaskId: task.id,
        },
      });
      if (first) return commitSeoMutation(tx, first, options);
    }
    const pageIds: string[] = [];
    for (const value of payload.pageUrls) {
      const url = normalizeSeoUrl(value);
      const page = await tx.projectSeoPage.upsert({
        where: seoOwnerUnique(actor, "url", { url }),
        create: {
          ...seoOwnerData(actor),
          url,
          relationship: pageIds.length ? "related" : "primary",
          relatedToPageId: pageIds[0] ?? null,
        },
        update: {},
      });
      pageIds.push(page.id);
    }
    const reportPayload =
      analysis && payload.kind === "audit_full"
        ? {
            ...payload,
            ...(reportObject(raw)?.kind === "site" && {
              pageRunFailures: failedPageRuns(skippedPages(raw)),
            }),
            specialistFailures: failedSeoSpecialists(raw),
            sourceFailures: failedSeoSources(raw),
          }
        : payload;
    const observedAt = new Date(payload.observedAt);
    const owner = seoOwnerData(actor);
    const checkSummary =
      analysis && BATCH_CHECK_KINDS.includes(payload.kind)
        ? seoCheckSummary(
            jsonInput(reportPayload),
            new Set(
              (
                await tx.projectSeoPage.findMany({
                  where: { id: { in: analysis.pageIds } },
                  select: { url: true },
                })
              ).map((page) => page.url),
            ),
          )
        : null;
    const canRecheck = PAGE_RULE_KINDS.has(payload.kind);
    if (canRecheck) {
      const ownerTable = sharedTable(
        actor.owner.kind === "project" ? "project" : "seo_audit",
      );
      // Version the locked row so an import with an older serializable snapshot retries.
      // Leave the owner's visible updatedAt unchanged.
      await tx.$executeRaw`UPDATE ${ownerTable} SET "updatedAt" = "updatedAt" WHERE id = ${actor.owner.id}::uuid`;
    }
    // Decide with the owner locked. A later commit must not disqualify a pending recheck.
    // A newer read of a rule on a page that found otherwise supersedes this one for that rule only: checks of other
    // pages or rules run beside it and may import first. The recheck skips the superseded rules.
    const newer =
      canRecheck &&
      (await newerReadIssues(
        tx,
        { ...owner, pageIds: { hasSome: pageIds } },
        observedAt,
      ));
    const needsAuditRecheck =
      !!newer &&
      (!newer.size ||
        [...readIssues(payload)].some(
          ([key, read]) => !contradicts(newer, key, read),
        ));
    const observation = await tx.projectSeoObservation.create({
      omit: omitRecheckState,
      data: {
        ...owner,
        kind: payload.kind,
        source: "seo_coworker",
        sourceKey,
        sourceTaskId: task.id,
        sourceFileId: file.id,
        pageIds,
        scopeVersion: analysis?.scopeVersion ?? 0,
        artifactHash,
        payload: jsonInput(reportPayload),
        ...(checkSummary && { checkSummary: jsonInput(checkSummary) }),
        observedAt,
        ...(canRecheck && { createdAt: await databaseNow(tx) }),
        needsAuditRecheck,
      },
    });
    if (taskPlan) await saveTaskSearchPlan(tx, actor, taskPlan, observation);
    if (siteSearchConsole)
      await saveSiteSearchConsole(tx, actor, siteSearchConsole, observation);
    const rankPoints = seoRankPoints(observation.id, payload);
    if (rankPoints.length)
      await tx.projectSeoRankPoint.createMany({ data: rankPoints });
    if (analysis)
      await tx.projectSeoAnalysis.update({
        where: { id: analysis.id },
        data: { status: "completed", failureReason: null },
      });
    createdId = observation.id;
    return commitSeoMutation(tx, observation, options);
  }, "The SEO report import changed. Please retry.");
  if (createdId) {
    await notifySeoMonitorWorseSafely(task.id, createdId);
    await notifySeoMonitorClicksDropSafely(task.id, createdId);
    await recheckSeoAuditSafely(createdId);
  }
  return result;
}

/** Upload completion supplies only durable IDs. Authority comes from the original dispatch record. */
export async function reconcileProjectSeoTaskFile(
  taskId: string,
  fileId: string,
): Promise<void> {
  const analysis = await prisma.projectSeoAnalysis.findUnique({
    where: { taskId },
  });
  if (!analysis || analysis.status === "completed") return;
  const owner = analysis.auditId
    ? {
        kind: "audit" as const,
        id: analysis.auditId,
        root: await prisma.seoAudit.findUnique({
          where: { id: analysis.auditId, deletedAt: null, archivedAt: null },
          select: { workspaceId: true },
        }),
      }
    : analysis.projectId
      ? {
          kind: "project" as const,
          id: analysis.projectId,
          root: await prisma.project.findUnique({
            where: { id: analysis.projectId },
            select: { workspaceId: true },
          }),
        }
      : null;
  if (!owner?.root) return;
  const workspace = await prisma.workspace.findFirst({
    where: {
      id: owner.root.workspaceId,
      OR: [
        { userId: analysis.requestedBy },
        {
          organization: { members: { some: { userId: analysis.requestedBy } } },
        },
      ],
    },
    select: { id: true, organizationId: true },
  });
  try {
    if (!workspace)
      throw notFound("The original requester no longer has Workspace access");
    await requireAssignedOrganizationSeat(
      analysis.requestedBy,
      workspace.organizationId,
    );
    await importProjectSeoAudit(
      {
        owner: { kind: owner.kind, id: owner.id },
        workspaceId: workspace.id,
        userId: analysis.requestedBy,
        organizationId: workspace.organizationId,
      },
      { taskId, fileId },
    );
  } catch (error) {
    if (
      !(error instanceof HTTPException) ||
      ![400, 403, 404, 409, 422].includes(error.status)
    )
      throw error;
    // A concurrent valid report may have completed this analysis while this file was read.
    await prisma.projectSeoAnalysis.updateMany({
      where: {
        id: analysis.id,
        status: { not: "completed" },
        ...(analysis.auditId && {
          audit: { deletedAt: null, archivedAt: null },
        }),
      },
      data: {
        status: "failed",
        failureReason: SEO_REPORT_IMPORT_REJECTED,
      },
    });
  }
}

/**
 * An analysis follows its Task: one still requested whose Task failed or was
 * canceled is failed too. Runs every minute, so it also settles rows left
 * behind before it existed.
 */
export async function failSeoAnalysesOfEndedTasks(): Promise<number> {
  const open = await prisma.projectSeoAnalysis.findMany({
    where: { status: "requested", taskId: { not: null } },
    select: { taskId: true },
  });
  const taskIds = open.flatMap((row) => (row.taskId ? [row.taskId] : []));
  if (taskIds.length === 0) return 0;
  // The Task row is locked and its status read again at write time: a Task reopened since does not fail its check.
  // Task and analysis rows another writer holds are skipped until the next run, so this sweep never waits on
  // them and cannot deadlock with archive, reopen or import, whatever order they lock in. It writes no Task row,
  // so no Task trigger takes History locks. A reopen locks the analysis row, so an older snapshot retries.
  return prisma.$executeRaw`
    WITH ended AS MATERIALIZED (
      SELECT id FROM ${sharedTable("task")}
      WHERE id = ANY(${taskIds}::text[]) AND status::text IN ('FAILED', 'CANCELED')
      FOR UPDATE SKIP LOCKED
    ), open AS MATERIALIZED (
      SELECT a.id FROM ${sharedTable("project_seo_analysis")} a
      WHERE a.status = 'requested' AND a."taskId" IN (SELECT id FROM ended)
      FOR UPDATE OF a SKIP LOCKED
    )
    UPDATE ${sharedTable("project_seo_analysis")}
    SET status = 'failed', "failureReason" = ${SEO_TASK_ENDED_WITHOUT_RESULT}, "updatedAt" = now() AT TIME ZONE 'UTC'
    WHERE id IN (SELECT id FROM open)
  `;
}
