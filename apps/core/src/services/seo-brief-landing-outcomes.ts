import type { Prisma } from "@sokosumi/database";
import { seoCompletionEvent } from "@sokosumi/utils";
import { seoGoogleDataOwnerId } from "@/lib/seo/data-visibility";
import type { SeoActor } from "@/schemas/project-seo.schema";
import type {
  SeoBriefContent,
  SeoBriefFollowUp,
} from "@/schemas/seo-audit-brief.schema";
import {
  privateLandingOutcomeSchema,
  privateLandingSourceSchema,
  type SeoBriefOutcome,
  type SeoGoalInvestigation,
  seoLandingEvents,
} from "@/schemas/seo-landing-outcomes.schema";
import { SEO_RESULT_LIMIT, seoOwnerWhere } from "./project-seo-store";

export const SEO_LANDING_OUTCOMES_KIND = "landing_outcomes";
type Window = SeoBriefOutcome["latest"];
type ObservedWindow = Window & {
  dataset: string;
  zone: string | null;
  collectedAt: Date;
};
export type SalesSignal = { selection: string; count: number };
type Histories = Map<string, Map<string, ObservedWindow>>;
const DAY_MS = 86_400_000;

function propertyDay(at: Date, zone: string | null) {
  if (!zone) return null;
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(at);
  } catch {
    return null;
  }
}
const windowOnly = ({ from, to, count }: Window): Window => ({
  from,
  to,
  count,
});

/** Never compare across GA4 properties, connection revisions, reporting zones or the day work shipped. */
export function landingOutcome(
  event: SeoBriefOutcome["event"],
  history: ObservedWindow[],
  changedAt: string | null,
): SeoBriefOutcome | undefined {
  const newest = history[0];
  if (!newest) return undefined;
  // Rows arrive by collection time. Re-reading an older period must not replace a later measurement.
  const compatible = history.filter((r) => r.dataset === newest.dataset);
  const latest = compatible.reduce((a, b) =>
    b.to > a.to || (a.to === b.to && b.from > a.from) ? b : a,
  );
  const result: SeoBriefOutcome = { event, latest: windowOnly(latest) };
  const day = changedAt && propertyDay(new Date(changedAt), newest.zone);
  if (!day) return result;
  const before = new Map<string, ObservedWindow>(),
    after = new Map<string, ObservedWindow>();
  for (const r of compatible) {
    const collectedDay = propertyDay(r.collectedAt, r.zone);
    if (!collectedDay || r.to >= collectedDay) continue;
    const days = (Date.parse(r.to) - Date.parse(r.from)) / DAY_MS + 1;
    // Whole weeks have the same weekday mix regardless of their start day.
    const key = JSON.stringify([
      days,
      days % 7 ? new Date(r.from).getUTCDay() : null,
    ]);
    if (r.to < day && (!before.has(key) || r.to > before.get(key)!.to))
      before.set(key, r);
    if (r.from > day && (!after.has(key) || r.from < after.get(key)!.from))
      after.set(key, r);
  }
  let shortestGap = Infinity;
  for (const [key, earlier] of before) {
    const later = after.get(key);
    if (!later) continue;
    const gap = Date.parse(later.from) - Date.parse(earlier.to);
    if (gap < shortestGap) {
      result.comparison = {
        before: windowOnly(earlier),
        after: windowOnly(later),
      };
      shortestGap = gap;
    }
  }
  return result;
}

export function landingOutcomesWhere(
  actor: SeoActor,
  pageIds: string[],
): Prisma.ProjectSeoObservationWhereInput {
  return {
    ...seoOwnerWhere(actor),
    ownerId: seoGoogleDataOwnerId(actor),
    visibility: "PRIVATE",
    kind: SEO_LANDING_OUTCOMES_KIND,
    source: "ga4",
    pageIds: { hasSome: pageIds },
  };
}

