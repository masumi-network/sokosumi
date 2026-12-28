import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  parsePublicSeoArtifact,
  seoRowReport,
} from "@/helpers/project-seo-report";
import {
  SEO_RANK_HISTORY_POINTS,
  SEO_SERP_SERIES_MAX,
} from "@/schemas/project-seo-rankings.schema";
import {
  focusedRankingsReport,
  SEO_TEST_PAGE,
  SEO_TEST_SECOND_PAGE,
  serpRead,
} from "@/test-fixtures/project-seo";

import { projectSeoProjection } from "./project-seo-projection";
import { seoRankPoints } from "./project-seo-rank-points";
import {
  SEO_RANK_HISTORY_OBSERVATIONS,
  withSeoRankings,
} from "./project-seo-rankings";

type Input = Parameters<typeof projectSeoProjection>[0];
type Read = {
  position: number | null;
  status?: string;
  device?: string;
  checked?: number | null;
};

const at = (day: number) =>
  new Date(Date.UTC(2026, 9, 1 + day, 9)).toISOString();

/** A rankings result of one day: each read is a keyword row of the first test page. */
function result(day: number, reads: Read[], extra: object = {}) {
  const base = focusedRankingsReport();
  const raw = {
    ...base,
    observedAt: at(day),
    scope: { ...base.scope, devices: ["mobile", "desktop"] },
    keywords: reads.map((read) => ({
      ...base.keywords[0],
      device: read.device ?? "desktop",
      ...(read.checked === undefined ? {} : { checkedResults: read.checked }),
      position: read.position,
      positionStatus:
        read.status ?? (read.position === null ? "not_in_range" : "ranked"),
      observedAt: at(day),
    })),
    serps: [],
    ...extra,
  };
  return parsePublicSeoArtifact(raw);
}

function input(pageUrls = [SEO_TEST_PAGE]): Input {
  const now = new Date(at(0)),
    projectId = randomUUID();
  const pages = pageUrls.map((url) => ({
    id: randomUUID(),
    projectId,
    auditId: null,
    url,
    label: "",
    relationship: "primary",
    relatedToPageId: null,
    createdAt: now,
    updatedAt: now,
  }));
  const pageIds = pages.slice(0, 1).map((page) => page.id);
  return {
    project: {
      id: projectId,
      websiteUrl: SEO_TEST_PAGE,
      closingAt: null,
      closedAt: null,
    },
    scope: { id: null, name: "All", version: 0, pageIds, pages: [pages[0]] },
    query: {},
    pages,
    scopes: [],
    observations: [],
    historyLimited: false,
    evidenceLimited: false,
    keywords: [],
    competitors: [],
    analyses: [],
    actionTasks: [],
    tasks: [],
    privateMetricsAllowed: false,
  };
}

function observation(
  base: Input,
  payload: ReturnType<typeof result>,
): Input["observations"][number] {
  return {
    id: randomUUID(),
    projectId: base.project.id,
    auditId: null,
    kind: payload.kind,
    source: "seo_coworker",
    sourceKey: randomUUID(),
    sourceTaskId: null,
    sourceFileId: null,
    ownerId: null,
    visibility: "PRIVATE",
    pageIds: base.scope.pageIds,
    scopeVersion: 0,
    artifactHash: "hash",
    payload,
    observedAt: new Date(payload.observedAt),
    createdAt: new Date(payload.observedAt),
    checkSummary: null,
    needsAuditRecheck: false,
  };
}

/** The workspace and its history, from results newest first as the service loads them. */
function workspaceOf(
  results: ReturnType<typeof result>[],
  base = input(),
  history = results,
) {
  const rows = results.map((payload) => observation(base, payload));
  const historyRows =
    history === results
      ? rows
      : history.map((payload) => observation(base, payload));
  return withSeoRankings(
    projectSeoProjection({ ...base, observations: rows }),
    historyRows,
    // The points the import stores for these results.
    historyRows.flatMap((row, index) => seoRankPoints(row.id, history[index])),
  );
}

