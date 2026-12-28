import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Prisma } from "@sokosumi/database";
import {
  SEO_STATISTICS_SEARCH_CONSOLE_FINAL_DATA_NOTE,
  seoStatisticsLostData,
} from "@sokosumi/utils";

import { HTTPException } from "hono/http-exception";
import { getEnv } from "@/config/env";
import { conflict, notFound, unprocessableEntity } from "@/helpers/error";
import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { recordCoreWarning } from "@/lib/evlog";
import { keptAuditPageDiscovery } from "@/lib/seo/audit-performance-retry";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  type NativeSeoMetrics,
  nativeSeoMetricsSchema,
} from "@/schemas/project-seo-native-metrics.schema";
import { AUDIT_PERFORMANCE_KIND } from "@/schemas/seo-audit-performance.schema";
import {
  AUDIT_DISCOVERY_FEED,
  GA4_FOLLOWUP_FEED,
  INDEX_INSPECTION_FEED,
  SEARCH_CONSOLE_FEED,
  SEO_DERIVED_FEEDS,
  SEO_DERIVED_INPUT_SCHEMA,
  SEO_DERIVED_MAX_BRAND_NAME_CHARS,
  SEO_DERIVED_MAX_BRAND_NAMES,
  type SeoDerivedFeed,
  type SeoDerivedResult,
  SITE_EVIDENCE_FEED,
  seoDerivedInputSchema,
} from "@/schemas/seo-derived.schema";
import type { SeoPageDiscovery } from "@/schemas/seo-page-discovery.schema";
import { storedSeoAuditSearchConsoleSchema } from "@/schemas/seo-task-indexing.schema";
import { loadSeoBrandTerms } from "./project-seo-settings.service";
import { requireSeoOwner, sha256 } from "./project-seo-store";
import {
  connectionVersion,
  resolveAuditSearchConsole,
  resolveSeoStatisticsIntegration,
  seoConnectionKey,
} from "./seo-connections.service";
import { seoQueueWorkspace } from "./seo-queue-access";

/** A claim ends this long after it starts, and another claim can take the derivation. Same as the impact queue. */
export const SEO_DERIVED_CLAIM_MS = 30 * 60_000;
/** Claims of one input: after the last one ends without a result, the derivation fails. */
export const SEO_DERIVED_MAX_CLAIMS = 3;
/** Rows tried when concurrent claims take the oldest first. */
const CLAIM_RACE_ATTEMPTS = 5;

/** The owner's brand terms the worker can take, or none. */
function derivedBrandNames(terms: readonly string[] | undefined) {
  const names = [
    ...new Set(
      (terms ?? [])
        .map((term) => term.trim())
        .filter(
          (term) => term && term.length <= SEO_DERIVED_MAX_BRAND_NAME_CHARS,
        ),
    ),
  ].slice(0, SEO_DERIVED_MAX_BRAND_NAMES);
  return names.length ? names : undefined;
}

/**
 * The brand terms a sync's derivation leaves out, read before the sync's write
 * locks the owner. None while the dispatch is off or for a Google Analytics sync.
 */
export async function derivationBrandNames(
  actor: SeoActor,
  data: NativeSeoMetrics,
) {
  if (
    !getEnv().SEO_DERIVED_DISPATCH_ENABLED ||
    data.provider !== "search_console"
  )
    return undefined;
  return derivedBrandNames((await loadSeoBrandTerms(actor))?.terms);
}

/** The worker's input for one stored Search Console sync: its query rows, its daily points and what its notes say. */
export function searchConsoleDerivedInput(
  derivationId: string,
  data: NativeSeoMetrics,
  brandNames?: string[],
) {
  const series = (key: string) =>
    new Map(
      data.metrics
        .find((metric) => metric.key === key)
        ?.points.map((point) => [point.date, point.value]) ?? [],
    );
  const clicks = series("clicks");
  const impressions = series("impressions");
  const position = series("position");
  const dates = [
    ...new Set([...clicks.keys(), ...impressions.keys(), ...position.keys()]),
  ].sort();
  return {
    schema: SEO_DERIVED_INPUT_SCHEMA,
    feed: SEARCH_CONSOLE_FEED,
    derivationId,
    property: data.propertyId,
    from: data.from,
    to: data.to,
    timeZone: data.timeZone,
    ...(data.searchType && { searchType: data.searchType }),
    observedAt: data.collectedAt ?? data.observedAt,
    coverage: data.coverage,
    // The checks Web ran before the move: a partial read counts only with Google's final data.
    lostData:
      seoStatisticsLostData(data.notes) ||
      (data.coverage === "partial" &&
        !data.notes.includes(SEO_STATISTICS_SEARCH_CONSOLE_FINAL_DATA_NOTE)),
    rows: data.queries?.rows ?? [],
    ...(dates.length && {
      daily: dates.map((date) => ({
        date,
        clicks: clicks.get(date) ?? null,
        impressions: impressions.get(date) ?? null,
        position: position.get(date) ?? null,
      })),
    }),
    ...(brandNames?.length && { brandNames }),
  };
}

