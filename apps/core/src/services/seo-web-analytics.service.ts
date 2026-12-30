import type { Prisma } from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";

import { getComposio } from "@/clients/composio.client";
import {
  conflict,
  notFound,
  serviceUnavailable,
  tooManyRequests,
  unprocessableEntity,
} from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { recordCoreWarning } from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  WEB_ANALYTICS_ADAPTERS,
  WebAnalyticsError,
} from "@/lib/seo/web-analytics";
import { withDeadline } from "@/lib/with-deadline";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  type SeoWebAnalyticsProvider,
  seoWebAnalyticsProviderSchema,
} from "@/schemas/seo-connection.schema";
import {
  SEO_WEB_ANALYTICS_MAX_SITES,
  type SeoAuditTrafficAccess,
  type SeoWebAnalyticsReport,
  type SeoWebAnalyticsSite,
  seoWebAnalyticsReportSchema,
  seoWebAnalyticsSiteSchema,
  storedSeoWebAnalyticsSchema,
} from "@/schemas/seo-web-analytics.schema";
import { integrationFixtureMode } from "./composio-integration-tools.service";
import {
  canReadPrivateSeoMetrics,
  requireLockedSeoOwner,
  requireSeoOwner,
  seoOwnerData,
  seoOwnerUnique,
  seoOwnerWhere,
  sha256,
} from "./project-seo-store";
import {
  connectionVersion,
  recordSeoConnectionFailure,
  resolveSeoStatisticsIntegration,
  type SeoStatisticsIntegration,
} from "./seo-connections.service";

const KIND = "web_analytics";
/** The whole provider step: a site list or one report. */
const READ_TIMEOUT_MS = 45_000;

function sourceKeyOf(actor: SeoActor, provider: SeoWebAnalyticsProvider) {
  return `web-analytics:${actor.userId}:${provider}`;
}

/** Runs one provider step and turns its failure into a safe answer. Provider text never leaves Core. */
export async function readWebAnalyticsProvider<T>(
  actor: SeoActor,
  provider: SeoWebAnalyticsProvider,
  integration: SeoStatisticsIntegration,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await withDeadline(
      run(),
      READ_TIMEOUT_MS,
      "Web analytics read timed out",
    );
  } catch (error) {
    if (error instanceof HTTPException) throw error;
    recordCoreWarning(
      { operation: "seo_web_analytics" },
      {
        message: "Web analytics could not be read.",
        why: "The provider refused, failed or answered in an unknown format.",
      },
      {
        provider,
        ...(error instanceof WebAnalyticsError && { reason: error.reason }),
        failure: messageSafeErrorFields(error),
      },
    );
    if (error instanceof WebAnalyticsError && error.reason === "rate_limited")
      throw tooManyRequests(
        "The analytics provider is rate limited. Retry later.",
      );
    if (error instanceof WebAnalyticsError && error.reason === "refused")
      throw unprocessableEntity(
        "The saved key cannot read this analytics data.",
        { kind: CORE_API_ERROR_KINDS.SEO_WEB_ANALYTICS_REFUSED },
      );
    await recordSeoConnectionFailure(actor, provider, integration);
    throw serviceUnavailable("Web analytics could not be read. Retry.");
  }
}

async function requireAccount(
  actor: SeoActor,
  provider: SeoWebAnalyticsProvider,
) {
  await requireSeoOwner(actor);
  const integration =
    integrationFixtureMode() || !(await getComposio())
      ? null
      : await resolveSeoStatisticsIntegration(actor, provider);
  if (!integration)
    throw conflict("Connect this analytics source first.", {
      kind: CORE_API_ERROR_KINDS.SEO_WEB_ANALYTICS_NOT_CONNECTED,
    });
  return integration;
}

function siteChoices(
  actor: SeoActor,
  provider: SeoWebAnalyticsProvider,
  integration: SeoStatisticsIntegration,
): Promise<SeoWebAnalyticsSite[]> {
  return readWebAnalyticsProvider(actor, provider, integration, async () =>
    seoWebAnalyticsSiteSchema
      .array()
      .parse(
        (await WEB_ANALYTICS_ADAPTERS[provider].sites(integration)).slice(
          0,
          SEO_WEB_ANALYTICS_MAX_SITES,
        ),
      ),
  );
}

