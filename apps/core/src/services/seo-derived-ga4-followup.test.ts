/**
 * Core's side of seo-bot's GA4 follow-up feed. The fixture is seo-bot's
 * test/fixtures/derived-ga4-followup.json (masumi-network/seo-bot#680).
 */
import type { Prisma } from "@sokosumi/database";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getEnv } from "@/config/env";
import type { SeoActor } from "@/schemas/project-seo.schema";
import type { PublicSeoDecision } from "@/schemas/project-seo-action.schema";
import type { NativeSeoMetrics } from "@/schemas/project-seo-native-metrics.schema";
import {
  seoDerivedGa4FollowupResultSchema,
  seoDerivedInputSchema,
} from "@/schemas/seo-derived.schema";
import fixture from "@/test-fixtures/seo-derived-ga4-followup.json";
import { connectionVersion } from "./seo-connections.service";

const mocks = vi.hoisted(() => ({
  later: vi.fn(),
  derivations: vi.fn(),
  series: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    projectSeoObservation: { findFirst: mocks.later },
    projectSeoDerivation: { findMany: mocks.derivations },
  },
}));
vi.mock("./seo-audit-brief.service", () => ({
  currentBrief: vi.fn(async () => null),
}));
vi.mock("./seo-derived-ga4-followup", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./seo-derived-ga4-followup")>()),
  loadGa4PageSeries: mocks.series,
}));

const {
  derivationGa4Account,
  ga4FollowupDerivedInput,
  queueGa4FollowupDerivations,
} = await import("./seo-derived-ga4-followup");
const { loadPrivateRecommendationReviews, privateMetricEpisode } = await import(
  "./seo-private-recommendation-reviews"
);

const env = getEnv();
const previous = env.SEO_DERIVED_DISPATCH_ENABLED;
beforeEach(() => {
  env.SEO_DERIVED_DISPATCH_ENABLED = true;
  mocks.later.mockReset().mockResolvedValue(null);
  mocks.derivations.mockReset();
  mocks.series.mockReset();
});
afterEach(() => {
  env.SEO_DERIVED_DISPATCH_ENABLED = previous;
});

const pageUrl = fixture.input.pageUrl;
const page = { id: "kettle", url: pageUrl };
const samples = fixture.input.samples.map((s) => ({
  id: s.observationId,
  at: new Date(s.observedAt),
  from: s.from,
  to: s.to,
  zone: s.timeZone,
  dataset: s.dataset,
  sessions: s.sessions,
  engagement: s.engagementSeconds,
  purchases: s.purchases,
  signups: s.signups,
}));
const newest = samples.at(-1)!.id;
const sync = {
  provider: "ga4",
  observedAt: fixture.input.observedAt,
} as NativeSeoMetrics;
const actor: SeoActor = {
  owner: { kind: "project", id: "project" },
  workspaceId: "workspace",
  userId: "owner",
  organizationId: null,
};
const result = seoDerivedGa4FollowupResultSchema.parse(fixture.result);
const engagement = result.metrics.find(
  (m) => m.metric === "engagement_changed",
)!;
/** Noon on the first day of the range, in the account's zone. */
const anchorOf = (fromDay: string) => new Date(`${fromDay}T11:00:00Z`);
const decision = (kind: string) =>
  ({ kind, targetUrl: pageUrl }) as PublicSeoDecision;
/** seo-bot's stored result, with every review's `after` marked so a read shows which side answered. */
const marked = {
  ...result,
  metrics: result.metrics.map((m) => ({
    ...m,
    ranges: m.ranges.map((r) => ({
      ...r,
      ...(r.review && { review: { ...r.review, after: -1 } }),
    })),
  })),
};
function stored(input: unknown = fixture.input) {
  mocks.series.mockResolvedValue(
    new Map([[pageUrl, { pageId: page.id, observationId: newest, samples }]]),
  );
  mocks.derivations.mockResolvedValue([
    {
      observationId: newest,
      feed: `ga4_followup:${page.id}`,
      input,
      result: marked,
    },
  ]);
}
const reviewOn = async (day: string, query = {}) =>
  (await loadPrivateRecommendationReviews(actor, [page], query))?.measure(
    decision("content_opportunity"),
    anchorOf(day),
  );