/**
 * Queues the derivation of one stored Search Console sync, or queues it again
 * when its input changed (an audit sync is updated in place).
 */
export async function queueSearchConsoleDerivation(
  client: Prisma.TransactionClient,
  observationId: string,
  data: NativeSeoMetrics,
  brandNames?: string[],
) {
  if (
    !getEnv().SEO_DERIVED_DISPATCH_ENABLED ||
    data.provider !== "search_console"
  )
    return;
  await queueSeoDerivation(client, observationId, SEARCH_CONSOLE_FEED, (id) =>
    searchConsoleDerivedInput(id, data, brandNames),
  );
}

/**
 * The stored feed column: the feed, and for a feed with several derivations of
 * one observation (one per page of a GA4 sync), the subject after a colon.
 */
export const seoDerivationFeedKey = (feed: SeoDerivedFeed, subject?: string) =>
  subject ? `${feed}:${subject}` : feed;
const feedOf = (stored: string) => stored.split(":")[0];

/**
 * Queues one feed's derivation of a stored observation, or queues it again
 * when its input changed. A queued row keeps its last result, so reads show it
 * until the new one comes. An input the worker would refuse fails the row at
 * once: no claim is spent on it. Site evidence, index and GA4 follow-up reads
 * show only derived rows whose input still matches, so they read Core's own
 * compute meanwhile.
 */
export async function queueSeoDerivation(
  client: Prisma.TransactionClient,
  observationId: string,
  feed: SeoDerivedFeed,
  build: (derivationId: string) => unknown,
  subject?: string,
) {
  const key = seoDerivationFeedKey(feed, subject);
  const existing = await client.projectSeoDerivation.findUnique({
    where: { observationId_feed: { observationId, feed: key } },
    select: { id: true, input: true },
  });
  const id = existing?.id ?? randomUUID();
  const parsed = seoDerivedInputSchema.safeParse(build(id));
  const input =
    parsed.success && parsed.data.feed === feed ? jsonInput(parsed.data) : null;
  const next = input
    ? { state: "pending", reason: null, input }
    : { state: "failed", reason: "input_invalid", input: Prisma.DbNull };
  if (!existing) {
    await client.projectSeoDerivation.create({
      data: { id, observationId, feed: key, ...next },
    });
    return;
  }
  if (input && isDeepStrictEqual(existing.input, input)) return;
  // The claims of the old input count nothing against the new one. Its claim
  // keeps its id but ends, so a late result of the old input gets 409.
  await client.projectSeoDerivation.update({
    where: { id },
    data: { ...next, attempts: 0, claimedUntil: null },
  });
}

function observationScope(vendorId: string) {
  const workspace = seoQueueWorkspace(vendorId);
  return {
    OR: [
      {
        project: { workspace, closingAt: null, closedAt: null },
        auditId: null,
      },
      {
        audit: { workspace, archivedAt: null, deletedAt: null },
        projectId: null,
      },
    ],
  } satisfies Prisma.ProjectSeoObservationWhereInput;
}

