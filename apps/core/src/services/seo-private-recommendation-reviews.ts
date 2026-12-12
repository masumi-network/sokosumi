import prisma from "@/lib/db/prisma";
import type { SeoActor, SeoWorkspaceQuery } from "@/schemas/project-seo.schema";
import type { PublicSeoDecision } from "@/schemas/project-seo-action.schema";
import { seoBriefContent } from "@/schemas/seo-audit-brief.schema";
import type { SeoDerivedGa4FollowupResult } from "@/schemas/seo-derived.schema";
import { matchesSeoPeriod, seoOwnerWhere } from "./project-seo-store";
import { currentBrief } from "./seo-audit-brief.service";
import {
  ga4FollowupAccount,
  loadGa4FollowupDerivations,
  loadGa4PageSeries,
  type Ga4Sample as Sample,
} from "./seo-derived-ga4-followup";

type Metric =
  | "engagement_changed"
  | "purchase_rate_changed"
  | "signup_rate_changed";
const DAY = 86_400_000;
const WEEK = 7;
const MIN_SESSIONS = 30;
const MIN_EVENTS = 5;
const RELATIVE_CHANGE = 0.25;
const MIN_SECONDS = 10;
const MIN_EVENTS_PER_HUNDRED = 1;

function rate(sample: Sample, kind: Metric) {
  if (kind === "engagement_changed") return sample.engagement / sample.sessions;
  const count =
    kind === "purchase_rate_changed" ? sample.purchases : sample.signups;
  return count === undefined ? undefined : (100 * count) / sample.sessions;
}

const windowDays = (w: Sample) =>
  (Date.parse(w.to) - Date.parse(w.from)) / DAY + 1;
function comparable(a: Sample, b: Sample) {
  const days = windowDays(a);
  return (
    a.dataset === b.dataset &&
    days === windowDays(b) &&
    (days % WEEK === 0 ||
      new Date(a.from).getUTCDay() === new Date(b.from).getUTCDay())
  );
}
const period = (s: Sample) => ({
  from: s.from,
  to: s.to,
  sessions: s.sessions,
});

/**
 * seo-bot's review of an action on this day: the metric the page's goal
 * measures the decision by, and the range the action's day falls in.
 */
function derivedReview(
  derived: SeoDerivedGa4FollowupResult,
  decisionKind: string,
  goal: string | null | undefined,
  anchor: Date,
  query: SeoWorkspaceQuery,
) {
  const metric = derived.measures.find(
    (m) => m.decisionKind === decisionKind && m.goal === (goal || null),
  )?.metric;
  if (!metric || !derived.timeZone) return;
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: derived.timeZone,
  }).format(anchor);
  const review = derived.metrics
    .find((m) => m.metric === metric)
    ?.ranges.find(
      (r) =>
        (r.fromDay === null || r.fromDay <= day) &&
        (r.toDay === null || day <= r.toDay),
    )?.review;
  if (review && matchesSeoPeriod(new Date(review.observedAt), query))
    return review;
}

