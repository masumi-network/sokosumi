import { randomUUID } from "node:crypto";
import type { Prisma } from "@sokosumi/database";
import { z } from "zod";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  assertGa4LandingHost,
  ga4LandingHostArguments,
} from "@/lib/seo/native-ga4-landing";
import { gscPropertyCovers } from "@/lib/seo/native-gsc-property";
import {
  GA4_STATS_TOOL,
  type NativeStatisticsQuery,
  unwrapNativeStatistics,
} from "@/lib/seo/native-statistics";
import { seoPageIdentityKey } from "@/lib/seo/related-page-selection";
import { withDeadline } from "@/lib/with-deadline";
import type { CmoAuditAccess } from "@/schemas/cmo-seo.schema";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  SEO_CONNECTION_PROVIDERS,
  type SeoGoogleConnectionProvider,
} from "@/schemas/seo-connection.schema";
import {
  seoAuditAnalyticsAccessSchema,
  seoAuditSearchConsoleAccessSchema,
} from "@/schemas/seo-task-indexing.schema";
import {
  CmoConflictError,
  CmoForbiddenError,
  type Cuso,
  type CusoTarget,
  cmoRunnerUserId,
  LIVE_CUSO_WHERE,
  requireCuso,
} from "./cmo-cuso.service";
import { isCmoMonitorOperation } from "./cmo-monitor-id";
import { pickProperty } from "./cmo-seo-research.service";
import { composioEntityId } from "./composio-integration-tools.service";
import {
  propertyChoices,
  readNativeSeoTool,
} from "./project-seo-statistics.service";
import { normalizeSeoUrl, sha256 } from "./project-seo-store";
import { checkAuditSearchConsole } from "./seo-audit-search-console";
import {
  connectionVersion,
  requireSeoConnectionOwner,
  type SeoStatisticsIntegration,
  seoConnectionKey,
} from "./seo-connections.service";
import type { readMonitorApproval } from "./seo-monitor-search-console";
import { resolveProvider } from "./soko-bot-integrations.service";

// Only page-scoped proofs. Never import broader permissions from an interactive audit.
const grantSchema = z.strictObject({
  botId: z.string(),
  site: z.string().url(),
  revision: z.string().uuid(),
  searchConsoleAccess: seoAuditSearchConsoleAccessSchema
    .pick({ propertyId: true, connectionVersion: true })
    .extend({ cmo: z.literal(true) })
    .strict(),
  analyticsAccess: seoAuditAnalyticsAccessSchema
    .pick({ propertyId: true, connectionVersion: true })
    .extend({ cmo: z.literal(true) })
    .strict()
    .optional(),
});
type Grant = z.infer<typeof grantSchema>;
type Scope = Pick<Grant, "botId" | "site" | "revision">;
type Proof = { propertyId: string; connectionVersion: string };
const key = (userId: string) => `cmo-google-audit:${userId}`;
const kind = "cmo_google_audit_consent";

async function readGrant(actor: SeoActor, tx: Prisma.TransactionClient) {
  if (actor.owner.kind !== "project" || actor.sokoBotId) return null;
  const row = await tx.projectSeoObservation.findFirst({
    where: {
      projectId: actor.owner.id,
      auditId: null,
      kind,
      source: "user",
      sourceKey: key(actor.userId),
      ownerId: actor.userId,
      visibility: "PRIVATE",
    },
    select: { payload: true },
  });
  return grantSchema.safeParse(row?.payload).data ?? null;
}

/** Never fall back to a workspace account or to a different member's connection. */
async function account(
  actor: SeoActor,
  provider: SeoGoogleConnectionProvider,
  scope: Scope,
  tx: Prisma.TransactionClient,
): Promise<SeoStatisticsIntegration | null> {
  if (actor.owner.kind !== "project" || actor.sokoBotId) return null;
  const toolkit = SEO_CONNECTION_PROVIDERS[provider].toolkit;
  const row = await tx.sokoBotIntegration.findFirst({
    where: {
      sokoBotId: scope.botId,
      connectorUserId: actor.userId,
      provider: toolkit,
      status: "ACTIVE",
      sokoBot: {
        ...LIVE_CUSO_WHERE,
        workspaceId: actor.workspaceId,
        projectId: actor.owner.id,
        project: { testCopyOfProjectId: null },
      },
    },
    select: {
      id: true,
      composioAccountId: true,
      sokoBot: { select: { project: { select: { websiteUrl: true } } } },
    },
  });
  const site = row?.sokoBot.project?.websiteUrl;
  if (!row || !site || normalizeSeoUrl(site) !== scope.site) return null;
  const policy = await tx.seoConnection.findUnique({
    where: { workspaceId_userId_provider: seoConnectionKey(actor, provider) },
    select: { status: true },
  });
  if (policy?.status === "DISCONNECTED") return null;
  return {
    provider: resolveProvider(toolkit),
    composioAccountId: row.composioAccountId,
    entityId: composioEntityId(scope.botId),
    connectionRevision: `cmo:${actor.owner.id}:${actor.userId}:${row.id}:${scope.revision}`,
  };
}

