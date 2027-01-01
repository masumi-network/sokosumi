import type { Prisma } from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";

import { conflict, notFound } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import {
  readWebAnalytics,
  WEB_ANALYTICS_ADAPTERS,
} from "@/lib/seo/web-analytics";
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
  keyConnectionVersion,
  openSeoConnectionKey,
  resolveSeoKeyConnection,
  type SeoKeyConnection,
} from "./seo-key-connections.service";
import { runWebAnalytics } from "./seo-web-analytics-run";

const KIND = "web_analytics";

function sourceKeyOf(actor: SeoActor, provider: SeoWebAnalyticsProvider) {
  return `web-analytics:${actor.userId}:${provider}`;
}

async function requireAccount(
  actor: SeoActor,
  provider: SeoWebAnalyticsProvider,
) {
  await requireSeoOwner(actor);
  const connection = integrationFixtureMode()
    ? null
    : await resolveSeoKeyConnection(actor, provider);
  if (!connection)
    throw conflict("Connect this analytics source first.", {
      kind: CORE_API_ERROR_KINDS.SEO_WEB_ANALYTICS_NOT_CONNECTED,
    });
  return connection;
}

function siteChoices(
  provider: SeoWebAnalyticsProvider,
  connection: SeoKeyConnection,
): Promise<SeoWebAnalyticsSite[]> {
  return runWebAnalytics(provider, async () => {
    const key = await openSeoConnectionKey(connection);
    const sites = await WEB_ANALYTICS_ADAPTERS[provider].sites(key);
    return seoWebAnalyticsSiteSchema
      .array()
      .parse(sites.slice(0, SEO_WEB_ANALYTICS_MAX_SITES));
  });
}

export async function listSeoWebAnalyticsSites(
  actor: SeoActor,
  provider: SeoWebAnalyticsProvider,
) {
  const connection = await requireAccount(actor, provider);
  return { sites: await siteChoices(provider, connection) };
}

/** Reads one site, saves the choice and its report for this person, and returns the report. */
export async function readSeoWebAnalytics(
  actor: SeoActor,
  provider: SeoWebAnalyticsProvider,
  input: { siteId: string; from: string; to: string },
): Promise<SeoWebAnalyticsReport> {
  const connection = await requireAccount(actor, provider);
  // The name and hosts come from the provider's own list, never from the client.
  const site = (await siteChoices(provider, connection)).find(
    ({ id }) => id === input.siteId,
  );
  if (!site) throw notFound("This analytics site is not available");
  const report = await runWebAnalytics(provider, async () =>
    seoWebAnalyticsReportSchema.parse({
      provider,
      siteId: site.id,
      siteName: site.name,
      from: input.from,
      to: input.to,
      ...(await readWebAnalytics(
        provider,
        await openSeoConnectionKey(connection),
        {
          site,
          from: input.from,
          to: input.to,
        },
      )),
    }),
  );
  const version = keyConnectionVersion(connection);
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
    const current = await resolveSeoKeyConnection(actor, provider, tx);
    if (!current || keyConnectionVersion(current) !== version)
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
    const current = await resolveSeoKeyConnection(actor, provider, tx);
    if (!current || keyConnectionVersion(current) !== stored.connectionVersion)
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
