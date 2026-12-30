import type {
  Prisma,
  ProjectSeoActionTask,
  ProjectSeoObservation,
} from "@sokosumi/database";
import { CORE_API_ERROR_KINDS, seoTaskDescription } from "@sokosumi/utils";
import { badRequest, conflict, notFound } from "@/helpers/error";
import {
  publicDecisionAction,
  readPublicSeoDecisions,
} from "@/helpers/project-seo-decisions";
import { publicSeoPayloadSchema } from "@/helpers/project-seo-report";
import {
  seasonalIdeaHasPassed,
  seasonalPayloadActions,
} from "@/helpers/project-seo-seasonal";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  type SeoAnalysisBatch,
  storedSeoAnalysisBatch,
} from "@/lib/seo/analysis-batch";
import {
  requireSeoAnalysisDispatch,
  requireSeoAnalysisExecutor,
} from "@/lib/seo/analysis-dispatch";
import {
  requireSeoAnalysisBalance,
  requireSeoFullAuditPriceApproval,
  seoAnalysisAdmissionCredits,
} from "@/lib/seo/analysis-price";
import { fullAuditBillingContext } from "@/lib/seo/audit-settlement";
import { seoVisibilityFor } from "@/lib/seo/data-visibility";
import { planExperiment } from "@/lib/seo/experiment";
import type { SeoMonitorPlan } from "@/lib/seo/monitor-plan";
import { searchOpportunities } from "@/lib/seo/search-opportunities";
import { seoTaskName, seoTaskSummary } from "@/lib/seo/seo-task-summary";
import type {
  RequestSeoAnalysis,
  SeoActor,
} from "@/schemas/project-seo.schema";
import { nativeSeoMetricsSchema } from "@/schemas/project-seo-native-metrics.schema";
import { listTrackedCompetitors } from "./competitors.service";
import { requestProjectSeoAnalysisBatch } from "./project-seo-analysis-batch";
import { requireSeoDispatchSlot } from "./project-seo-analysis-concurrency";
import {
  seoTaskPacket,
  validateSeoAnalysis,
} from "./project-seo-analysis-request";
import { resolveGoogleIndexAction } from "./project-seo-index-action";
import { GOOGLE_INDEX_ACTION } from "./project-seo-index-projection";
import {
  type PlannedSeoMonitorRun,
  requirePlannedSeoMonitorRun,
} from "./project-seo-monitor-release";
import {
  canReadPrivateSeoMetrics,
  commitSeoMutation,
  normalizeSeoUrl,
  requireLockedSeoOwner,
  requireSeoOwner,
  resolveSeoScope,
  type SeoMutationHooks,
  seoLinkedTaskWhere,
  seoOwnerUnique,
  seoOwnerWhere,
  sha256,
} from "./project-seo-store";
import { requireLockedOpenProject } from "./project-social-connections.service";
import { pinSeoAuditBrief } from "./seo-audit-brief-dispatch";
import {
  type AuditGoogleAnalyticsProof,
  verifyRequestedAnalytics,
} from "./seo-audit-google-analytics";
import {
  type AuditSearchConsoleProof,
  assertAuditSearchConsoleCurrent,
  checkAuditSearchConsole,
} from "./seo-audit-search-console";
import { findDerivedOpportunity } from "./seo-derived-reads";
import {
  resolveSiteIndexAction,
  sameSiteIndexLink,
} from "./seo-site-search-console";
import { auditTrafficAccess } from "./seo-web-analytics.service";
import { createTaskForActor } from "./task-domain.service";

async function requireSeoTaskProject(
  actor: SeoActor,
  tx: Prisma.TransactionClient,
  requireOpen = true,
) {
  const owner = await requireSeoOwner(actor, tx);
  if (owner.projectId && requireOpen)
    await requireLockedOpenProject(tx, {
      projectId: owner.projectId,
      workspaceId: actor.workspaceId,
    });
  return owner.projectId;
}