export async function listSeoWebAnalyticsSites(
  actor: SeoActor,
  provider: SeoWebAnalyticsProvider,
) {
  const integration = await requireAccount(actor, provider);
  return { sites: await siteChoices(actor, provider, integration) };
}

/** Reads one site, saves the choice and its report for this person, and returns the report. */
export async function readSeoWebAnalytics(
  actor: SeoActor,
  provider: SeoWebAnalyticsProvider,
  input: { siteId: string; from: string; to: string },
): Promise<SeoWebAnalyticsReport> {
  const integration = await requireAccount(actor, provider);
  // The name and hosts come from the provider's own list, never from the client.
  const site = (await siteChoices(actor, provider, integration)).find(
    ({ id }) => id === input.siteId,
  );
  if (!site) throw notFound("This analytics site is not available");
  const report = await readWebAnalyticsProvider(
    actor,
    provider,
    integration,
    async () =>
      seoWebAnalyticsReportSchema.parse({
        provider,
        siteId: site.id,
        siteName: site.name,
        from: input.from,
        to: input.to,
        ...(await WEB_ANALYTICS_ADAPTERS[provider].read(integration, {
          site,
          from: input.from,
          to: input.to,
        })),
      }),
  );
  const version = connectionVersion(integration);
  const payload: Prisma.InputJsonObject = storedSeoWebAnalyticsSchema.parse({
    version: 1,
    site,
    connectionVersion: version,
    report,
  });
  const sourceKey = sourceKeyOf(actor, provider);
  const update = {
    payload,
    artifactHash: sha256(JSON.stringify(payload)),
    observedAt: new Date(),
  };
  await serializableTransaction(async (tx) => {
    await requireLockedSeoOwner(tx, actor);
    const current = await resolveSeoStatisticsIntegration(actor, provider, tx);
    if (!current || connectionVersion(current) !== version)
      throw conflict("The analytics connection changed. Please retry.");
    await tx.projectSeoObservation.upsert({
      where: seoOwnerUnique(actor, "sourceKey", { sourceKey }),
      // No page ids: page evidence, metric and audit readers never see this row.
      create: {
        ...seoOwnerData(actor),
        sourceKey,
        kind: KIND,
        source: provider,
        ownerId: actor.userId,
        visibility: "PRIVATE",
        pageIds: [],
        ...update,
      },
      update,
    });
  }, "The analytics connection changed. Please retry.");
  return report;
}

/** This person's saved choices whose key is still the current one. */
async function currentChoices(
  actor: SeoActor,
  tx: Prisma.TransactionClient = prisma,
) {
  const rows = await tx.projectSeoObservation.findMany({
    where: {
      ...seoOwnerWhere(actor),
      kind: KIND,
      ownerId: actor.userId,
      visibility: "PRIVATE",
      sourceKey: {
        in: seoWebAnalyticsProviderSchema.options.map((provider) =>
          sourceKeyOf(actor, provider),
        ),
      },
    },
    select: { source: true, payload: true, observedAt: true },
  });
  const choices = [];
  for (const row of rows) {
    const provider = seoWebAnalyticsProviderSchema.safeParse(row.source).data;
    const stored = storedSeoWebAnalyticsSchema.safeParse(row.payload).data;
    if (!provider || !stored) continue;
    const current = await resolveSeoStatisticsIntegration(actor, provider, tx);
    if (!current || connectionVersion(current) !== stored.connectionVersion)
      continue;
    choices.push({ provider, observedAt: row.observedAt, ...stored });
  }
  return choices;
}

export async function getSavedSeoWebAnalytics(actor: SeoActor) {
  await requireSeoOwner(actor);
  return {
    reports: (await currentChoices(actor)).map(({ report, observedAt }) => ({
      report,
      readAt: observedAt.toISOString(),
    })),
  };
}

/** The sources a new full audit may read. Choosing a site is the owner's approval. No provider call. */
export async function auditTrafficAccess(
  actor: SeoActor,
  tx: Prisma.TransactionClient,
): Promise<SeoAuditTrafficAccess> {
  if (!(await canReadPrivateSeoMetrics(actor, tx))) return [];
  return (await currentChoices(actor, tx)).map(
    ({ provider, site, connectionVersion }) => ({
      provider,
      site,
      connectionVersion,
    }),
  );
}