describe("keyword position history", () => {
  it("keeps every paid read oldest first, a read outside the checked results included", () => {
    // Each read has its own depth: the chart says "not in the top N" from it.
    const workspace = workspaceOf([
      result(3, [{ position: 3, checked: 20 }]),
      result(2, [{ position: null, checked: 100 }]),
      result(1, [{ position: 5, checked: null }]),
    ]);
    expect(workspace.keywords).toHaveLength(1);
    expect(
      workspace.keywords[0].positionHistory?.map((point) => [
        point.observedAt,
        point.position,
        point.positionStatus,
        point.checkedResults,
      ]),
    ).toEqual([
      [at(1), 5, "ranked", null],
      [at(2), null, "not_in_range", 100],
      [at(3), 3, "ranked", 20],
    ]);
  });

  it("keeps one series per device and per Market", () => {
    const workspace = workspaceOf([
      result(2, [{ position: 4 }, { position: 9, device: "mobile" }]),
      result(1, [{ position: 6 }], {
        scope: { ...focusedRankingsReport().scope, countryCode: "DE" },
      }),
      result(0, [{ position: 7 }]),
    ]);
    const series = Object.fromEntries(
      workspace.keywords.map((row) => [
        `${row.device}:${row.countryCode}`,
        row.positionHistory?.map((point) => point.position),
      ]),
    );
    expect(series).toEqual({
      "desktop:US": [7, 4],
      "mobile:US": [9],
      "desktop:DE": [6],
    });
  });

  it("reads history beyond the workspace load, and only for the selected page", () => {
    const newest = result(5, [{ position: 2 }]);
    const older = Array.from({ length: 4 }, (_, day) =>
      result(day, [{ position: 10 - day }]),
    ).reverse();
    const base = input([SEO_TEST_PAGE, SEO_TEST_SECOND_PAGE]);
    const otherPage = {
      ...result(4, [{ position: 1 }]),
      keywords: [
        {
          ...result(4, [{ position: 1 }]).keywords[0],
          pageUrl: SEO_TEST_SECOND_PAGE,
        },
      ],
    };
    // The workspace load holds the newest result only.
    const workspace = workspaceOf([newest], base, [
      newest,
      otherPage,
      ...older,
    ]);
    expect(
      workspace.keywords[0].positionHistory?.map((point) => point.position),
    ).toEqual([10, 9, 8, 7, 2]);
  });

  it("reads the history of results imported before the import stored rank points", () => {
    const results = [
      result(3, [{ position: 3 }]),
      result(2, [{ position: 6 }]),
      result(1, [{ position: 9 }]),
    ];
    const base = input();
    const rows = results.map((payload) => observation(base, payload));
    // Only the newest result has stored points.
    const workspace = withSeoRankings(
      projectSeoProjection({ ...base, observations: rows }),
      rows,
      seoRankPoints(rows[0].id, results[0]),
    );
    expect(
      workspace.keywords[0].positionHistory?.map((point) => [
        point.observationId,
        point.position,
      ]),
    ).toEqual([
      [rows[2].id, 9],
      [rows[1].id, 6],
      [rows[0].id, 3],
    ]);
    expect(workspace.keywords[0].positionHistoryCut).toBe(false);
  });

  it("says that older reads can be missing when a full load holds results without stored points", () => {
    const own = [3, 2, 1].map((day) => result(day, [{ position: day }]));
    // Results of another page fill the rest of the load.
    const filler = Array.from(
      { length: SEO_RANK_HISTORY_OBSERVATIONS - own.length },
      (_, day) => {
        const payload = result(day + 10, [{ position: 1 }]);
        return {
          ...payload,
          keywords: [{ ...payload.keywords[0], pageUrl: SEO_TEST_SECOND_PAGE }],
        };
      },
    );
    const base = input();
    const ownRows = own.map((payload) => observation(base, payload));
    const rows = [
      ...filler.map((payload) => observation(base, payload)),
      ...ownRows,
    ];
    const cut = (points: ReturnType<typeof seoRankPoints>) =>
      withSeoRankings(
        projectSeoProjection({ ...base, observations: ownRows }),
        rows,
        points,
      ).keywords[0].positionHistoryCut;
    // Older results of the period can be outside the load, and only the table holds their reads.
    expect(cut([])).toBe(true);
    const stored = (index: number[]) =>
      index.flatMap((at) =>
        seoRankPoints(rows[at].id, [...filler, ...own][at]),
      );
    const all = rows.map((_, index) => index);
    // Every loaded result has its stored points: they say themselves whether older reads exist.
    expect(cut(stored(all))).toBe(false);
    // Only this keyword's results have stored points: older results of the period can still have none.
    expect(cut(stored(all.slice(filler.length)))).toBe(true);
  });

  it("keeps the newest points when the reads pass the limit", () => {
    const results = Array.from(
      { length: SEO_RANK_HISTORY_POINTS + 5 },
      (_, day) => result(day, [{ position: (day % 50) + 1 }]),
    ).reverse();
    const history = workspaceOf(results).keywords[0].positionHistory ?? [];
    expect(history).toHaveLength(SEO_RANK_HISTORY_POINTS);
    expect(history.at(0)?.observedAt).toBe(at(5));
    expect(history.at(-1)?.observedAt).toBe(at(SEO_RANK_HISTORY_POINTS + 4));
    expect(workspaceOf(results).keywords[0].positionHistoryCut).toBe(true);
  });

  it("says that older reads are missing only when a limit left some out", () => {
    const full = Array.from({ length: SEO_RANK_HISTORY_POINTS }, (_, day) =>
      result(day, [{ position: 4 }]),
    ).reverse();
    expect(workspaceOf(full).keywords[0].positionHistoryCut).toBe(false);
  });

  it("takes the Report the workspace load parsed, and leaves out one it could not read", () => {
    const base = input();
    const results = [
      result(2, [{ position: 3 }]),
      result(1, [{ position: 5 }]),
    ];
    const rows = results.map((payload) => observation(base, payload));
    const workspace = projectSeoProjection({ ...base, observations: rows });
    const history = (sources: Parameters<typeof withSeoRankings>[1]) =>
      withSeoRankings(workspace, sources).keywords[0]?.positionHistory;
    const expected = history(rows);
    expect(expected).toHaveLength(2);
    // A payload no reader can parse proves the history read the parsed Report.
    expect(
      history(
        rows.map((row) => ({ ...row, payload: {}, report: seoRowReport(row) })),
      ),
    ).toEqual(expected);
    expect(history([rows[0], { ...rows[1], report: null }])).toHaveLength(1);
  });
});

