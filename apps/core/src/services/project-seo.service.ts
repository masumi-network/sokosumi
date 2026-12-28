import type { z } from "@hono/zod-openapi";
import type { Prisma } from "@sokosumi/database";
import { badRequest, conflict, forbidden, notFound } from "@/helpers/error";
import { jsonInput } from "@/helpers/prisma-json";
import { buildSeoProductCompetitors } from "@/helpers/project-seo-product-competitors";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { tryUseLiveLogger } from "@/lib/evlog";
import { findSeoAnalysisExecutor } from "@/lib/seo/analysis-dispatch";
import type { AuditDiscoveryRead } from "@/lib/seo/audit-page-discovery";
import { preserveAuditPerformance } from "@/lib/seo/audit-performance-retry";
import {
  SEO_DATA_VISIBILITY,
  seoSharingFor,
  seoVisibilityFor,
} from "@/lib/seo/data-visibility";
import { seoPageIdentityKey } from "@/lib/seo/related-page-selection";
import {
  addSeoPageSchema,
  createSeoScopeSchema,
  type SeoActor,
  type SeoWorkspaceQuery,
  saveSeoCompetitorSchema,
  saveSeoKeywordSchema,
  updateSeoScopeSchema,
} from "@/schemas/project-seo.schema";
import {
  type NativeSeoMetrics,
  nativeSeoMetricsSchema,
} from "@/schemas/project-seo-native-metrics.schema";
import { AUDIT_PERFORMANCE_KIND } from "@/schemas/seo-audit-performance.schema";
import {
  type PrivateLandingOutcomes,
  privateLandingOutcomeSchema,
  privateLandingSourceSchema,
} from "@/schemas/seo-landing-outcomes.schema";
import { storedSeoAuditSearchConsoleSchema } from "@/schemas/seo-task-indexing.schema";
import { listTrackedCompetitors } from "./competitors.service";
import { withSeoActionImpact } from "./project-seo-action-impact";
import { readSeoCheckSnapshot } from "./project-seo-check-snapshot";
import { listProjectSeoMonitors } from "./project-seo-monitor.service";
import { seoMonitorOfTasks } from "./project-seo-monitor-runs";
import { projectSeoProjection } from "./project-seo-projection";
import {
  loadSeoRankPoints,
  loadSeoRankSources,
} from "./project-seo-rank-sources";
import { seoRankKeys, withSeoRankings } from "./project-seo-rankings";
import { loadSeoBrandTerms } from "./project-seo-settings.service";
import {
  canConfirmSeoCompetitor,
  canReadPrivateSeoMetrics,
  commitSeoMutation,
  normalizeSeoUrl,
  requireLockedSeoOwner,
  requireSeoOwner,
  requireSeoPages,
  resolveSeoScope,
  type SeoMutationHooks,
  seoOwnerData,
  seoOwnerUnique,
  seoOwnerWhere,
  sha256,
} from "./project-seo-store";
import { readSeoActionState } from "./seo-action-review-store";
import { readAuditPerformanceSummaries } from "./seo-audit-performance-summary";
import { SEO_LANDING_OUTCOMES_KIND } from "./seo-brief-landing-outcomes";
import { visibleSeoCheck } from "./seo-check-progress";
import { seoDispatchInputs } from "./seo-crawl-next.service";
import { queueAuditDiscoveryDerivation } from "./seo-derived-audit-discovery";
import {
  derivationBrandNames,
  queueSearchConsoleDerivation,
} from "./seo-derived-claims";
import {
  derivationGa4Account,
  queueGa4FollowupDerivations,
} from "./seo-derived-ga4-followup";
import { queueIndexInspectionDerivation } from "./seo-derived-index";
import { loadSeoDerivations } from "./seo-derived-reads";
import { loadPrivateRecommendationReviews } from "./seo-private-recommendation-reviews";
import { privateTopicQueries } from "./seo-private-topic-queries";
import { loadSeoReviewHistory } from "./seo-recommendation-history";
import { loadSiteIndexLinkRows } from "./seo-site-search-console";
import { loadSeoWorkspaceObservations } from "./seo-workspace-observations";

