import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@sokosumi/database";

import { getEnv } from "@/config/env";
import prisma from "@/lib/db/prisma";
import { seoGoogleDataOwnerId } from "@/lib/seo/data-visibility";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  type NativeSeoMetrics,
  nativeSeoMetricsSchema,
} from "@/schemas/project-seo-native-metrics.schema";
import {
  GA4_FOLLOWUP_FEED,
  SEO_DERIVED_INPUT_SCHEMA,
  type SeoDerivedGa4FollowupInput,
  type SeoDerivedGa4FollowupResult,
  seoDerivedGa4FollowupInputSchema,
  seoDerivedGa4FollowupResultSchema,
} from "@/schemas/seo-derived.schema";
import { privateLandingOutcomeSchema } from "@/schemas/seo-landing-outcomes.schema";
import { SEO_RESULT_LIMIT, seoOwnerWhere } from "./project-seo-store";
import { SEO_LANDING_OUTCOMES_KIND } from "./seo-brief-landing-outcomes";
import { resolveSeoStatisticsIntegration } from "./seo-connections.service";
import { queueSeoDerivation, seoDerivationFeedKey } from "./seo-derived-claims";
import { completeLandingWindow } from "./seo-landing-engagement";

/** One GA4 landing period of one page. */
export type Ga4Sample = {
  id: string;
  from: string;
  to: string;
  at: Date;
  dataset: string;
  zone: string;
  sessions: number;
  engagement: number;
  purchases?: number;
  signups?: number;
};
type Ga4Account = NonNullable<
  Awaited<ReturnType<typeof resolveSeoStatisticsIntegration>>
>;
/** A page's periods, oldest first, and the newest sync that read the page. */
export type Ga4PageSeries = {
  pageId: string;
  observationId: string;
  samples: Ga4Sample[];
};

/** The selected GA4 account, or null: multiple inherited accounts cannot establish which receipts belong to it. */
export async function ga4FollowupAccount(actor: SeoActor) {
  return resolveSeoStatisticsIntegration(actor, "ga4").catch((err: unknown) => {
    if (
      typeof err === "object" &&
      err &&
      "status" in err &&
      (err.status === 403 || err.status === 404 || err.status === 409)
    )
      return null;
    throw err;
  });
}

/**
 * Each page's GA4 landing periods from the syncs stored up to `before`, as the
 * follow-up reviews compare them. In an organization Workspace any member's
 * syncs of the report count (ADR 0095). A page whose newest sync has no
 * connection version or no verified host has none. Null with no sync.
 */