// Reauthorize the observation that schedules this job. GA4 follow-ups can
// include historical samples shared with the report under ADR 0095.
async function canProcess(
  tx: Prisma.TransactionClient,
  vendorId: string,
  row: { id: string; observationId: string; feed: string },
  input: ReturnType<typeof seoDerivedInputSchema.parse>,
) {
  if (input.derivationId !== row.id || input.feed !== feedOf(row.feed))
    return false;
  const parent = {
    select: {
      id: true,
      workspaceId: true,
      workspace: { select: { organizationId: true } },
    },
  };
  const source = await tx.projectSeoObservation.findUnique({
    where: { id: row.observationId, ...observationScope(vendorId) },
    select: {
      ownerId: true,
      source: true,
      kind: true,
      sourceTaskId: true,
      createdAt: true,
      payload: true,
      pageIds: true,
      project: parent,
      audit: parent,
    },
  });
  const owner = source?.audit ?? source?.project;
  if (!owner || !source?.ownerId || (source.audit && source.project))
    return false;
  const actor: SeoActor = {
    userId: source.ownerId,
    workspaceId: owner.workspaceId,
    organizationId: owner.workspace.organizationId,
    owner: { kind: source.audit ? "audit" : "project", id: owner.id },
  };
  const site = input.feed === SITE_EVIDENCE_FEED;
  const ga4 = input.feed === GA4_FOLLOWUP_FEED;
  const provider = ga4 ? "ga4" : "search_console";
  if (
    site
      ? source.kind !== "site_evidence" || source.source !== "seo_worker"
      : source.source !== provider ||
        (source.kind !== "metrics" && source.kind !== AUDIT_PERFORMANCE_KIND)
  )
    return false;
  if (
    ga4
      ? !source.pageIds.some(
          (id) => row.feed === seoDerivationFeedKey(input.feed, id),
        )
      : row.feed !== input.feed
  )
    return false;
  if (
    "property" in input &&
    (!source.payload ||
      typeof source.payload !== "object" ||
      Array.isArray(source.payload) ||
      input.property !== source.payload.propertyId)
  )
    return false;
  try {
    await requireSeoOwner(actor, tx, true);
    if (source.sourceTaskId) {
      const analysis = await tx.projectSeoAnalysis.findFirst({
        where: {
          taskId: source.sourceTaskId,
          requestedBy: actor.userId,
          kind: "audit_full",
          projectId: source.project?.id ?? null,
          auditId: source.audit?.id ?? null,
        },
        select: { request: true },
      });
      const stored = storedSeoAuditSearchConsoleSchema.safeParse(
        analysis?.request,
      );
      if (!stored.success) return false;
      const proof = stored.data.searchConsoleAccess;
      if (site) {
        const request = analysis?.request;
        if (
          !request ||
          typeof request !== "object" ||
          Array.isArray(request) ||
          request.inspectRelated !== true
        )
          return false;
        // A public crawl can have no Google grant. It may still report links
        // and HTTP status for this Task, never a private inspection.
        if (!proof) return !input.targets.some((target) => target.google);
      }
      if (
        !proof ||
        ga4 ||
        ("property" in input && proof.propertyId !== input.property) ||
        (input.feed === AUDIT_DISCOVERY_FEED && !proof.includePageDiscovery)
      )
        return false;
      const integration = await resolveAuditSearchConsole(actor, proof, tx);
      return (
        !!integration &&
        connectionVersion(integration) === proof.connectionVersion
      );
    }
    if (
      site ||
      source.kind === AUDIT_PERFORMANCE_KIND ||
      input.feed === AUDIT_DISCOVERY_FEED
    )
      return false;
    const integration = await resolveSeoStatisticsIntegration(
      actor,
      provider,
      tx,
    );
    if (!integration) return false;
    if (ga4) {
      const data = nativeSeoMetricsSchema.safeParse(source.payload).data;
      return (
        data?.landingEngagementEvidence?.connectionVersion ===
          connectionVersion(integration) &&
        data.pageUrls.includes(input.pageUrl)
      );
    }
    // A standalone Search Console sync carries no Task proof. Never use an
    // account connected after the observation to release its predecessor's data.
    const account = integration.connectionRevision.startsWith("native:")
      ? await tx.seoConnection.findUnique({
          where: {
            workspaceId_userId_provider: seoConnectionKey(actor, provider),
          },
          select: { connectedAt: true, updatedAt: true },
        })
      : await tx.sokoBotIntegration.findUnique({
          where: { composioAccountId: integration.composioAccountId },
          select: { connectedAt: true, updatedAt: true },
        });
    return (
      !!account &&
      (account.connectedAt ?? account.updatedAt) <= source.createdAt
    );
  } catch (error) {
    if (
      error instanceof HTTPException &&
      [403, 404, 409].includes(error.status)
    )
      return false;
    throw error;
  }
}

const unclaimed = (now: Date): Prisma.ProjectSeoDerivationWhereInput => ({
  state: "pending",
  OR: [{ claimedUntil: null }, { claimedUntil: { lte: now } }],
});
const claimable = (
  now: Date,
  feeds: string[],
): Prisma.ProjectSeoDerivationWhereInput => ({
  ...unclaimed(now),
  AND: {
    OR: [
      { feed: { in: feeds } },
      ...feeds.map((feed) => ({ feed: { startsWith: `${feed}:` } })),
    ],
  },
  attempts: { lt: SEO_DERIVED_MAX_CLAIMS },
});