export async function addProjectSeoPage(
  actor: SeoActor,
  input: z.infer<typeof addSeoPageSchema>,
  hooks: SeoMutationHooks = {},
) {
  return serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    await hooks.authorize?.(tx);
    if (input.relatedToPageId)
      await requireSeoPages(actor, [input.relatedToPageId], tx);
    const url = normalizeSeoUrl(input.url);
    // The worker reads http as https and decodes escaped unreserved characters, so a saved page in another
    // scheme or encoding is this page: reuse it, so one page is never audited and charged twice.
    // The stored URL keeps its scheme, as some sites serve only http.
    const key = seoPageIdentityKey(url);
    const { hostname } = new URL(url);
    const saved = await tx.projectSeoPage.findMany({
      where: {
        ...seoOwnerWhere(actor),
        OR: ["http", "https"].map((scheme) => ({
          url: { startsWith: `${scheme}://${hostname}` },
        })),
      },
      orderBy: { createdAt: "asc" },
    });
    // The exact page first: re-adding a saved URL returns that page, not an older twin.
    const twin =
      saved.find((page) => page.url === url) ??
      saved.find((page) => seoPageIdentityKey(page.url) === key);
    if (twin) return commitSeoMutation(tx, twin, hooks);
    const result = await tx.projectSeoPage.upsert({
      where: seoOwnerUnique(actor, "url", { url }),
      create: {
        ...seoOwnerWhere(actor),
        url,
        label: input.label ?? "",
        relationship: input.relationship,
        relatedToPageId: input.relatedToPageId ?? null,
      },
      update: {},
    });
    return commitSeoMutation(tx, result, hooks);
  }, "The page changed. Please retry.");
}
export async function createProjectSeoScope(
  actor: SeoActor,
  input: z.infer<typeof createSeoScopeSchema>,
  hooks: SeoMutationHooks = {},
) {
  return serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    await hooks.authorize?.(tx);
    const pages = await requireSeoPages(actor, input.pageIds, tx);
    const result = await tx.projectSeoScope.create({
      data: {
        ...seoOwnerWhere(actor),
        name: input.name,
        pageIds: pages.map((page) => page.id),
      },
    });
    return commitSeoMutation(tx, result, hooks);
  }, "The page group changed. Please retry.");
}
export async function updateProjectSeoScope(
  actor: SeoActor,
  scopeId: string,
  input: z.infer<typeof updateSeoScopeSchema>,
  hooks: SeoMutationHooks = {},
) {
  return serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    await hooks.authorize?.(tx);
    const pages = await requireSeoPages(actor, input.pageIds, tx);
    const changed = await tx.projectSeoScope.updateMany({
      where: {
        id: scopeId,
        ...seoOwnerWhere(actor),
        version: input.expectedVersion,
      },
      data: {
        name: input.name,
        pageIds: pages.map((page) => page.id),
        version: { increment: 1 },
      },
    });
    if (!changed.count)
      throw conflict("The page group changed. Reload it before editing.");
    return commitSeoMutation(
      tx,
      await tx.projectSeoScope.findUniqueOrThrow({ where: { id: scopeId } }),
      hooks,
    );
  }, "The page group changed. Please retry.");
}
export async function saveProjectSeoKeyword(
  actor: SeoActor,
  input: z.infer<typeof saveSeoKeywordSchema>,
  hooks: SeoMutationHooks = {},
) {
  return serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    await hooks.authorize?.(tx);
    if (input.pageId) await requireSeoPages(actor, [input.pageId], tx);
    const identity = {
      keywordKey: input.keyword.normalize("NFKC").toLowerCase(),
      countryCode: input.countryCode,
      languageCode: input.languageCode,
    };
    const previous = await tx.projectSeoKeyword.findUnique({
      where: seoOwnerUnique(
        actor,
        "keywordKey_countryCode_languageCode",
        identity,
      ),
    });
    if (previous && input.expectedVersion !== previous.version)
      throw conflict("The saved keyword changed. Reload it before editing.");
    const result = await tx.projectSeoKeyword.upsert({
      where: seoOwnerUnique(
        actor,
        "keywordKey_countryCode_languageCode",
        identity,
      ),
      create: {
        ...identity,
        ...seoOwnerData(actor),
        keyword: input.keyword,
        pageId: input.pageId ?? null,
        priority: input.priority,
        saved: input.saved,
      },
      update: {
        keyword: input.keyword,
        pageId: input.pageId ?? null,
        priority: input.priority,
        saved: input.saved,
        version: { increment: 1 },
      },
    });
    return commitSeoMutation(tx, result, hooks);
  }, "The saved keyword changed. Please retry.");
}
export async function saveProjectSeoCompetitor(
  actor: SeoActor,
  input: z.infer<typeof saveSeoCompetitorSchema>,
  hooks: SeoMutationHooks = {},
) {
  const url = normalizeSeoUrl(input.url);
  if (input.confirmed && !canConfirmSeoCompetitor(url))
    throw badRequest(
      "Resolve the search redirect before confirming this competitor",
    );
  return serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    await hooks.authorize?.(tx);
    const identity = { url };
    const previous = await tx.projectSeoCompetitor.findUnique({
      where: seoOwnerUnique(actor, "url", identity),
    });
    if (previous && input.expectedVersion !== previous.version)
      throw conflict(
        "The competitor choice changed. Reload it before editing.",
      );
    const result = await tx.projectSeoCompetitor.upsert({
      where: seoOwnerUnique(actor, "url", identity),
      create: {
        ...identity,
        ...seoOwnerData(actor),
        confirmed: input.confirmed,
      },
      update: { confirmed: input.confirmed, version: { increment: 1 } },
    });
    return commitSeoMutation(tx, result, hooks);
  }, "The competitor choice changed. Please retry.");
}