export async function loadGa4PageSeries(
  client: Pick<Prisma.TransactionClient, "projectSeoObservation">,
  actor: SeoActor,
  pages: ReadonlyArray<{ id: string; url: string }>,
  before: Date,
) {
  const where = {
    ...seoOwnerWhere(actor),
    ownerId: seoGoogleDataOwnerId(actor),
    source: "ga4",
    pageIds: { hasSome: pages.map((p) => p.id) },
    observedAt: { lte: before },
  };
  const order = [
    { observedAt: "desc" },
    { createdAt: "desc" },
    { id: "desc" },
  ] satisfies Prisma.ProjectSeoObservationOrderByWithRelationInput[];
  // Each page's own newest syncs: a page's periods, and so its derivation's
  // input, must not depend on the other pages read with it. Sequential: an
  // interactive transaction client runs one query at a time.
  const pageSyncs = new Map<string, Set<string>>();
  for (const page of pages) {
    const ids = await client.projectSeoObservation.findMany({
      where: { ...where, pageIds: { has: page.id }, kind: "metrics" },
      orderBy: order,
      take: SEO_RESULT_LIMIT,
      select: { id: true },
    });
    pageSyncs.set(page.id, new Set(ids.map((row) => row.id)));
  }
  const ids = [...new Set([...pageSyncs.values()].flatMap((set) => [...set]))];
  if (!ids.length) return null;
  const metrics = await client.projectSeoObservation.findMany({
    where: { ...where, id: { in: ids }, kind: "metrics" },
    orderBy: order,
    select: {
      id: true,
      ownerId: true,
      observedAt: true,
      pageIds: true,
      payload: true,
    },
  });
  if (!metrics.length) return null;
  const outcomeRows = await client.projectSeoObservation.findMany({
    where: {
      ...where,
      kind: SEO_LANDING_OUTCOMES_KIND,
      visibility: "PRIVATE",
      OR: metrics.map((m) => ({
        payload: { path: ["metricObservationId"], equals: m.id },
      })),
    },
    select: { ownerId: true, payload: true },
  });
  const syncOwner = new Map(metrics.map((m) => [m.id, m.ownerId]));
  const outcomes = new Map<
    string,
    NonNullable<
      ReturnType<typeof privateLandingOutcomeSchema.safeParse>["data"]
    > | null
  >();
  for (const row of outcomeRows) {
    const data = privateLandingOutcomeSchema.safeParse(row.payload).data;
    // A sync's receipts are written by the member who ran it, with the account that read its counts.
    if (
      !data?.metricObservationId ||
      syncOwner.get(data.metricObservationId) !== row.ownerId
    )
      continue;
    const prior = outcomes.get(data.metricObservationId);
    // Ambiguous named events must never be attributed to a recommendation.
    outcomes.set(
      data.metricObservationId,
      prior !== undefined && JSON.stringify(prior) !== JSON.stringify(data)
        ? null
        : data,
    );
  }
  const out = new Map<string, Ga4PageSeries>();
  const parsed = metrics.map((row) => ({
    row,
    data: nativeSeoMetricsSchema.safeParse(row.payload).data,
  }));
  for (const page of pages) {
    const rows = parsed.filter(({ row }) =>
      pageSyncs.get(page.id)?.has(row.id),
    );
    const selected = rows[0]?.data;
    if (
      !rows[0] ||
      !selected ||
      !selected.landingEngagementEvidence?.connectionVersion ||
      !selected.landingPages?.verifiedHost
    )
      continue;
    // Each member's newest read of the page names their current GA4 connection for it.
    const memberVersion = new Map<string, string | undefined>();
    for (const { row, data } of rows)
      if (!memberVersion.has(row.ownerId ?? ""))
        memberVersion.set(
          row.ownerId ?? "",
          data?.landingEngagementEvidence?.connectionVersion,
        );
    const series = new Map<string, Ga4Sample>();
    const revised = new Set<string>();
    for (const { row, data } of rows) {
      if (!data) break;
      // A member's own account switch retires only their older reads. A retired read says nothing about the
      // current property, so it is skipped before it could end the history below.
      const version = data.landingEngagementEvidence?.connectionVersion;
      if (!version || memberVersion.get(row.ownerId ?? "") !== version)
        continue;
      // A GA4 property id is global, so members who read one property read the same counts: another member's
      // account does not end the page's history. Another property or time zone does.
      if (
        data.propertyId !== selected.propertyId ||
        data.timeZone !== selected.timeZone
      )
        break;
      const window = completeLandingWindow({
        id: row.id,
        ownerId: row.ownerId ?? actor.userId,
        data,
      });
      const landing = window?.rows.get(page.url);
      // If the most recently selected source is incomplete, do not surface a superseded signal.
      if (!landing) {
        if (row === rows[0]?.row) break;
        continue;
      }
      const receipt = outcomes.get(row.id);
      const counts =
        receipt &&
        receipt.propertyId === data.propertyId &&
        receipt.verifiedHost === data.landingPages?.verifiedHost &&
        receipt.from === data.from &&
        receipt.to === data.to &&
        receipt.timeZone === data.timeZone
          ? receipt.rows.filter((r) => r.pageUrl === page.url)
          : [];
      const sample: Ga4Sample = {
        id: row.id,
        at: new Date(data.collectedAt ?? data.observedAt),
        from: data.from,
        to: data.to,
        zone: data.timeZone,
        dataset: JSON.stringify([data.propertyId, data.timeZone]),
        sessions: landing.sessions,
        engagement: landing.engagementSeconds,
        purchases: counts.find((r) => r.event === "purchase")?.count,
        signups: counts.find((r) => r.event === "sign_up")?.count,
      };
      const key = data.from + ":" + data.to;
      const existing = series.get(key);
      // Repeat selections and unchanged fresh reads are the same measurement. A real revision stops this search.
      if (!existing) series.set(key, sample);
      else if (!revised.has(key)) {
        const sameValues =
          existing.sessions === sample.sessions &&
          existing.engagement === sample.engagement &&
          existing.purchases === sample.purchases &&
          existing.signups === sample.signups;
        if (sample.at.getTime() === existing.at.getTime() || sameValues)
          series.set(key, sample);
        else revised.add(key);
      }
    }
    out.set(page.url, {
      pageId: page.id,
      observationId: rows[0].row.id,
      samples: [...series.values()].sort(
        (a, b) => a.to.localeCompare(b.to) || a.from.localeCompare(b.from),
      ),
    });
  }
  return out;
}