async function current(
  actor: SeoActor,
  provider: SeoGoogleConnectionProvider,
  grant: Grant,
  tx: Prisma.TransactionClient,
) {
  const proof =
    provider === "ga4" ? grant.analyticsAccess : grant.searchConsoleAccess;
  if (!proof) return null;
  const integration = await account(actor, provider, grant, tx);
  return integration &&
    connectionVersion(integration) === proof.connectionVersion
    ? integration
    : null;
}

/** Called inside the same serializable checks as the Task, before and after each read. */
export async function approvedCmoAccount(
  actor: SeoActor,
  provider: SeoGoogleConnectionProvider,
  proof: Proof,
  tx: Prisma.TransactionClient = prisma,
) {
  const grant = await readGrant(actor, tx);
  if (!grant) return null;
  const saved =
    provider === "ga4" ? grant.analyticsAccess : grant.searchConsoleAccess;
  if (
    !saved ||
    saved.propertyId !== proof.propertyId ||
    saved.connectionVersion !== proof.connectionVersion
  )
    return null;
  await requireSeoConnectionOwner(actor, tx);
  if (
    provider === "ga4" &&
    !(await current(actor, "search_console", grant, tx))
  )
    return null;
  return current(actor, provider, grant, tx);
}

export async function currentCmoSearchProof(actor: SeoActor) {
  const grant = await readGrant(actor, prisma);
  if (!grant || !(await current(actor, "search_console", grant, prisma)))
    return null;
  await requireSeoConnectionOwner(actor);
  return grant.searchConsoleAccess;
}

function actorFor(cuso: Cuso, userId: string): SeoActor {
  return {
    owner: { kind: "project", id: cuso.projectId },
    userId,
    workspaceId: cuso.workspaceId,
    organizationId: null,
  };
}

export async function readCmoAuditAccess(
  cuso: Cuso,
  userId: string,
): Promise<CmoAuditAccess> {
  const actor = actorFor(cuso, userId);
  const grant = await readGrant(actor, prisma);
  if (
    !grant ||
    grant.botId !== cuso.sokoBotId ||
    !(await current(actor, "search_console", grant, prisma))
  )
    return "public";
  return (await current(actor, "ga4", grant, prisma))
    ? "both"
    : "search_console";
}

/** Only the member who granted CMO access can request fresh page-level Analytics data. */
export async function cmoLandingAccess(cuso: Cuso, userId: string) {
  const actor = actorFor(cuso, userId);
  const grant = await readGrant(actor, prisma);
  const proof = grant?.analyticsAccess;
  if (!proof || grant.botId !== cuso.sokoBotId) return;
  const integration = await approvedCmoAccount(actor, "ga4", proof);
  if (!integration) return;
  return {
    propertyId: proof.propertyId,
    integration,
    stillApproved: async () =>
      !!(await approvedCmoAccount(actor, "ga4", proof)),
  };
}

async function analyticsProof(actor: SeoActor, scope: Scope) {
  const integration = await account(actor, "ga4", scope, prisma);
  if (!integration) return;
  const { properties } = await propertyChoices(integration, "ga4");
  if (properties.length !== 1) return;
  const propertyId = properties[0]!.id;
  const day = 86400000;
  const now = Date.now();
  const query: NativeStatisticsQuery = {
    provider: "ga4",
    propertyId,
    pageUrls: [scope.site],
    channel: "organic",
    from: new Date(now - 28 * day).toISOString().slice(0, 10),
    to: new Date(now - day).toISOString().slice(0, 10),
  };
  const result = await readNativeSeoTool(
    integration,
    GA4_STATS_TOOL,
    ga4LandingHostArguments(query),
  );
  assertGa4LandingHost(
    query,
    unwrapNativeStatistics(result, ["metricHeaders"]),
  );
  return {
    propertyId,
    connectionVersion: connectionVersion(integration),
    cmo: true as const,
  };
}