/** Check the same scope, executor, idempotency key and spending limit before Google and again before dispatch. */
async function prepareSeoAnalysis(
  actor: SeoActor,
  input: RequestSeoAnalysis,
  tx: Prisma.TransactionClient,
  hooks: SeoMutationHooks,
  requireScheduledExecutor = false,
  plannedMonitorRun?: PlannedSeoMonitorRun,
  batchChild = false,
) {
  requireSeoAnalysisDispatch();
  const humanOneOff =
    !actor.sokoBotId &&
    !actor.automated &&
    !plannedMonitorRun &&
    !requireScheduledExecutor;
  if (input.sharedBrief && (!humanOneOff || input.kind !== "audit_full"))
    throw badRequest(
      "Choose the goals to share for each full audit in your own session",
    );
  if (
    input.setupGoal &&
    (!humanOneOff ||
      (input.kind !== "audit_full" && input.kind !== "page_check"))
  )
    throw badRequest("Set a page goal for a one-off check in your own session");
  if (actor.sokoBotId && input.allowLimitedAudit)
    throw badRequest("Approve a limited audit in your own SEO workspace");
  const requestHash = sha256(JSON.stringify(input));
  await requireLockedSeoOwner(tx, actor, !plannedMonitorRun);
  if (plannedMonitorRun)
    await requirePlannedSeoMonitorRun(tx, actor, plannedMonitorRun);
  await hooks.authorize?.(tx);
  const previous = await tx.projectSeoAnalysis.findUnique({
    where: seoOwnerUnique(actor, "idempotencyKey", {
      idempotencyKey: input.idempotencyKey,
    }),
  });
  if (previous) {
    // A batch child stores its own request hash, but only a retry of the whole batch may replay it.
    if (
      previous.requestHash !== requestHash ||
      previous.requestedBy !== actor.userId ||
      storedSeoAnalysisBatch(previous.request)
    )
      throw conflict("This analysis key was already used for another request");
    return { previous };
  }
  if (!requireScheduledExecutor) requireSeoFullAuditPriceApproval(input);
  // A batch checks for an active analysis once, before its first child.
  if (!batchChild) await requireSeoDispatchSlot(tx, actor, { humanOneOff });
  const executor = await requireSeoAnalysisExecutor(actor, input, tx);
  if (requireScheduledExecutor && !executor.canSchedule)
    throw conflict(
      "Automatic SEO monitoring is unavailable for this check service",
    );
  input = executor.analysis;
  const coworkerId = executor.coworkerId;
  const scope = await resolveSeoScope(actor, input, tx);
  // A batch child keeps its planned order, so the focus page is the first page of the packet.
  if (batchChild && input.pageIds) {
    const order = input.pageIds;
    scope.pages.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    scope.pageIds = scope.pages.map((page) => page.id);
  }
  const pageUrls = scope.pages.map((page) => page.url);
  if (input.scopeId && input.expectedScopeVersion !== scope.version)
    throw conflict(
      "The page group changed. Reload it before requesting an analysis.",
    );
  validateSeoAnalysis(input, pageUrls);
  const projectId = await requireSeoTaskProject(actor, tx, !plannedMonitorRun);
  // A monitor checks its first Run when it is made. Recheck at every dispatch: a later short balance must leave
  // the scheduled Run planned for a top-up, rather than spend provider money before reaching OUT_OF_CREDITS.
  await requireSeoAnalysisBalance(
    tx,
    {
      userId: actor.userId,
      organizationId: actor.organizationId,
      projectId,
      sokoBotId: actor.sokoBotId,
    },
    seoAnalysisAdmissionCredits(input, pageUrls.length),
  );
  return {
    input,
    scope,
    pageUrls,
    projectId,
    coworkerId,
    requestHash,
    humanOneOff,
  };
}

type AuditPage = { id: string; url: string };