describe("GA4 follow-up derivation", () => {
  it("sends seo-bot's fixture input: the page's periods as the reviews compare them", () => {
    const input = ga4FollowupDerivedInput(
      fixture.input.derivationId,
      pageUrl,
      sync,
      samples,
    );
    expect(input).toEqual(fixture.input);
    expect(seoDerivedInputSchema.parse(input)).toEqual(fixture.input);
  });

  it("stores what Core's own rules find for each range", () => {
    for (const metric of result.metrics)
      for (const range of metric.ranges)
        if (range.review && range.fromDay)
          expect(
            privateMetricEpisode(
              samples,
              metric.metric,
              anchorOf(range.fromDay),
              {},
            ),
          ).toEqual(range.review);
  });

  it("shows the stored review of the range the action's day falls in", async () => {
    stored();
    const range = engagement.ranges.find((r) => r.review)!;
    expect(await reviewOn(range.fromDay!)).toMatchObject({
      kind: "engagement_changed",
      after: -1,
    });
    // An offer with no goal has no measure, on both sides.
    expect(
      (await loadPrivateRecommendationReviews(actor, [page], {}))?.measure(
        decision("offer_availability"),
        anchorOf(range.fromDay!),
      ),
    ).toBeUndefined();
  });

  it("reads the old way where the stored input is not the page's periods now", async () => {
    const range = engagement.ranges.find((r) => r.review)!;
    stored({ ...fixture.input, samples: fixture.input.samples.slice(1) });
    expect(await reviewOn(range.fromDay!)).toEqual(range.review);
  });

  it("shows seo-bot's review in a past view after a later sync, from the derivation of the view's own newest sync", async () => {
    const range = engagement.ranges.find((r) => r.review)!;
    stored();
    // A GA4 sync after the view's last day.
    mocks.later.mockResolvedValue({ id: "later" });
    expect(await reviewOn(range.fromDay!, { to: "2026-12-08" })).toMatchObject({
      kind: "engagement_changed",
      after: -1,
    });
    expect(mocks.derivations).toHaveBeenCalledWith({
      where: expect.objectContaining({
        OR: [{ observationId: newest, feed: `ga4_followup:${page.id}` }],
      }),
      select: expect.any(Object),
    });
  });

  const metricRow = (
    id: string,
    synced: (typeof page)[],
    from: string,
    to: string,
    at: string,
    {
      ownerId = "owner",
      revision = "revision",
      propertyId = "properties/42",
    } = {},
  ) => ({
    id,
    ownerId,
    kind: "metrics",
    observedAt: new Date(at),
    pageIds: synced.map((p) => p.id),
    payload: {
      provider: "ga4",
      propertyId,
      pageUrls: synced.map((p) => p.url),
      channel: "organic",
      from,
      to,
      timeZone: "UTC",
      observedAt: at,
      coverage: "complete",
      notes: [],
      metrics: [],
      landingEngagementEvidence: {
        connectionVersion: connectionVersion({
          composioAccountId: "account",
          entityId: "entity",
          connectionRevision: revision,
        } as Parameters<typeof connectionVersion>[0]),
      },
      landingPages: {
        channel: "organic",
        verifiedHost: "shop.example",
        timeZone: "UTC",
        rows: synced.map((p) => ({
          pageUrl: p.url,
          sessions: 10,
          engagementSeconds: 100,
          views: 20,
          keyEvents: 0,
        })),
      },
    },
  });
  type Where = {
    kind?: string;
    id?: { in: string[] };
    pageIds?: { has?: string; hasSome?: string[] };
  };
  /** A transaction client over `rows`, newest first, filtering as Prisma would by kind, id and pages. */
  const clientOf = (rows: ReturnType<typeof metricRow>[]) =>
    ({
      projectSeoObservation: {
        findMany: vi.fn(
          async ({ where, take }: { where: Where; take?: number }) =>
            rows
              .filter(
                (row) =>
                  row.kind === where.kind &&
                  (!where.id || where.id.in.includes(row.id)) &&
                  (!where.pageIds?.has ||
                    row.pageIds.includes(where.pageIds.has)) &&
                  (!where.pageIds?.hasSome ||
                    row.pageIds.some((id) =>
                      where.pageIds?.hasSome?.includes(id),
                    )),
              )
              .slice(0, take),
        ),
      },
    }) as never;

  it("reads a page's periods from its own newest syncs, whichever pages are read with it", async () => {
    const { loadGa4PageSeries } = await vi.importActual<
      typeof import("./seo-derived-ga4-followup")
    >("./seo-derived-ga4-followup");
    const busy = { id: "busy", url: "https://shop.example/busy" };
    // Newest first: a hundred syncs of the busy page follow the kettle's two.
    const rows = [
      ...Array.from({ length: 100 }, (_, index) =>
        metricRow(
          `busy-${index}`,
          [busy],
          "2026-11-16",
          "2026-11-22",
          new Date(Date.UTC(2026, 10, 25, 12, 100 - index)).toISOString(),
        ),
      ),
      metricRow(
        "week-2",
        [page],
        "2026-11-09",
        "2026-11-15",
        "2026-11-17T12:00:00.000Z",
      ),
      metricRow(
        "week-1",
        [page],
        "2026-11-02",
        "2026-11-08",
        "2026-11-10T12:00:00.000Z",
      ),
    ];
    const client = clientOf(rows);
    const periodsOf = async (pages: (typeof page)[]) =>
      (
        await loadGa4PageSeries(
          client,
          actor,
          pages,
          new Date("2026-12-01T00:00:00.000Z"),
        )
      )
        ?.get(pageUrl)
        ?.samples.map((sample) => sample.id);

    expect(await periodsOf([page])).toEqual(["week-1", "week-2"]);
    expect(await periodsOf([page, busy])).toEqual(["week-1", "week-2"]);
  });

  it("reads every member's syncs of the report's property, and a member's account switch retires only their reads", async () => {
    const { loadGa4PageSeries } = await vi.importActual<
      typeof import("./seo-derived-ga4-followup")
    >("./seo-derived-ga4-followup");
    const member: SeoActor = {
      ...actor,
      organizationId: "org",
      userId: "viewer",
    };
    const periods = async (rows: ReturnType<typeof metricRow>[]) => {
      const client = clientOf(rows) as {
        projectSeoObservation: { findMany: ReturnType<typeof vi.fn> };
      };
      const series = await loadGa4PageSeries(
        client as never,
        member,
        [page],
        new Date("2026-12-01T00:00:00.000Z"),
      );
      // Every read covers each member's rows, as the report's other Google data does (ADR 0095).
      for (const [{ where }] of client.projectSeoObservation.findMany.mock
        .calls)
        expect(where.ownerId).toEqual({ not: null });
      return series?.get(pageUrl)?.samples.map((sample) => sample.id);
    };
    const week = (n: number) => {
      const from = new Date(Date.UTC(2026, 10, 2 + 7 * (n - 1)));
      const to = new Date(from.getTime() + 6 * 86_400_000);
      const at = new Date(to.getTime() + 2 * 86_400_000 + 12 * 3_600_000);
      return [
        from.toISOString().slice(0, 10),
        to.toISOString().slice(0, 10),
        at.toISOString(),
      ] as const;
    };

    // The viewer has no GA4 sync of their own: two teammates' syncs of one property make one series.
    expect(
      await periods([
        metricRow("b-3", [page], ...week(3), { ownerId: "b" }),
        metricRow("a-2", [page], ...week(2), {
          ownerId: "a",
          revision: "a-account",
        }),
        metricRow("b-1", [page], ...week(1), { ownerId: "b" }),
      ]),
    ).toEqual(["b-1", "a-2", "b-3"]);
    // Member b switched accounts after week 2: their older read is retired, and a's earlier read still counts.
    expect(
      await periods([
        metricRow("b-3", [page], ...week(3), {
          ownerId: "b",
          revision: "new",
        }),
        metricRow("b-2", [page], ...week(2), { ownerId: "b" }),
        metricRow("a-1", [page], ...week(1), { ownerId: "a" }),
      ]),
    ).toEqual(["a-1", "b-3"]);
    // b's retired read of another property does not end the history before a's read of this one.
    expect(
      await periods([
        metricRow("b-3", [page], ...week(3), {
          ownerId: "b",
          revision: "new",
        }),
        metricRow("b-2", [page], ...week(2), {
          ownerId: "b",
          propertyId: "properties/99",
        }),
        metricRow("a-1", [page], ...week(1), { ownerId: "a" }),
      ]),
    ).toEqual(["a-1", "b-3"]);
  });

  it("queues nothing while the dispatch is off, and reviews come from Core's rules", async () => {
    env.SEO_DERIVED_DISPATCH_ENABLED = false;
    expect(await derivationGa4Account(actor, sync)).toBeNull();
    const create = vi.fn();
    const client = {
      projectSeoObservation: { findMany: vi.fn(async () => []) },
      projectSeoDerivation: { create, findUnique: vi.fn() },
    } as unknown as Prisma.TransactionClient;
    // The account a sync would resolve while on still queues nothing.
    await queueGa4FollowupDerivations(
      client,
      actor,
      {} as Parameters<typeof queueGa4FollowupDerivations>[2],
      [page],
      newest,
      sync,
    );
    expect(create).not.toHaveBeenCalled();
    mocks.series.mockResolvedValue(
      new Map([[pageUrl, { pageId: page.id, observationId: newest, samples }]]),
    );
    mocks.derivations.mockResolvedValue([]);
    const range = engagement.ranges.find((r) => r.review)!;
    expect(await reviewOn(range.fromDay!)).toEqual(range.review);
  });
});