export async function recordNativeSeoMetrics(
  actor: SeoActor,
  input: NativeSeoMetrics,
  options: SeoMutationHooks & {
    client?: Prisma.TransactionClient;
    auditTaskId?: string;
    /** The audit's lists for seo-bot's page discovery, read in this collection. */
    auditDiscovery?: AuditDiscoveryRead;
    outcomes?: PrivateLandingOutcomes;
    outcomeAccountKey?: string;
    scope?: { id: string | null; version: number; pageIds: string[] };
  } = {},
) {
  const payload = nativeSeoMetricsSchema.parse(input);
  const brandNames = await derivationBrandNames(actor, payload);
  const ga4Account = await derivationGa4Account(actor, payload);
  const write = async (client: Prisma.TransactionClient) => {
    await requireLockedSeoOwner(client, actor);
    await options.authorize?.(client);
    if (!(await canReadPrivateSeoMetrics(actor, client)))
      throw forbidden(
        "Only the owner's personal Soko Bot may retain private analytics",
      );
    const pages = await client.projectSeoPage.findMany({
      where: {
        ...seoOwnerWhere(actor),
        url: { in: payload.pageUrls.map(normalizeSeoUrl) },
      },
    });
    if (pages.length !== new Set(payload.pageUrls.map(normalizeSeoUrl)).size)
      throw notFound(
        "An analytics page is outside the selected SEO collection",
      );
    if (options.scope) {
      if (
        pages.length !== options.scope.pageIds.length ||
        pages.some((page) => !options.scope?.pageIds.includes(page.id))
      )
        throw conflict("The analytics scope changed during collection");
      if (options.scope.id) {
        const scope = await client.projectSeoScope.findFirst({
          where: {
            id: options.scope.id,
            ...seoOwnerWhere(actor),
            version: options.scope.version,
          },
        });
        if (
          !scope ||
          scope.pageIds.length !== options.scope.pageIds.length ||
          scope.pageIds.some((id) => !options.scope?.pageIds.includes(id))
        )
          throw conflict("The page group changed during collection");
      }
    }
    const visibility = options.auditTaskId
      ? "PRIVATE"
      : seoVisibilityFor(actor);
    const auditKey =
      options.auditTaskId && `audit-search-console:${options.auditTaskId}`;
    const previous = auditKey
      ? await client.projectSeoObservation.findUnique({
          where: seoOwnerUnique(actor, "sourceKey", { sourceKey: auditKey }),
          select: { payload: true },
        })
      : null;
    const saved = previous
      ? preserveAuditPerformance(
          nativeSeoMetricsSchema.parse(previous.payload),
          payload,
        )
      : payload;
    const artifactHash = sha256(JSON.stringify(saved));
    const sourceKey =
      auditKey ??
      `native:${sha256(`${visibility === SEO_DATA_VISIBILITY.SHARED ? `${visibility}:` : ""}${actor.userId}:${payload.provider}:${payload.propertyId}:${artifactHash}`)}`;
    const result = await client.projectSeoObservation.upsert({
      where: seoOwnerUnique(actor, "sourceKey", { sourceKey }),
      create: {
        ...seoOwnerWhere(actor),
        ownerId: actor.userId,
        visibility,
        kind: options.auditTaskId ? AUDIT_PERFORMANCE_KIND : "metrics",
        ...(options.auditTaskId && { sourceTaskId: options.auditTaskId }),
        source: payload.provider,
        sourceKey,
        pageIds: options.scope?.pageIds ?? pages.map((page) => page.id),
        scopeVersion: options.scope?.version ?? 0,
        artifactHash,
        payload: jsonInput(saved),
        observedAt: new Date(saved.observedAt),
      },
      update: options.auditTaskId
        ? {
            payload: jsonInput(saved),
            artifactHash,
            observedAt: new Date(saved.observedAt),
          }
        : {},
    });
    await queueSearchConsoleDerivation(client, result.id, saved, brandNames);
    await queueIndexInspectionDerivation(client, result.id, saved);
    if (options.auditTaskId && options.auditDiscovery)
      await queueAuditDiscoveryDerivation(
        client,
        result.id,
        options.auditDiscovery,
        brandNames,
      );
    const named = options.outcomes
      ? privateLandingOutcomeSchema.parse(options.outcomes)
      : null;
    if (named) {
      const scopeUrls = new Set(pages.map((page) => page.url));
      const control = named.goalInvestigation;
      const prior = payload.landingEngagementEvidence?.previous;
      if (
        actor.sokoBotId ||
        payload.provider !== "ga4" ||
        named.propertyId !== payload.propertyId ||
        (options.outcomeAccountKey &&
          named.accountKey !== options.outcomeAccountKey) ||
        named.verifiedHost !== payload.landingPages?.verifiedHost ||
        payload.landingPages.channel !== "organic" ||
        named.from !== payload.from ||
        named.to !== payload.to ||
        (control &&
          (!scopeUrls.has(control.pageUrl) ||
            !prior ||
            control.before.from !== prior.from ||
            control.before.to !== prior.to ||
            named.timeZone !== prior.landingPages.timeZone ||
            named.timeZone !== payload.landingPages.timeZone ||
            control.before.organic.sessions !==
              prior.landingPages.rows.find(
                (row) => row.pageUrl === control.pageUrl,
              )?.sessions ||
            control.after.organic.sessions !==
              payload.landingPages.rows.find(
                (row) => row.pageUrl === control.pageUrl,
              )?.sessions)) ||
        named.rows.some((row) => !scopeUrls.has(row.pageUrl))
      )
        throw badRequest(
          "Named GA4 landing outcomes must match the verified collection",
        );
    }
    // Record a source switch even when the active collection has no usable named rows.
    // The marker is independent of the landing host and contains no counts or invented zeros.
    const selection =
      payload.provider === "ga4" && options.outcomeAccountKey
        ? privateLandingSourceSchema.parse({
            version: 2,
            accountKey: options.outcomeAccountKey,
            propertyId: payload.propertyId,
          })
        : null;
    const pageIds = pages.map((p) => p.id).sort();
    let stored: PrivateLandingOutcomes | typeof selection = named
      ? { ...named, metricObservationId: result.id }
      : null;
    if (!stored && selection) {
      const previous = await client.projectSeoObservation.findFirst({
        where: {
          ...seoOwnerWhere(actor),
          ownerId: actor.userId,
          visibility: "PRIVATE",
          kind: SEO_LANDING_OUTCOMES_KIND,
          source: "ga4",
          pageIds: { hasSome: pageIds },
        },
        select: { id: true },
      });
      if (previous) stored = selection;
    }
    if (stored) {
      const at = named
        ? (payload.collectedAt ?? payload.observedAt)
        : payload.observedAt;
      const hash = sha256(JSON.stringify([actor.userId, stored, pageIds, at]));
      const sourceKey = `landing-outcomes:${hash}`;
      await client.projectSeoObservation.upsert({
        where: seoOwnerUnique(actor, "sourceKey", { sourceKey }),
        create: {
          ...seoOwnerWhere(actor),
          ownerId: actor.userId,
          visibility: "PRIVATE",
          kind: SEO_LANDING_OUTCOMES_KIND,
          source: "ga4",
          sourceKey,
          artifactHash: hash,
          pageIds,
          payload: stored,
          observedAt: new Date(at),
        },
        update: {},
      });
    }
    await queueGa4FollowupDerivations(
      client,
      actor,
      ga4Account,
      pages,
      result.id,
      saved,
    );
    return commitSeoMutation(client, result, options);
  };
  return options.client
    ? write(options.client)
    : serializableTransaction(
        write,
        "The analytics scope changed. Please retry.",
      );
}