describe("SERP feature history", () => {
  const serps = (day: number, rows: Record<string, unknown>[]) => ({
    serps: rows.map((row) => serpRead({ observedAt: at(day), ...row })),
  });

  it("keeps one series per keyword, device and Market, oldest first, with not-checked and suspect reads as they are", () => {
    const { serpHistory } = workspaceOf([
      result(
        2,
        [{ position: 3 }],
        serps(2, [
          { keyword: "Example", aiOverview: null },
          // A suspect read carries no SERP data (seo-bot serpEntry).
          {
            device: "mobile",
            suspect: true,
            itemTypes: [],
            aiOverview: null,
            featured: null,
            paaOwned: false,
            top: [],
          },
        ]),
      ),
      result(1, [{ position: 5 }], serps(1, [{}])),
    ]);
    expect(
      serpHistory?.map((entry) => [
        entry.keyword,
        entry.device,
        entry.points.map((point) => [
          point.observedAt,
          point.aiOverview?.pageCited ?? null,
          point.suspect,
        ]),
      ]),
    ).toEqual([
      [
        "example",
        "desktop",
        [
          [at(1), true, false],
          [at(2), null, false],
        ],
      ],
      ["example", "mobile", [[at(2), null, true]]],
    ]);
  });

  it("lists the pages of a series once and names the pages of each check by index", () => {
    const check = (day: number, pageUrls: string[]) => ({
      ...result(day, [{ position: 2 }], serps(day, [{}])),
      pageUrls,
    });
    const { serpHistory } = workspaceOf([
      check(2, [SEO_TEST_SECOND_PAGE, SEO_TEST_PAGE]),
      check(1, [`${SEO_TEST_PAGE}#top`]),
    ]);
    expect(serpHistory?.[0].pageUrls).toEqual([
      SEO_TEST_PAGE,
      SEO_TEST_SECOND_PAGE,
    ]);
    expect(serpHistory?.[0].points.map((point) => point.pages)).toEqual([
      [0],
      [1, 0],
    ]);
  });

  it("has no series for results from before SERP reads", () => {
    const old = result(1, [{ position: 5 }]);
    delete old.serps;
    expect(workspaceOf([old]).serpHistory).toEqual([]);
  });

  it("keeps the series with the newest reads when they pass the cap", () => {
    const many = (day: number, from: number, count: number) =>
      serps(
        day,
        Array.from({ length: count }, (_, index) => ({
          keyword: `keyword ${from + index}`,
        })),
      );
    const { serpHistory } = workspaceOf([
      result(2, [{ position: 1 }], many(2, 0, 10)),
      result(1, [{ position: 1 }], many(1, 10, SEO_SERP_SERIES_MAX)),
    ]);
    expect(serpHistory).toHaveLength(SEO_SERP_SERIES_MAX);
    expect(serpHistory?.slice(0, 10).map((entry) => entry.keyword)).toEqual(
      Array.from({ length: 10 }, (_, index) => `keyword ${index}`),
    );
  });
});