/**
 * Gives the worker the oldest queued derivation of one of its feeds for a
 * time. A claim that ends without a result lets a later claim take it; after
 * SEO_DERIVED_MAX_CLAIMS claims the derivation fails with worker_failed.
 */
export async function claimSeoDerived(
  vendorId: string,
  requested: readonly string[],
  now: Date = new Date(),
) {
  if (!getEnv().SEO_DERIVED_DISPATCH_ENABLED) return null;
  const feeds = SEO_DERIVED_FEEDS.filter((feed) => requested.includes(feed));
  if (!feeds.length) return null;
  await prisma.projectSeoDerivation.updateMany({
    where: { ...unclaimed(now), attempts: { gte: SEO_DERIVED_MAX_CLAIMS } },
    data: { state: "failed", reason: "worker_failed" },
  });
  for (let attempt = 0; attempt < CLAIM_RACE_ATTEMPTS; attempt += 1) {
    const row = await prisma.projectSeoDerivation.findFirst({
      where: claimable(now, feeds),
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        attempts: true,
        input: true,
        updatedAt: true,
        feed: true,
        observationId: true,
      },
    });
    if (!row) return null;
    const parsed = seoDerivedInputSchema.safeParse(row.input);
    if (!parsed.success) {
      // Stored under older rules: the next sync of its source queues it again.
      // updatedAt keeps an input queued again since this read.
      await prisma.projectSeoDerivation.updateMany({
        where: { id: row.id, state: "pending", updatedAt: row.updatedAt },
        data: { state: "failed", reason: "input_invalid", claimedUntil: null },
      });
      continue;
    }
    const claimId = randomUUID();
    const claimedUntil = new Date(now.getTime() + SEO_DERIVED_CLAIM_MS);
    // The attempts this read saw: of two claims at once, one wins the row.
    // updatedAt: an input queued again since this read is not served.
    const { count } = await serializableTransaction(async (tx) => {
      if (!(await canProcess(tx, vendorId, row, parsed.data))) {
        await tx.projectSeoDerivation.updateMany({
          where: {
            id: row.id,
            updatedAt: row.updatedAt,
            ...claimable(now, feeds),
          },
          data: {
            state: "failed",
            reason: "access_revoked",
            claimedUntil: null,
          },
        });
        return { count: 0 };
      }
      return tx.projectSeoDerivation.updateMany({
        where: {
          id: row.id,
          attempts: row.attempts,
          updatedAt: row.updatedAt,
          ...claimable(now, feeds),
        },
        data: { claimId, claimedUntil, attempts: { increment: 1 } },
      });
    }, "The SEO claim changed");
    if (count)
      return {
        claimId,
        claimedUntil: claimedUntil.toISOString(),
        input: parsed.data,
      };
  }
  return null;
}

/** A result names the same windows, targets or pages as the input it answers, in its order. */
function answersInput(
  result: SeoDerivedResult,
  input: ReturnType<typeof seoDerivedInputSchema.parse>,
) {
  const same = (a: string[], b: string[]) => isDeepStrictEqual(a, b);
  if (result.feed === AUDIT_DISCOVERY_FEED && input.feed === result.feed)
    return isDeepStrictEqual(
      [result.discovery.recent, result.discovery.previous],
      [input.recent, input.previous],
    );
  if (result.feed === SITE_EVIDENCE_FEED && input.feed === result.feed)
    return same(
      result.targets.map((t) => t.targetUrl),
      input.targets.map((t) => t.targetUrl),
    );
  if (result.feed === INDEX_INSPECTION_FEED && input.feed === result.feed)
    return same(
      result.pages.map((p) => p.pageUrl),
      input.pages.map((p) => p.pageUrl),
    );
  if (result.feed === GA4_FOLLOWUP_FEED && input.feed === result.feed)
    return result.pageUrl === input.pageUrl;
  return result.feed === SEARCH_CONSOLE_FEED;
}

/** Rolls a result transaction back when its derivation was not written. */
const UNWRITTEN = new Error("The derivation was not written");

/**
 * Writes seo-bot's page discovery into the audit observation it answers. A
 * complete stored discovery stays over an incomplete new one, as on a retry.
 */