export async function getProjectSeoWorkspace(
  actor: SeoActor,
  query: SeoWorkspaceQuery = {},
  options: {
    includeActiveCheck?: boolean;
    includePrivateIndexing?: boolean;
    includePrivateReviews?: boolean;
    includeProductCompetitors?: boolean;
    includeTaskPlans?: boolean | "shared_chat";
    includeAuditPerformance?: boolean;
    /** The caller's window length. The audit performance read brings the default one. */
    actionImpact?: { days?: number; ownerId?: string };
  } = {},
) {
  // Milliseconds per phase on the request event, so production shows where a slow read spends its time.
  const phases: Record<string, number> = {};
  let phaseStarted = performance.now();
  const lap = (phase: string) => {
    const now = performance.now();
    phases[phase] = Math.round(now - phaseStarted);
    phaseStarted = now;
  };
  await requireSeoOwner(actor);
  const scope = await resolveSeoScope(actor, query);
  const privateMetricsAllowed = await canReadPrivateSeoMetrics(actor);
  const executor = await findSeoAnalysisExecutor(actor);
  lap("accessMs");
  const [
    pages,
    scopes,
    {
      observations,
      historyLimited,
      evidenceLimited,
      diffBaselines,
      taskPlans,
      parseMs,
      baselineReports,
    },
    keywords,
    competitors,
    actionTasks,
    monitors,
    rankSources,
    brandTerms,
  ] = await Promise.all([
    prisma.projectSeoPage.findMany({
      where: seoOwnerWhere(actor),
      orderBy: { createdAt: "asc" },
    }),
    prisma.projectSeoScope.findMany({
      where: seoOwnerWhere(actor),
      orderBy: { createdAt: "asc" },
    }),
    loadSeoWorkspaceObservations(
      actor,
      scope.pageIds,
      privateMetricsAllowed,
      options.includePrivateIndexing !== false,
      options.includeTaskPlans ?? false,
    ),
    prisma.projectSeoKeyword.findMany({
      where: seoOwnerWhere(actor),
      orderBy: { keyword: "asc" },
    }),
    prisma.projectSeoCompetitor.findMany({
      where: seoOwnerWhere(actor),
      orderBy: { url: "asc" },
    }),
    prisma.projectSeoActionTask.findMany({
      where: seoOwnerWhere(actor),
    }),
    listProjectSeoMonitors(actor),
    // Rank history has its own bound: metric syncs share the load above.
    loadSeoRankSources(actor, scope.pageIds, query),
    loadSeoBrandTerms(actor),
  ]);
  const siteIndexRows = await loadSiteIndexLinkRows(
    actor,
    actionTasks,
    observations,
    privateMetricsAllowed && options.includePrivateIndexing !== false,
  );
  lap("loadMs");
  // One snapshot for the active check, the checks and their Tasks and batches: they never disagree.
  const checkSnapshot = readSeoCheckSnapshot(actor, {
    pageIds: scope.pageIds,
    taskIds: [
      // A source Task shows its id only to a reader who can open it.
      ...observations.flatMap((row) =>
        row.sourceTaskId ? [row.sourceTaskId] : [],
      ),
      ...actionTasks.map((item) => item.taskId),
    ],
    observations,
    pages,
    privateMetricsAllowed,
    includeActiveCheck: options.includeActiveCheck !== false,
    includePrivateIndexing: options.includePrivateIndexing !== false,
  });
  const [
    {
      slots,
      analyses,
      taskIds,
      tasks: snapshot,
      batches: {
        batches: analysisBatches,
        pageCheckTaskIds: batchPageCheckTasks,
      },
    },
    derivations,
  ] = await Promise.all([checkSnapshot, loadSeoDerivations(observations)]);
  const taskRows = snapshot.filter((task) => taskIds.includes(task.id));
  const activeCheck = slots && visibleSeoCheck(slots, snapshot);
  const tasks = taskRows.map((task) => ({
    id: task.id,
    status: task.status,
    completedAt: task.events[0]?.createdAt ?? null,
    archivedAt: task.archivedAt,
    failureDetail: task.failureDetail,
  }));
  const visibleTasks = new Set(tasks.map((task) => task.id));
  const origins = actionTasks
    .filter(
      (link) =>
        visibleTasks.has(link.taskId) &&
        (link.actionId.startsWith("decision:") ||
          link.actionId.startsWith("seasonal:")),
    )
    .map((link) => link.observationId);
  const reviewHistory = evidenceLimited
    ? await loadSeoReviewHistory(actor, scope.pageIds, query, observations, [
        ...new Set(origins),
      ])
    : [];
  const hasStrategy = [...observations, ...reviewHistory].some(
    (row) =>
      row.ownerId === null &&
      typeof row.payload === "object" &&
      row.payload &&
      "strategyDecisions" in row.payload &&
      Array.isArray(row.payload.strategyDecisions) &&
      row.payload.strategyDecisions.length,
  );
  const privateReviews =
    options.includePrivateReviews && privateMetricsAllowed && hasStrategy
      ? await loadPrivateRecommendationReviews(actor, scope.pages, query)
      : undefined;
  const currentOwner = await requireSeoOwner(actor);
  const linkedProjectId = currentOwner.auditId
    ? (currentOwner.projectId ?? null)
    : currentOwner.id;
  const [monitorOfTask, trackedProductCompetitors] = await Promise.all([
    seoMonitorOfTasks(
      actor.workspaceId,
      observations.flatMap((row) =>
        row.sourceTaskId ? [row.sourceTaskId] : [],
      ),
    ),
    options.includeProductCompetitors !== false && linkedProjectId
      ? listTrackedCompetitors(linkedProjectId)
      : null,
  ]);
  const dispatch = await seoDispatchInputs(actor, executor, {
    query,
    scope,
    pages,
  });
  lap("contextMs");
  const workspace = projectSeoProjection({
    project: currentOwner,
    sharing: seoSharingFor(actor),
    query,
    scope,
    pages,
    scopes,
    observations: [...observations, ...siteIndexRows],
    ...derivations,
    historyLimited,
    evidenceLimited,
    diffBaselines,
    reviewHistory,
    privateReviews,
    keywords,
    competitors,
    analyses,
    actionTasks,
    tasks,
    marketRecoveryTaskIds: new Set(
      taskRows
        .filter(
          (task) =>
            task.status === "COMPLETED" &&
            task.visibility === "PUBLIC" &&
            task.ownerId === actor.userId &&
            task.assigneeId &&
            (task.projectId === null ||
              task.projectId === currentOwner.projectId) &&
            !task.archivedAt &&
            !analyses.some(
              (a) => a.taskId === task.id && a.requestedBy !== actor.userId,
            ),
        )
        .map((task) => task.id),
    ),
    privateMetricsAllowed,
    ...dispatch,
    monitors,
  });
  lap("projectionMs");
  const reviewed = await readSeoActionState(actor, workspace, privateReviews);
  const impact =
    options.actionImpact ??
    (options.includeAuditPerformance && !actor.sokoBotId ? {} : null);
  const actions =
    impact && privateMetricsAllowed
      ? await withSeoActionImpact(actor, reviewed, impact)
      : reviewed;
  lap("actionsMs");
  const sourceTask = new Map(
    observations.map((row) => [row.id, row.sourceTaskId]),
  );
  const topicQueries =
    options.includePrivateReviews && privateMetricsAllowed
      ? privateTopicQueries(actor, workspace.topicLaunches, observations, query)
      : undefined;
  const monitored = {
    ...workspace,
    observations: workspace.observations.map((row) =>
      row.auditPlan && taskPlans.has(row.id)
        ? {
            ...row,
            auditPlanAudience: "task" as const,
            auditPlanChatAvailable: taskPlans.get(row.id)?.chatAvailable,
          }
        : row,
    ),
    ...(options.includeAuditPerformance &&
      privateMetricsAllowed &&
      !actor.sokoBotId &&
      (await readAuditPerformanceSummaries(
        actor,
        analyses.flatMap((a) =>
          a.kind === "audit_full" &&
          a.taskId &&
          taskRows.some((task) => task.id === a.taskId && !task.archivedAt)
            ? [a.taskId]
            : [],
        ),
        analyses.flatMap((a) =>
          a.kind === "audit_full" &&
          a.requestedBy === actor.userId &&
          a.taskId &&
          taskRows.some(
            (task) =>
              task.id === a.taskId &&
              task.status === "COMPLETED" &&
              !task.archivedAt,
          ) &&
          storedSeoAuditSearchConsoleSchema.safeParse(a.request).data
            ?.searchConsoleAccess
            ? [a.taskId]
            : [],
        ),
        new Set(scope.pages.map((page) => page.url)),
      ))),
    ...(topicQueries && { privateTopicQueries: topicQueries }),
    activeCheck: await activeCheck,
    analysisBatches,
    actions,
    runs: workspace.runs?.map((run) => {
      const taskId = sourceTask.get(run.observationId) ?? "";
      return {
        ...run,
        monitorId: monitorOfTask.get(taskId) ?? null,
        ...(run.kind === "page_check" &&
          batchPageCheckTasks.has(taskId) && { batchPageCheck: true as const }),
      };
    }),
  };
  lap("performanceMs");
  const productCompetitors = buildSeoProductCompetitors(
    monitored.strategy,
    trackedProductCompetitors ?? [],
  );
  // The history loads its own rows; those the workspace load or the run-diff baselines also read keep that parse.
  const parsed = new Map([
    ...baselineReports,
    ...observations.flatMap((row) =>
      row.report !== undefined ? [[row.id, row.report] as const] : [],
    ),
  ]);
  const ranked = withSeoRankings(
    {
      ...monitored,
      ...(productCompetitors.length || trackedProductCompetitors
        ? { productCompetitors }
        : {}),
    },
    rankSources.map((row) =>
      parsed.has(row.id) ? { ...row, report: parsed.get(row.id) } : row,
    ),
    await loadSeoRankPoints(actor, seoRankKeys(monitored), query),
  );
  lap("rankingsMs");
  tryUseLiveLogger()?.set({
    // loadMs includes parseMs: the load parses each public Report once.
    seoWorkspaceRead: {
      ...phases,
      parseMs: Math.round(parseMs),
      observations: observations.length,
    },
  });
  return {
    ...ranked,
    ...(brandTerms
      ? { brandTerms: brandTerms.terms, brandTermsSource: brandTerms.source }
      : {}),
  };
}