describe("share of voice in the workspace", () => {
  it("counts the selected pages' host as the site and only confirmed competitors as rivals", () => {
    const base = input();
    const confirmed = (url: string, isConfirmed: boolean) => ({
      id: randomUUID(),
      projectId: base.project.id,
      auditId: null,
      url,
      confirmed: isConfirmed,
      version: 1,
      updatedAt: new Date(at(0)),
    });
    const { shareOfVoice } = workspaceOf(
      [
        result(1, [{ position: 2 }], {
          serps: [
            serpRead({
              observedAt: at(1),
              top: [
                { rank: 1, domain: "rival.test" },
                { rank: 2, domain: "www.example.test" },
                { rank: 3, domain: "unconfirmed.test" },
              ],
            }),
          ],
        }),
      ],
      {
        ...base,
        competitors: [
          confirmed("https://rival.test/page", true),
          confirmed("https://unconfirmed.test/page", false),
        ],
      },
    );
    const week = shareOfVoice?.weeks[0];
    expect(shareOfVoice?.ctrSource).toBe("awr-2026-07");
    expect(week?.site).toBeGreaterThan(0);
    expect(week?.competitors.map((row) => row.domain)).toEqual(["rival.test"]);
    expect(week?.others).toBeGreaterThan(0);
  });

  it("includes verified and tracked productCompetitors in shareOfVoice without requiring manual SEO tracking", () => {
    const base = input();
    const serpPayload = result(1, [{ position: 2 }], {
      serps: [
        serpRead({
          observedAt: at(1),
          top: [
            { rank: 1, domain: "getjuicy.app" },
            { rank: 2, domain: "www.example.test" },
            { rank: 3, domain: "ignored-blog.test" },
          ],
        }),
      ],
    });
    const projected = workspaceOf([serpPayload], { ...base, competitors: [] });
    const { shareOfVoice } = withSeoRankings(
      {
        ...projected,
        productCompetitors: [
          {
            id: "audit:getjuicy.app",
            name: "Juicy",
            host: "getjuicy.app",
            websiteUrl: "https://getjuicy.app/",
            pricingUrl: null,
            source: "audit",
            priceModel: "freemium",
            priceQuote: null,
            estimatedMonthlyVisits: 500,
            keywordCount: 40,
            trackedCompetitorId: null,
            auditStatus: "product",
          },
          {
            id: "audit:ignored-blog.test",
            name: "Blog",
            host: "ignored-blog.test",
            websiteUrl: "https://ignored-blog.test/",
            pricingUrl: null,
            source: "both",
            priceModel: "free",
            priceQuote: null,
            estimatedMonthlyVisits: null,
            keywordCount: null,
            trackedCompetitorId: "tracked-blog",
            auditStatus: "not_product",
          },
        ],
      },
      [observation(base, serpPayload)],
    );
    const week = shareOfVoice?.weeks[0];
    expect(week?.competitors.map((row) => row.domain)).toEqual([
      "getjuicy.app",
    ]);
    expect(week?.competitors[0]?.share).toBeGreaterThan(0);
  });

  it("is null without SERP reads", () => {
    expect(workspaceOf([result(1, [{ position: 2 }])]).shareOfVoice).toBeNull();
  });
});