async function storeAuditPageDiscovery(
  tx: Prisma.TransactionClient,
  observationId: string,
  discovery: SeoPageDiscovery,
) {
  const observation = await tx.projectSeoObservation.findUnique({
    where: { id: observationId },
    select: { payload: true },
  });
  if (!observation) return;
  const stored = nativeSeoMetricsSchema.safeParse(observation.payload);
  if (!stored.success) {
    recordCoreWarning(
      { operation: "seo_derived_result", observationId },
      {
        message: "Could not store seo-bot's audit page discovery",
        why: "The audit observation's stored payload no longer matches the metrics schema.",
      },
      { issues: stored.error.issues.length },
    );
    return;
  }
  const auditPageDiscovery = keptAuditPageDiscovery(
    stored.data.auditPageDiscovery,
    discovery,
  );
  if (auditPageDiscovery === stored.data.auditPageDiscovery) return;
  const payload = { ...stored.data, auditPageDiscovery };
  // updateMany: an observation deleted meanwhile leaves the derivation unwritten, not a throw.
  await tx.projectSeoObservation.updateMany({
    where: { id: observationId },
    data: {
      payload: jsonInput(payload),
      artifactHash: sha256(JSON.stringify(payload)),
    },
  });
}

/**
 * Saves the worker's result for its claim. The same result again gets the
 * same answer, so a worker can retry a post whose reply it lost. Only a live
 * claim can save a new result. An audit
 * discovery is written into its audit observation in the same transaction.
 */
export async function recordSeoDerivedResult(
  vendorId: string,
  claimId: string,
  result: SeoDerivedResult,
  now: Date = new Date(),
) {
  const row = await prisma.projectSeoDerivation.findUnique({
    where: { claimId },
    select: {
      id: true,
      observationId: true,
      feed: true,
      state: true,
      claimedUntil: true,
      input: true,
      result: true,
      updatedAt: true,
    },
  });
  if (!row) throw notFound("No claim has this id. A newer claim took it.");
  const receipt = {
    derivationId: row.id,
    feed: result.feed,
    state: "derived" as const,
  };
  const stored = jsonInput(result);
  if (row.state === "derived" && isDeepStrictEqual(row.result, stored)) {
    const source = await prisma.projectSeoObservation.findUnique({
      where: { id: row.observationId, ...observationScope(vendorId) },
      select: { id: true },
    });
    if (!source) throw conflict("Access to this SEO input changed");
    return receipt;
  }
  // Derived, failed, or queued again with a new input since this claim.
  if (
    !getEnv().SEO_DERIVED_DISPATCH_ENABLED ||
    row.state !== "pending" ||
    !row.claimedUntil ||
    row.claimedUntil <= now
  )
    throw conflict("The claim ended, or the derivation has another input");
  const input = seoDerivedInputSchema.safeParse(row.input);
  if (!input.success)
    throw conflict("The derivation's input changed: claim it again");
  if (
    result.derivationId !== row.id ||
    result.feed !== feedOf(row.feed) ||
    result.observedAt !== input.data.observedAt ||
    !answersInput(result, input.data)
  )
    throw unprocessableEntity("The result answers another input");
  const count = await serializableTransaction(async (tx) => {
    if (!(await canProcess(tx, vendorId, row, input.data)))
      throw conflict("Access to this SEO input changed");
    // The observation before the derivation, the order a collection that queues
    // the audit again locks them in, so neither deadlocks the other.
    if (result.feed === AUDIT_DISCOVERY_FEED)
      await storeAuditPageDiscovery(tx, row.observationId, result.discovery);
    const written = await tx.projectSeoDerivation.updateMany({
      where: {
        id: row.id,
        claimId,
        state: "pending",
        updatedAt: row.updatedAt,
      },
      data: {
        state: "derived",
        reason: null,
        result: stored,
        resultAt: now,
        rulesVersion: result.rulesVersion,
        claimedUntil: null,
      },
    });
    // Not written: the stored discovery is rolled back with it.
    if (!written.count) throw UNWRITTEN;
    return written.count;
  }, "The SEO claim changed").catch((error: unknown) => {
    if (error === UNWRITTEN) return 0;
    throw error;
  });
  if (count) return receipt;
  const latest = await prisma.projectSeoDerivation.findUnique({
    where: { id: row.id, observation: observationScope(vendorId) },
    select: { claimId: true, state: true, result: true },
  });
  // A later claim took it between the read and the write: the worker ends its tick.
  if (latest?.claimId !== claimId)
    throw notFound("No claim has this id. A newer claim took it.");
  if (latest.state === "derived" && isDeepStrictEqual(latest.result, stored))
    return receipt;
  throw conflict("The claim ended, or the derivation has another result");
}