export async function briefNamedOutcomes(
  actor: SeoActor,
  pages: { id: string; url: string }[],
  goals: SeoBriefContent["pages"],
  // May still be loading: the outcomes query does not depend on it.
  followUpRead: SeoBriefFollowUp[] | Promise<SeoBriefFollowUp[]>,
  client: Prisma.TransactionClient,
) {
  const byUrl = new Map(pages.map((p) => [p.url, p.id]));
  const histories: Histories = new Map();
  const activeSource = new Map<string, string>();
  const currentDataset = new Map<string, string>();
  const controls = new Map<string, SeoGoalInvestigation>();
  const sales = new Map<string, SalesSignal>();
  if (!pages.length)
    return {
      followUps: (await followUpRead).map((follow) => ({
        ...follow,
        outcomes: [],
      })),
      sales,
    };
  // Use the same bounded history as other SEO projections. Older, unseen periods never contribute a zero.
  // In an organization Workspace any member's GA4 reads of the report count; the newest sets each page's source (ADR 0095).
  const [records, followUps] = await Promise.all([
    client.projectSeoObservation.findMany({
      where: landingOutcomesWhere(
        actor,
        pages.map((p) => p.id),
      ),
      orderBy: [{ observedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
      take: SEO_RESULT_LIMIT,
      select: {
        id: true,
        ownerId: true,
        pageIds: true,
        observedAt: true,
        payload: true,
      },
    }),
    followUpRead,
  ]);
  // Each member's newest read of a page names their current Google account for it.
  const memberAccount = new Map<string, string>();
  for (const record of records) {
    const parsed = privateLandingOutcomeSchema.safeParse(record.payload);
    const source = parsed.success
      ? parsed.data
      : privateLandingSourceSchema.safeParse(record.payload).data;
    if (!source) continue;
    // A GA4 property id is global, so members who read one property read the same counts: another member's account
    // does not split its history. A member's own account switch still retires their older reads of the page.
    const sourceKey = source.propertyId;
    const live = new Set(
      record.pageIds.filter((id) => {
        const member = JSON.stringify([record.ownerId, id]);
        if (!memberAccount.has(member))
          memberAccount.set(member, source.accountKey);
        return memberAccount.get(member) === source.accountKey;
      }),
    );
    for (const id of live)
      if (!activeSource.has(id)) activeSource.set(id, sourceKey);
    if (!parsed.success) continue;
    const {
      propertyId,
      from,
      to,
      timeZone: zone,
      verifiedHost,
      rows,
    } = parsed.data;
    const dataset = JSON.stringify([propertyId, verifiedHost, zone]);
    const control = parsed.data.goalInvestigation;
    const urls = new Set(rows.map((row) => row.pageUrl));
    if (control) urls.add(control.pageUrl);
    const readsUrl = (url: string) => live.has(byUrl.get(url) ?? "");
    for (const url of urls)
      if (
        readsUrl(url) &&
        activeSource.get(byUrl.get(url) ?? "") === sourceKey &&
        !currentDataset.has(url)
      )
        currentDataset.set(url, dataset);
    if (
      control &&
      readsUrl(control.pageUrl) &&
      currentDataset.get(control.pageUrl) === dataset
    ) {
      // Members can measure different events on one page, so keep the newest comparison per event.
      const key = JSON.stringify([control.pageUrl, control.event]);
      const prior = controls.get(key);
      if (!prior || prior.after.to < control.after.to)
        controls.set(key, control);
    }
    for (const row of rows) {
      const pageId = byUrl.get(row.pageUrl);
      if (
        !pageId ||
        !live.has(pageId) ||
        currentDataset.get(row.pageUrl) !== dataset
      )
        continue;
      const identity = JSON.stringify([pageId, row.event]);
      const windows =
        histories.get(identity) ?? new Map<string, ObservedWindow>();
      const key = JSON.stringify([dataset, from, to]);
      if (!windows.has(key))
        windows.set(key, {
          dataset,
          zone,
          from,
          to,
          count: row.count,
          collectedAt: record.observedAt,
        });
      histories.set(identity, windows);
    }
  }
  const enriched = followUps.map((follow) => {
    const expected = seoCompletionEvent(
      goals.find((g) => g.pageId === follow.pageId),
    );
    const page = pages.find((p) => p.id === follow.pageId);
    let latestClosedGoal: SeoBriefFollowUp["latestClosedGoal"];
    const outcomes = [
      ...new Set<string>([
        ...seoLandingEvents,
        ...(expected ? [expected] : []),
      ]),
    ].flatMap((event) => {
      const windows = [
        ...(histories.get(JSON.stringify([follow.pageId, event]))?.values() ??
          []),
      ];
      const outcome = landingOutcome(event, windows, follow.changedAt);
      if (!outcome) return [];
      if (expected === event) {
        for (const window of windows) {
          if (
            !page ||
            window.dataset !== currentDataset.get(page.url) ||
            !window.zone
          )
            continue;
          const day = propertyDay(window.collectedAt, window.zone);
          if (
            day &&
            window.to < day &&
            (!latestClosedGoal ||
              window.to > latestClosedGoal.to ||
              (window.to === latestClosedGoal.to &&
                window.from > latestClosedGoal.from))
          )
            latestClosedGoal = {
              ...windowOnly(window),
              event,
              timeZone: window.zone,
            };
        }
        const { from, to, count } = outcome.latest;
        const first = windows[0]!;
        const measured = windows.find(
          (row) =>
            row.dataset === first.dataset && row.from === from && row.to === to,
        );
        const collectedDay =
          measured && propertyDay(measured.collectedAt, measured.zone);
        if (collectedDay && to < collectedDay)
          sales.set(follow.pageId, {
            selection: JSON.stringify([event, first.dataset, from, to]),
            count,
          });
      }
      return [outcome];
    });
    const control = page && controls.get(JSON.stringify([page.url, expected]));
    return {
      ...follow,
      outcomes,
      ...(latestClosedGoal && { latestClosedGoal }),
      ...(control &&
        control.event === expected && { goalInvestigation: control }),
    };
  });
  return { followUps: enriched, sales };
}