export function auditPageSelection(pages: AuditPage[]) {
  return JSON.stringify(
    pages
      .map(({ id, url }) => [id, url] as const)
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

export const ANALYSIS_RETRY =
  "The analysis request changed. Retry with the same key.";

/** The Task and its frozen request commit together. Retrying never dispatches another paid analysis. */
export async function requestProjectSeoAnalysis(
  actor: SeoActor,
  input: RequestSeoAnalysis,
  hooks: SeoMutationHooks = {},
) {
  if (input.primaryPageIds)
    return requestProjectSeoAnalysisBatch(actor, input, hooks);
  if (input.kind !== "audit_full" || input.allowLimitedAudit)
    return serializableTransaction(
      (tx) => requestProjectSeoAnalysisInTransaction(actor, input, tx, hooks),
      ANALYSIS_RETRY,
    );

  const ready = await serializableTransaction(async (tx) => {
    const prepared = await prepareSeoAnalysis(actor, input, tx, hooks);
    if (prepared.previous)
      return { replay: await commitSeoMutation(tx, prepared.previous, hooks) };
    if (!(await canReadPrivateSeoMetrics(actor, tx)))
      throw conflict(
        "Open the SEO workspace to review Search Console coverage before starting a full audit.",
      );
    return { pages: prepared.scope.pages.map(({ id, url }) => ({ id, url })) };
  }, ANALYSIS_RETRY);
  if (ready.replay) return ready.replay;
  const proof = await checkAuditSearchConsole(
    actor,
    ready.pages,
    input.searchConsolePropertyId,
  );
  const analyticsAccess = await verifyRequestedAnalytics(
    actor,
    input.analyticsPropertyId,
    input.requireAnalytics,
  );
  return serializableTransaction(
    (tx) =>
      requestProjectSeoAnalysisInTransaction(actor, input, tx, hooks, {
        analyticsAccess,
        searchConsoleAccess: {
          ...proof,
          ...(input.includePageDiscovery && { includePageDiscovery: true }),
          ...(input.includePropertyTotals && { includePropertyTotals: true }),
          ...(input.includeSitemaps && { includeSitemaps: true }),
        },
        pages: ready.pages,
      }),
    ANALYSIS_RETRY,
  );
}

/** Used by the schedule Run ledger so a fresh request and released Task commit together. */
export async function requestProjectSeoAnalysisInTransaction(
  actor: SeoActor,
  requestInput: RequestSeoAnalysis,
  tx: Prisma.TransactionClient,
  hooks: SeoMutationHooks = {},
  options: {
    searchConsoleAccess?: AuditSearchConsoleProof | null;
    /** Optional GA4 grant. Absent means the audit reads no Google Analytics. */
    analyticsAccess?: AuditGoogleAnalyticsProof;
    /** False for a monitor no person approved, such as a CMO one. */
    ownerWebAnalytics?: boolean;
    pages?: AuditPage[];
    frozenScopeVersion?: number;
    monitor?: SeoMonitorPlan;
    plannedMonitorRun?: PlannedSeoMonitorRun;
    batch?: SeoAnalysisBatch;
    /** Pages a sibling audit of the batch reads. */
    excludePageUrls?: string[];
  } = {},
) {
  const { frozenScopeVersion, monitor, plannedMonitorRun } = options;
  const requireScheduledExecutor = monitor !== undefined;
  const prepared = await prepareSeoAnalysis(
    actor,
    requestInput,
    tx,
    hooks,
    requireScheduledExecutor,
    plannedMonitorRun,
    options.batch !== undefined,
  );
  if (prepared.previous) return commitSeoMutation(tx, prepared.previous, hooks);
  const {
    input,
    scope,
    pageUrls,
    projectId,
    coworkerId,
    requestHash,
    humanOneOff,
  } = prepared;
  const access = input.allowLimitedAudit ? null : options.searchConsoleAccess;
  if (
    input.kind === "audit_full" &&
    !requireScheduledExecutor &&
    access === undefined
  )
    throw conflict("Check Search Console before starting this audit.", {
      kind: CORE_API_ERROR_KINDS.SEO_GSC_UNAVAILABLE,
    });
  if (
    options.pages &&
    auditPageSelection(options.pages) !== auditPageSelection(scope.pages)
  )
    throw conflict(
      "The selected audit pages changed. Review them before starting.",
    );
  if (access) {
    if (!(await canReadPrivateSeoMetrics(actor, tx)))
      throw conflict(
        "Open the SEO workspace to review Search Console coverage before starting a full audit.",
      );
    await assertAuditSearchConsoleCurrent(actor, access, tx);
  }
  const initialRequest: Prisma.InputJsonObject = {
    pageUrls,
    countryCode: input.countryCode,
    languageCode: input.languageCode,
    keywords: input.keywords,
    devices: input.devices,
    ...(options.batch && { batch: { ...options.batch } }),
  };
  const analysis = await tx.projectSeoAnalysis.create({
    data: {
      ...seoOwnerWhere(actor),
      idempotencyKey: input.idempotencyKey,
      requestHash,
      kind: input.kind,
      pageIds: scope.pageIds,
      scopeVersion: frozenScopeVersion ?? scope.version,
      request: initialRequest,
      requestedBy: actor.userId,
    },
  });
  const context =
    humanOneOff && (input.kind === "audit_full" || input.setupGoal)
      ? await pinSeoAuditBrief(
          tx,
          actor,
          analysis.id,
          scope.pages,
          input.sharedBrief,
          input.setupGoal,
        )
      : undefined;
  const seedCompetitors =
    input.kind === "audit_full" && projectId
      ? (await listTrackedCompetitors(projectId, tx)).flatMap((row) =>
          row.websiteUrl ? [row.websiteUrl] : [],
        )
      : [];
  const originalPacket = seoTaskPacket(
    input,
    pageUrls,
    analysis.id,
    context,
    monitor,
    options.excludePageUrls,
    seedCompetitors,
  );
  const experiment =
    humanOneOff &&
    !options.batch &&
    input.kind === "audit_full" &&
    input.fullAuditPrice?.kind === "cost_plus"
      ? await planExperiment(tx, actor.workspaceId, analysis.id, originalPacket)
      : undefined;
  const packet = experiment?.packet ?? originalPacket;
  const task = await createTaskForActor(
    {
      actor: actor.sokoBotId
        ? { kind: "soko_bot", sokoBotId: actor.sokoBotId }
        : { kind: "user", userId: actor.userId },
      ownerId: actor.userId,
      organizationId: actor.organizationId,
      workspaceId: actor.workspaceId,
      projectId,
      name: seoTaskName(input),
      description: seoTaskDescription(
        seoTaskSummary(
          input,
          pageUrls,
          input.competitorUrls.map(normalizeSeoUrl),
        ),
        input.kind === "audit_full" ? "seo_audit" : "seo_job",
        packet,
      ),
      assigneeId: coworkerId,
      status: "READY",
      visibility: "PUBLIC",
    },
    tx,
  );
  // The owner's own web analytics choices.
  const trafficAccess =
    input.kind === "audit_full" && options.ownerWebAnalytics !== false
      ? await auditTrafficAccess(actor, tx)
      : undefined;
  const request: Prisma.InputJsonObject = {
    ...packet,
    ...(experiment && { experimentAssignment: experiment.assignment }),
    ...(access !== undefined && {
      searchConsoleAccess: access && { ...access },
    }),
    ...(access &&
      options.analyticsAccess && {
        analyticsAccess: { ...options.analyticsAccess },
      }),
    ...(trafficAccess?.length && { trafficAccess }),
    ...((input.fullAuditPrice || input.lightAudit) && {
      fullAuditBillingContext: fullAuditBillingContext(task),
    }),
    ...(options.batch && { batch: { ...options.batch } }),
    // A reopen of the Task reads this to wait for an open check, as this first dispatch did.
    ...(actor.automated && { automated: true }),
  };
  const result = await tx.projectSeoAnalysis.update({
    where: { id: analysis.id },
    data: {
      taskId: task.id,
      request,
      failureReason:
        task.status === "GRANT_PENDING"
          ? "The source Task awaits Workspace Vendor approval"
          : null,
    },
  });
  return commitSeoMutation(tx, result, hooks);
}

/** A private observation is a Task source only for an actor who may read its metrics. */
async function canReadSeoMetricsSource(
  tx: Prisma.TransactionClient,
  actor: SeoActor,
  observation: ProjectSeoObservation | null,
): Promise<boolean> {
  return (
    observation?.kind === "metrics" &&
    observation.visibility === seoVisibilityFor(actor) &&
    !!(actor.organizationId || observation.ownerId === actor.userId) &&
    (await canReadPrivateSeoMetrics(actor, tx))
  );
}

/**
 * A Task source is a public report action, or an opportunity recomputed from a
 * stored Search Console observation the actor may read, or a Google indexing fix
 * from the private result of the audit the actor reads, or the site index Action from
 * the private Search Console sections of the audit the actor reads. In an organization
 * Workspace those are any member's rows of the report (ADR 0095). Client text is never used.
 */
export async function resolveSeoActionSource(
  tx: Prisma.TransactionClient,
  actor: SeoActor,
  input: { observationId: string; actionId: string },
) {
  const observation = await tx.projectSeoObservation.findFirst({
    where: { id: input.observationId, ...seoOwnerWhere(actor) },
  });
  if (observation && observation.ownerId === null) {
    const parsed = publicSeoPayloadSchema.safeParse(observation.payload);
    if (!parsed.success)
      throw badRequest(
        "The source observation is not a supported public report",
      );
    const action = parsed.data.actions.find((row) => row.id === input.actionId);
    if (action)
      return {
        observation,
        action,
        evidence: [] as string[],
        decision: undefined,
      };
    const data = parsed.data;
    const strategy =
      observation.kind === "audit_full" &&
      data.kind === "audit_full" &&
      readPublicSeoDecisions(
        data.strategyDecisions,
        data.pageUrls,
        data.decisionSources,
      )
        ?.map((d) => ({
          action: publicDecisionAction(d, data.countryCode, data.languageCode),
          rank: d.kind === "content_opportunity" && !!d.reviewTrigger,
        }))
        .find((d) => d.action.id === input.actionId);
    const seasonal =
      !strategy && observation.kind === "audit_full"
        ? seasonalPayloadActions(data).find(
            (row) => row.action.id === input.actionId,
          )
        : undefined;
    if (seasonal)
      return {
        observation,
        action: seasonal.action,
        evidence: seasonal.action.evidence,
        seasonalIdea: seasonal.idea,
        decision: undefined,
      };
    const indexAction =
      !strategy && !seasonal && input.actionId.startsWith(GOOGLE_INDEX_ACTION)
        ? await resolveGoogleIndexAction(tx, actor, observation, input.actionId)
        : null;
    if (indexAction)
      return {
        observation,
        action: indexAction.action,
        evidence: indexAction.action.evidence,
        decision: undefined,
        googleIndex: indexAction.inspectedUrl,
      };
    const siteIndex =
      !strategy && !seasonal && !indexAction
        ? await resolveSiteIndexAction(tx, actor, observation, input.actionId)
        : null;
    if (siteIndex)
      return {
        observation,
        action: siteIndex.action,
        evidence: siteIndex.action.evidence,
        decision: undefined,
        siteIndex: siteIndex.property,
      };
    if (!strategy) throw notFound("SEO recommendation not found");
    return {
      observation,
      action: strategy.action,
      evidence: strategy.action.evidence,
      decision: strategy.action.decision,
      rankMarket: strategy.rank
        ? { country: data.countryCode, language: data.languageCode }
        : undefined,
    };
  }
  if (!observation || !(await canReadSeoMetricsSource(tx, actor, observation)))
    throw notFound("SEO observation not found");
  const parsed = nativeSeoMetricsSchema.safeParse(observation.payload);
  if (!parsed.success || parsed.data.provider !== "search_console")
    throw badRequest("The source observation has no Search Console rows");
  const derived = await findDerivedOpportunity(
    tx,
    observation.id,
    input.actionId,
  );
  const action =
    derived === null
      ? // Legacy: syncs from before seo-bot derived Search Console (masumi-network/seo-bot#679). Remove when no shown sync predates it.
        searchOpportunities({
          propertyId: parsed.data.propertyId,
          from: parsed.data.from,
          to: parsed.data.to,
          rows: parsed.data.queries?.rows ?? [],
        }).find((row) => row.id === input.actionId)
      : derived;
  if (!action) throw notFound("SEO recommendation not found");
  return {
    observation,
    action,
    evidence: action.evidence,
    decision: undefined,
    aliasIds: derived?.aliasIds,
  };
}

export async function createProjectSeoActionTask(
  actor: SeoActor,
  input: { observationId: string; actionId: string; idempotencyKey: string },
  hooks: SeoMutationHooks = {},
) {
  return serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    await hooks.authorize?.(tx);
    const existingTask = async (link: ProjectSeoActionTask) => {
      const ownerAccess = await canReadPrivateSeoMetrics(actor, tx);
      const visible = await tx.task.findFirst({
        where: { id: link.taskId, ...seoLinkedTaskWhere(actor, ownerAccess) },
        select: { id: true },
      });
      if (!visible) throw notFound("SEO recommendation Task not found");
      if (
        link.idempotencyKey === input.idempotencyKey &&
        (link.observationId !== input.observationId ||
          (link.actionId !== input.actionId &&
            // A request by a folded variant's id is stored under seo-bot's opportunity id.
            (
              await findDerivedOpportunity(
                tx,
                input.observationId,
                input.actionId,
              )
            )?.id !== link.actionId))
      )
        throw conflict(
          "This action key was already used for another recommendation",
        );
      return commitSeoMutation(tx, link, hooks);
    };
    const previousKey = await tx.projectSeoActionTask.findUnique({
      where: seoOwnerUnique(actor, "idempotencyKey", {
        idempotencyKey: input.idempotencyKey,
      }),
    });
    const previous =
      previousKey ??
      (await tx.projectSeoActionTask.findUnique({
        where: seoOwnerUnique(actor, "observationId_actionId", {
          observationId: input.observationId,
          actionId: input.actionId,
        }),
      }));
    if (previous) {
      // A link to a private Search Console opportunity is returned only to a reader of its metrics.
      const source = await tx.projectSeoObservation.findFirst({
        where: { id: previous.observationId, ...seoOwnerWhere(actor) },
      });
      if (
        source?.ownerId !== null &&
        !(await canReadSeoMetricsSource(tx, actor, source ?? null))
      )
        throw notFound("SEO observation not found");
      return existingTask(previous);
    }
    const {
      observation,
      action,
      evidence,
      decision,
      seasonalIdea,
      rankMarket,
      googleIndex,
      siteIndex,
      aliasIds,
    } = await resolveSeoActionSource(tx, actor, input);
    // Stable opportunity IDs refer to the same work across later audits and Search Console syncs.
    // seo-bot folds query variants into one opportunity: a Task linked by any of their ids covers it.
    // seo-bot's opportunity ids are stable even without evidence lines.
    const sameOpportunity = siteIndex
      ? await sameSiteIndexLink(tx, actor, action.id, siteIndex)
      : evidence.length || aliasIds
        ? await tx.projectSeoActionTask.findFirst({
            where: {
              ...seoOwnerWhere(actor),
              actionId: {
                in: [action.id, ...(aliasIds ?? [])],
              },
            },
          })
        : null;
    if (sameOpportunity) return existingTask(sameOpportunity);
    if (rankMarket && "pageUrl" in action) {
      const target = await tx.projectSeoPage.findFirst({
        where: {
          ...seoOwnerWhere(actor),
          url: normalizeSeoUrl(action.pageUrl),
          id: { in: observation.pageIds },
        },
        select: { id: true },
      });
      const newer =
        target &&
        (await tx.projectSeoObservation.findFirst({
          where: {
            ...seoOwnerWhere(actor),
            ownerId: null,
            kind: "audit_full",
            scopeVersion: observation.scopeVersion,
            pageIds: { has: target.id },
            observedAt: { gt: observation.observedAt },
            AND: [
              {
                payload: { path: ["countryCode"], equals: rankMarket.country },
              },
              {
                payload: {
                  path: ["languageCode"],
                  equals: rankMarket.language,
                },
              },
            ],
          },
          select: { id: true },
        }));
      if (!target || newer)
        throw conflict(
          "The page or its latest audit has changed. Open the current recommendation to create a Task.",
        );
    }
    if (seasonalIdea && seasonalIdeaHasPassed(seasonalIdea, new Date()))
      throw conflict(
        "This seasonal window has passed. Run a new audit to find the next opportunity.",
      );
    const searchBrief =
      observation.kind === "metrics" && action.id.startsWith("gsc:query:")
        ? "First verify what the searcher wants and whether the product meets that need. The page below earned impressions. It may not be the best place to answer the query. If the search is unrelated or just points to another site, stop and explain why. Do not add a competitor’s name to the homepage or FAQ to target the query. Only propose a separate comparison or switching guide when it would help buyers and you can cite current evidence. Never invent products, features or prices.\n\n"
        : "";
    const proposedEdit = action.edit
      ? `\n\nProposed edit (${action.edit.target}):${action.edit.before ? `\n- Current: ${action.edit.before}` : ""}\n- Suggested: ${action.edit.after}`
      : "";
    // Only a checked draft goes into the Task; a held-back one has no text to use.
    const draft = "bodyDraft" in action ? action.bodyDraft : undefined;
    const proposedOpening =
      draft && "after" in draft
        ? `\n\nProposed opening text draft:${draft.devices.length === 1 ? `\nThis draft is only for the ${draft.devices[0]} page.` : ""}${draft.before ? `\n\nCurrent opening:\n${draft.before}` : ""}\n\nSuggested opening:\n${draft.after}\n\nSokosumi SEO compared the numbers and names in the draft with the page. This check can miss a false claim. Read the draft before you publish it.`
        : "";
    const task = await createTaskForActor(
      {
        actor: actor.sokoBotId
          ? { kind: "soko_bot", sokoBotId: actor.sokoBotId }
          : { kind: "user", userId: actor.userId },
        ownerId: actor.userId,
        organizationId: actor.organizationId,
        workspaceId: actor.workspaceId,
        projectId: await requireSeoTaskProject(actor, tx),
        name: action.title,
        description: `${searchBrief}${siteIndex ? `Site: ${siteIndex}` : `Page: ${googleIndex ?? ("pageUrl" in action ? action.pageUrl : "")}`}\n\n${action.why}\n\n${decision ? `Alternative: ${decision.alternative}\n\nNext check: ${decision.nextCheck}` : `Expected effect (hypothesis): ${action.expectedEffect}`}${proposedEdit}${proposedOpening}${evidence.length ? `\n\nMeasured evidence:\n${evidence.map((line) => `- ${line}`).join("\n")}` : ""}\n\n${!decision && !seasonalIdea && !googleIndex && !siteIndex && evidence.length ? "Compare a later Search Console period before calling this an improvement." : "Implementation needs a fresh check before it is verified."}`,
        status: "DRAFT",
        visibility: "PUBLIC",
      },
      tx,
    );
    const link = await tx.projectSeoActionTask.create({
      data: {
        ...seoOwnerWhere(actor),
        observationId: observation.id,
        actionId: action.id,
        taskId: task.id,
        idempotencyKey: input.idempotencyKey,
      },
    });
    return commitSeoMutation(tx, link, hooks);
  }, "The recommendation Task changed. Retry with the same key.");
}