/** The samples as the worker reads them. */
function sampleInputs(samples: Ga4Sample[]) {
  return samples.map((s) => ({
    observationId: s.id,
    observedAt: s.at.toISOString(),
    from: s.from,
    to: s.to,
    timeZone: s.zone,
    dataset: s.dataset,
    sessions: s.sessions,
    engagementSeconds: s.engagement,
    ...(s.purchases !== undefined && { purchases: s.purchases }),
    ...(s.signups !== undefined && { signups: s.signups }),
  }));
}

/** The worker's input for one page's GA4 follow-up reviews, as of one sync. */
export function ga4FollowupDerivedInput(
  derivationId: string,
  pageUrl: string,
  data: NativeSeoMetrics,
  samples: Ga4Sample[],
): SeoDerivedGa4FollowupInput {
  return {
    schema: SEO_DERIVED_INPUT_SCHEMA,
    feed: GA4_FOLLOWUP_FEED,
    derivationId,
    observedAt: data.collectedAt ?? data.observedAt,
    pageUrl,
    samples: sampleInputs(samples),
  };
}

/** The account a GA4 sync's follow-ups read, resolved before the sync's write locks the owner. */
export async function derivationGa4Account(
  actor: SeoActor,
  data: NativeSeoMetrics,
) {
  if (
    !getEnv().SEO_DERIVED_DISPATCH_ENABLED ||
    data.provider !== "ga4" ||
    actor.sokoBotId
  )
    return null;
  return ga4FollowupAccount(actor);
}

/**
 * Queues seo-bot's follow-up reviews of each page of a GA4 sync, one
 * derivation per page on the sync, after the sync's event receipts are
 * stored. A page with fewer than two periods, or whose newest period is from
 * another sync, has none.
 */
export async function queueGa4FollowupDerivations(
  client: Prisma.TransactionClient,
  actor: SeoActor,
  account: Ga4Account | null,
  pages: ReadonlyArray<{ id: string; url: string }>,
  observationId: string,
  data: NativeSeoMetrics,
) {
  if (!account || !getEnv().SEO_DERIVED_DISPATCH_ENABLED) return;
  const series = await loadGa4PageSeries(client, actor, pages, new Date());
  for (const page of pages) {
    const entry = series?.get(page.url);
    if (!entry || entry.samples.length < 2) continue;
    if (entry.observationId !== observationId) continue;
    await queueSeoDerivation(
      client,
      observationId,
      GA4_FOLLOWUP_FEED,
      (id) => ga4FollowupDerivedInput(id, page.url, data, entry.samples),
      page.id,
    );
  }
}

/**
 * seo-bot's stored follow-up reviews of each page, only where they answer
 * the page's periods as Core reads them now. A page without one is read the
 * old way.
 */
export async function loadGa4FollowupDerivations(
  series: ReadonlyMap<string, Ga4PageSeries>,
) {
  const out = new Map<string, SeoDerivedGa4FollowupResult>();
  const entries = [...series.entries()].filter(
    ([, entry]) => entry.samples.length >= 2,
  );
  if (!entries.length) return out;
  const rows = await prisma.projectSeoDerivation.findMany({
    where: {
      state: "derived",
      OR: entries.map(([, entry]) => ({
        observationId: entry.observationId,
        feed: seoDerivationFeedKey(GA4_FOLLOWUP_FEED, entry.pageId),
      })),
    },
    select: { observationId: true, feed: true, input: true, result: true },
  });
  for (const [pageUrl, entry] of entries) {
    const row = rows.find(
      (r) =>
        r.observationId === entry.observationId &&
        r.feed === seoDerivationFeedKey(GA4_FOLLOWUP_FEED, entry.pageId),
    );
    const input = seoDerivedGa4FollowupInputSchema.safeParse(row?.input).data;
    const result = seoDerivedGa4FollowupResultSchema.safeParse(
      row?.result,
    ).data;
    if (
      input &&
      result &&
      result.pageUrl === pageUrl &&
      isDeepStrictEqual(input.samples, sampleInputs(entry.samples))
    )
      out.set(pageUrl, result);
  }
  return out;
}