async function verify(
  actor: SeoActor,
  cuso: Cuso,
  analytics: boolean,
): Promise<Grant> {
  const scope = {
    botId: cuso.sokoBotId,
    site: normalizeSeoUrl(cuso.websiteUrl),
    revision: randomUUID(),
  };
  const integration = await account(actor, "search_console", scope, prisma);
  if (!integration)
    throw new CmoConflictError(
      "Connect your own Search Console account first.",
    );
  const { properties } = await propertyChoices(integration, "search_console");
  const property = pickProperty(
    properties.map((p) => p.id),
    scope.site,
  );
  if (!property)
    throw new CmoConflictError("Search Console cannot see this site.");
  const [proof, ga4] = await Promise.all([
    checkAuditSearchConsole(
      actor,
      [{ id: cuso.projectId, url: scope.site }],
      property,
      connectionVersion(integration),
      integration,
    ),
    analytics ? analyticsProof(actor, scope).catch(() => undefined) : undefined,
  ]);
  return grantSchema.parse({
    ...scope,
    searchConsoleAccess: { ...proof, cmo: true },
    ...(ga4 && { analyticsAccess: ga4 }),
  });
}

export async function setCmoAuditAccess(
  target: CusoTarget,
  access: CmoAuditAccess,
): Promise<CmoAuditAccess> {
  const cuso = await requireCuso(target);
  const actor = actorFor(cuso, target.userId);
  const { projectId, userId } = target;
  const sourceKey = key(userId);
  const where = { projectId_sourceKey: { projectId, sourceKey } };
  const lastChange = async (tx: Prisma.TransactionClient) =>
    (
      await tx.projectSeoObservation.findUnique({
        where,
        select: { artifactHash: true },
      })
    )?.artifactHash;
  let previous: string | null | undefined;
  let grant: Grant | null = null;
  if (access !== "public") {
    if ((await cmoRunnerUserId(cuso)) !== userId)
      throw new CmoForbiddenError(
        "Only the member who runs Cuso’s audits can share Google data.",
      );
    await requireSeoConnectionOwner(actor);
    previous = await lastChange(prisma);
    grant = await withDeadline(
      verify(actor, cuso, access === "both"),
      45_000,
      "Google check timed out",
    ).catch(() => {
      throw new CmoConflictError(
        "Could not verify access to this site. Check your Search Console property.",
      );
    });
  }
  return serializableTransaction(async (tx) => {
    await requireCuso(target, tx);
    // A withdrawal while Google was being verified must win over the older request.
    if (grant && (await lastChange(tx)) !== previous)
      throw new CmoConflictError("Google approval changed. Try again.");
    if (
      grant &&
      (!(await current(actor, "search_console", grant, tx)) ||
        (grant.analyticsAccess && !(await current(actor, "ga4", grant, tx))))
    )
      throw new CmoConflictError(
        "The Google account changed. Please try again.",
      );
    const payload = grant ?? { revoked: true, revision: randomUUID() };
    const data = {
      payload,
      artifactHash: sha256(JSON.stringify(payload)),
      observedAt: new Date(),
    };
    await tx.projectSeoObservation.upsert({
      where,
      create: {
        projectId,
        ownerId: userId,
        sourceKey,
        source: "user",
        kind,
        visibility: "PRIVATE",
        pageIds: [],
        ...data,
      },
      update: data,
    });
    return !grant
      ? "public"
      : grant.analyticsAccess
        ? "both"
        : "search_console";
  }, "Google approval changed. Try again.");
}

/** CMO's first Run and scheduled Runs share the same exact home page. Other monitors get no grant. */
export async function cmoMonitorApproval(
  tx: Prisma.TransactionClient,
  actor: SeoActor,
  scheduleId: string,
  pageIds: string[],
): Promise<Awaited<ReturnType<typeof readMonitorApproval>> | undefined> {
  if (actor.owner.kind !== "project" || pageIds.length !== 1) return;
  const op = await tx.taskScheduleCreateOperation.findUnique({
    where: { scheduleId },
    select: { operationId: true },
  });
  if (!op || !isCmoMonitorOperation(actor.owner.id, op.operationId)) return;
  const grant = await readGrant(actor, tx);
  if (!grant || !(await current(actor, "search_console", grant, tx)))
    return { searchConsoleAccess: null };
  const page = await tx.projectSeoPage.findFirst({
    where: { projectId: actor.owner.id, id: pageIds[0] },
    select: { url: true },
  });
  if (
    !page ||
    seoPageIdentityKey(page.url) !== seoPageIdentityKey(grant.site) ||
    !gscPropertyCovers(grant.searchConsoleAccess.propertyId, [page.url])
  )
    return { searchConsoleAccess: null };
  await requireSeoConnectionOwner(actor, tx);
  return {
    searchConsoleAccess: grant.searchConsoleAccess,
    ...(grant.analyticsAccess &&
      (await current(actor, "ga4", grant, tx)) && {
        analyticsAccess: grant.analyticsAccess,
      }),
  };
}