/** Pin the baseline to the action's day, then retain the first period of each continuous material change. */
// Legacy: reports from before seo-bot ga4_followup (masumi-network/seo-bot#680). Remove when no shown report predates it.
export function privateMetricEpisode(
  samples: Sample[],
  kind: Metric,
  anchor: Date,
  query: SeoWorkspaceQuery,
) {
  const latest = samples.at(-1);
  if (!latest) return;
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: latest.zone,
  }).format(anchor);
  if (latest.from <= day || latest.sessions < MIN_SESSIONS) return;
  const earlier = samples.findLast((s) => s.to < day && comparable(s, latest));
  if (
    !earlier ||
    earlier.sessions < MIN_SESSIONS ||
    Date.parse(day) - Date.parse(earlier.to) > windowDays(earlier) * DAY
  )
    return;
  const before = rate(earlier, kind);
  if (before === undefined) return;
  const minDelta =
    kind === "engagement_changed" ? MIN_SECONDS : MIN_EVENTS_PER_HUNDRED;
  let episode: Sample | undefined;
  let direction = 0;
  for (const s of samples) {
    if (s.from <= day || !comparable(earlier, s)) continue;
    const after = rate(s, kind);
    if (after === undefined || s.sessions < MIN_SESSIONS) continue;
    const hasEvents =
      kind === "engagement_changed" ||
      Math.max(
        kind === "purchase_rate_changed"
          ? (s.purchases ?? 0)
          : (s.signups ?? 0),
        kind === "purchase_rate_changed"
          ? (earlier.purchases ?? 0)
          : (earlier.signups ?? 0),
      ) >= MIN_EVENTS;
    const delta = after - before;
    const next =
      hasEvents &&
      Math.abs(delta) >= Math.max(minDelta, before * RELATIVE_CHANGE)
        ? Math.sign(delta)
        : 0;
    if (next !== direction) episode = next ? s : undefined;
    direction = next;
  }
  if (
    rate(latest, kind) === undefined ||
    !episode ||
    !matchesSeoPeriod(episode.at, query)
  )
    return;
  return {
    kind,
    before,
    after: rate(episode, kind)!,
    baselineObservationId: earlier.id,
    baselineObservedAt: earlier.at.toISOString(),
    observationId: episode.id,
    observedAt: episode.at.toISOString(),
    beforePeriod: period(earlier),
    afterPeriod: period(episode),
  };
}

export async function loadPrivateRecommendationReviews(
  actor: SeoActor,
  pages: { id: string; url: string }[],
  query: SeoWorkspaceQuery,
) {
  if (actor.sokoBotId || !pages.length || query.channel === "ai_assistant")
    return;
  const cutoff = query.to
    ? new Date(Math.min(Date.now(), Date.parse(query.to + "T23:59:59.999Z")))
    : new Date();
  const series = await loadGa4PageSeries(prisma, actor, pages, cutoff, () =>
    ga4FollowupAccount(actor),
  );
  if (!series) return;
  // A past view keeps Core's own reviews when a later sync exists: seo-bot's
  // ranges read every synced period, and a later one can end an episode the
  // view showed.
  const [brief, later] = await Promise.all([
    currentBrief(actor, prisma),
    query.to
      ? prisma.projectSeoObservation.findFirst({
          where: {
            ...seoOwnerWhere(actor),
            ownerId: actor.userId,
            source: "ga4",
            kind: "metrics",
            pageIds: { hasSome: pages.map((p) => p.id) },
            observedAt: { gt: cutoff },
          },
          select: { id: true },
        })
      : null,
  ]);
  const derived = later ? new Map() : await loadGa4FollowupDerivations(series);
  const goals = seoBriefContent.safeParse(brief?.payload).data?.pages;
  const available = new Map<
    string,
    {
      samples: Sample[];
      goal?: string | null;
      derived?: SeoDerivedGa4FollowupResult;
    }
  >();
  for (const page of pages) {
    const entry = series.get(page.url);
    if (entry && entry.samples.length >= 2)
      available.set(page.url, {
        samples: entry.samples,
        goal: goals?.find((g) => g.pageId === page.id)?.action,
        derived: derived.get(page.url),
      });
  }
  const candidates = new Map<
    string,
    NonNullable<ReturnType<typeof privateMetricEpisode>>
  >();
  return {
    candidates,
    measure(decision: PublicSeoDecision, anchor: Date) {
      const site = available.get(decision.targetUrl);
      if (
        !site ||
        !["content_opportunity", "offer_availability"].includes(decision.kind)
      )
        return;
      if (site.derived)
        return derivedReview(
          site.derived,
          decision.kind,
          site.goal,
          anchor,
          query,
        );
      // Legacy: reports from before seo-bot ga4_followup (masumi-network/seo-bot#680). Remove when no shown report predates it.
      const kind =
        site.goal === "buy"
          ? "purchase_rate_changed"
          : site.goal === "sign up"
            ? "signup_rate_changed"
            : decision.kind === "content_opportunity" &&
                (!site.goal || site.goal === "read")
              ? "engagement_changed"
              : undefined;
      if (kind) return privateMetricEpisode(site.samples, kind, anchor, query);
    },
  };
}
export type PrivateRecommendationReviews = Awaited<
  ReturnType<typeof loadPrivateRecommendationReviews>
>;
