import { randomUUID } from "node:crypto";
import type { Prisma, ProjectSeoObservation } from "@sokosumi/database";
import { describe, expect, it, vi } from "vitest";
import { withoutApprovedSearchConsole } from "@/helpers/project-seo-public-report";
import { parsePublicSeoArtifact } from "@/helpers/project-seo-report";
import type { SeoActor } from "@/schemas/project-seo.schema";
import { projectSeoWorkspaceSchema } from "@/schemas/project-seo.schema";
import {
  legacyReport,
  SEO_TEST_PAGE,
  SEO_TEST_SECOND_PAGE,
  siteStrategyReport,
} from "@/test-fixtures/project-seo";
import { indexAuditFindings } from "./project-seo-index-projection";
import {
  loadSiteIndexLinkRows,
  readSiteSearchConsole,
  resolveSiteIndexAction,
  SITE_SEARCH_CONSOLE_KIND,
  sameSiteIndexLink,
  siteSearchConsole,
} from "./seo-site-search-console";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/prisma", () => ({
  default: { projectSeoObservation: { findMany } },
}));

const PROPERTY = "sc-domain:example.test";
const LEFT_OUT = "https://example.test/left-out";
const ACCESS = {
  propertyId: PROPERTY,
  connectionVersion: "a".repeat(64),
  includePropertyTotals: true as const,
  includePageDiscovery: true as const,
};
const PAGES = [SEO_TEST_PAGE, SEO_TEST_SECOND_PAGE];
const ACTION_ID = "index-coverage:sitemapNotIndexed";
const indexCoverage = {
  property: PROPERTY,
  batch: 0,
  batches: 1,
  total: 2,
  counts: { "Crawled - currently not indexed": 1, "Submitted and indexed": 1 },
  rows: [
    {
      url: LEFT_OUT,
      verdict: "NEUTRAL",
      coverageState: "Crawled - currently not indexed",
      lastCrawlTime: "2026-12-01T10:00:00Z",
      googleCanonical: null,
      userCanonical: null,
      indexingState: "INDEXING_ALLOWED",
      robotsTxtState: "ALLOWED",
      pageFetchState: "SUCCESSFUL",
      status: "issue",
    },
  ],
  coverage: [],
  action: {
    id: ACTION_ID,
    scope: "site",
    code: "sitemapNotIndexed",
    title: "Sitemap pages Google has not indexed",
    action: "Get these sitemap pages indexed by Google",
    severity: "major",
    effort: "medium",
    expectedEffect: "The pages the sitemap lists can appear in Google search.",
    why: "Google has not indexed 1 sitemap page.",
    steps: ["Link each page from an indexed page."],
    urls: [
      {
        url: LEFT_OUT,
        coverageState: "Crawled - currently not indexed",
        lastCrawlTime: "2026-12-01T10:00:00Z",
      },
    ],
  },
};
const refreshQueue = {
  before: { first: "2026-09-01", last: "2026-09-28" },
  after: { first: "2026-10-01", last: "2026-10-28" },
  yearBefore: { first: "2025-09-01", last: "2025-09-28" },
  yearAfter: { first: "2025-10-01", last: "2025-10-28" },
  rows: [
    {
      url: SEO_TEST_PAGE,
      clicks: { before: 40, after: 20, yearBefore: 30, yearAfter: 31 },
      impressions: { before: 900, after: 500 },
      position: { before: 4.2, after: 4.4 },
      cause: "fewer impressions",
      explanations: ["Fewer searches for the page's queries."],
      step: "Refresh the page.",
    },
  ],
  coverage: [],
};
const cannibalization = {
  period: { first: "2026-10-01", last: "2026-10-28" },
  queries: [
    {
      query: "example",
      impressions: 200,
      pages: [
        { url: SEO_TEST_PAGE, clicks: 5, impressions: 120, share: 0.6 },
        { url: SEO_TEST_SECOND_PAGE, clicks: 2, impressions: 80, share: 0.4 },
      ],
    },
  ],
  coverage: [],
};
const siteReport = (extra: Record<string, unknown> = {}) => ({
  ...siteStrategyReport(),
  indexCoverage,
  refreshQueue,
  cannibalization,
  ...extra,
});

describe("site Search Console sections", () => {
  it("keeps them out of the public report and reads them only for the approved property", () => {
    const raw = siteReport();
    const payload = parsePublicSeoArtifact(withoutApprovedSearchConsole(raw));
    expect(JSON.stringify(payload)).not.toContain(LEFT_OUT);
    expect(JSON.stringify(payload)).not.toContain("fewer impressions");
    expect(readSiteSearchConsole(raw, ACCESS, PAGES)).toEqual({
      indexCoverage,
      refreshQueue,
      cannibalization,
    });
    expect(readSiteSearchConsole(raw, undefined, PAGES)).toBeUndefined();
    expect(
      readSiteSearchConsole(legacyReport(), ACCESS, PAGES),
    ).toBeUndefined();
    // Another property, or a URL the property does not cover, drops only that section.
    const other = readSiteSearchConsole(
      siteReport({
        indexCoverage: { ...indexCoverage, property: "sc-domain:other.test" },
      }),
      ACCESS,
      PAGES,
    );
    expect(other?.indexCoverage).toBeUndefined();
    expect(other?.refreshQueue).toEqual(refreshQueue);
    const outside = readSiteSearchConsole(
      siteReport({
        refreshQueue: {
          ...refreshQueue,
          rows: [{ ...refreshQueue.rows[0], url: "https://other.test/x" }],
        },
      }),
      ACCESS,
      PAGES,
    );
    expect(outside?.refreshQueue).toBeUndefined();
    expect(outside?.indexCoverage).toEqual(indexCoverage);
    // A malformed Action is dropped, not the coverage rows.
    const broken = readSiteSearchConsole(
      siteReport({
        indexCoverage: { ...indexCoverage, action: { id: "x", scope: "page" } },
      }),
      ACCESS,
      PAGES,
    );
    expect(broken?.indexCoverage).toEqual({
      ...indexCoverage,
      action: undefined,
    });
  });

  it("keeps a section naming pages outside the audit only when the owner approved them", () => {
    const raw = siteReport();
    // Audited pages only: the sitemap URL is not one, the refresh and query pages are.
    const audited = readSiteSearchConsole(
      raw,
      { propertyId: PROPERTY, connectionVersion: ACCESS.connectionVersion },
      PAGES,
    );
    // Shares of a query count unapproved pages too, so the section needs both approvals even for seed pages only.
    expect(audited).toEqual({
      indexCoverage: undefined,
      refreshQueue,
      cannibalization: undefined,
    });
    // Page discovery alone lets the sitemap URL in, but not a property-wide page list.
    const discovery = readSiteSearchConsole(
      siteReport({
        refreshQueue: {
          ...refreshQueue,
          rows: [{ ...refreshQueue.rows[0], url: LEFT_OUT }],
        },
      }),
      { ...ACCESS, includePropertyTotals: undefined },
      PAGES,
    );
    expect(discovery?.indexCoverage).toEqual(indexCoverage);
    expect(discovery?.refreshQueue).toBeUndefined();
    expect(discovery?.cannibalization).toBeUndefined();
    expect(readSiteSearchConsole(raw, ACCESS, [])).toEqual({
      indexCoverage,
      refreshQueue,
      cannibalization,
    });
  });
});

const audit = (): ProjectSeoObservation => ({
  id: randomUUID(),
  projectId: randomUUID(),
  auditId: null,
  kind: "audit_full",
  source: "seo_coworker",
  sourceKey: "audit",
  sourceTaskId: "task_1",
  sourceFileId: null,
  ownerId: null,
  visibility: "PRIVATE",
  pageIds: [],
  scopeVersion: 0,
  artifactHash: "hash",
  payload: parsePublicSeoArtifact(withoutApprovedSearchConsole(siteReport())),
  checkSummary: null,
  observedAt: new Date("2026-12-02T10:00:00Z"),
  createdAt: new Date("2026-12-02T10:00:00Z"),
  needsAuditRecheck: false,
});
const privateRow = (
  source: ProjectSeoObservation,
  payload: unknown = { indexCoverage, refreshQueue, cannibalization },
): ProjectSeoObservation => ({
  ...source,
  id: randomUUID(),
  kind: SITE_SEARCH_CONSOLE_KIND,
  source: "search_console",
  sourceKey: `${SITE_SEARCH_CONSOLE_KIND}:${source.id}`,
  ownerId: "user_1",
  visibility: "PRIVATE",
  payload: payload as ProjectSeoObservation["payload"],
});
const link = (taskId: string, at: string) => ({
  id: randomUUID(),
  projectId: null,
  auditId: null,
  observationId: randomUUID(),
  actionId: ACTION_ID,
  taskId,
  idempotencyKey: randomUUID(),
  createdAt: new Date(at),
});

describe("site Search Console projection", () => {
  it("shows the newest audit's sections and links the site index Action to the newest Task of its id", () => {
    const older = { ...audit(), observedAt: new Date("2026-12-01T10:00:00Z") };
    const newer = audit();
    const rows = [privateRow(newer), privateRow(older)];
    const none = { actionTasks: [], taskStatuses: new Map() };
    const result = siteSearchConsole(rows, [newer, older], none);
    expect(result).toMatchObject({
      observationId: newer.id,
      refreshQueue,
      cannibalization,
      indexCoverage: {
        rows: indexCoverage.rows,
        action: {
          id: ACTION_ID,
          scope: "site",
          taskId: null,
          status: "recommended",
        },
      },
    });
    const linked = siteSearchConsole(rows, [newer, older], {
      actionTasks: [
        link("task_old", "2026-11-01T00:00:00Z"),
        link("task_new", "2026-12-01T00:00:00Z"),
      ] as never,
      taskStatuses: new Map([["task_new", "COMPLETED"]]),
    });
    expect(linked?.indexCoverage?.action).toMatchObject({
      taskId: "task_new",
      status: "implemented",
    });
    // A Task of an audit that read another property is that property's work.
    const otherAudit = audit();
    const otherLink = {
      ...link("task_other", "2026-12-02T00:00:00Z"),
      observationId: otherAudit.id,
    };
    const otherRow = privateRow(otherAudit, {
      indexCoverage: { ...indexCoverage, property: "sc-domain:other.test" },
    });
    expect(
      siteSearchConsole([...rows, otherRow], [newer, older], {
        actionTasks: [otherLink] as never,
        taskStatuses: new Map([["task_other", "COMPLETED"]]),
      })?.indexCoverage?.action,
    ).toMatchObject({ taskId: null, status: "recommended" });
    // Another viewer's row, or a row of another audit, is not this audit's.
    expect(
      siteSearchConsole(
        [{ ...privateRow(newer), ownerId: null }],
        [newer],
        none,
      ),
    ).toBeNull();
    expect(siteSearchConsole([privateRow(older)], [newer], none)).toBeNull();
    // The workspace keeps every field.
    const workspace =
      projectSeoWorkspaceSchema.shape.siteSearchConsole.parse(result);
    expect(workspace).toEqual(result);
  });

  it("projects nothing for a viewer without private metrics, and only audits in the period", () => {
    const source = audit();
    const rows = [privateRow(source)];
    expect(
      indexAuditFindings([], [source], new Set([SEO_TEST_PAGE]), {})
        .siteSearchConsole,
    ).toBeNull();
    expect(
      indexAuditFindings(rows, [source], new Set([SEO_TEST_PAGE]), {})
        .siteSearchConsole?.observationId,
    ).toBe(source.id);
    expect(
      indexAuditFindings(rows, [source], new Set([SEO_TEST_PAGE]), {
        to: "2026-11-30",
      }).siteSearchConsole,
    ).toBeNull();
  });
});

describe("site index Action Task", () => {
  const actor = {
    userId: "user_1",
    organizationId: null,
    workspaceId: "ws_1",
    owner: { kind: "project", id: randomUUID() },
  } as unknown as SeoActor;
  const tx = (row: ProjectSeoObservation | null) => {
    const calls: unknown[] = [];
    return {
      calls,
      client: {
        projectSeoObservation: {
          findFirst: async (args: unknown) => {
            calls.push(args);
            return row;
          },
        },
      } as unknown as Prisma.TransactionClient,
    };
  };

  it("names the site's property and lists each URL, from the viewer's own row of the audit", async () => {
    const source = audit();
    const db = tx(privateRow(source));
    const found = await resolveSiteIndexAction(
      db.client,
      actor,
      source,
      ACTION_ID,
    );
    expect(found).toEqual({
      property: PROPERTY,
      action: {
        id: ACTION_ID,
        title: indexCoverage.action.action,
        why: `${indexCoverage.action.why}\n- ${indexCoverage.action.steps[0]}`,
        expectedEffect: indexCoverage.action.expectedEffect,
        edit: null,
        evidence: [`${LEFT_OUT}: Crawled - currently not indexed`],
      },
    });
    expect(db.calls[0]).toMatchObject({
      where: {
        kind: SITE_SEARCH_CONSOLE_KIND,
        ownerId: "user_1",
        visibility: "PRIVATE",
        sourceKey: `${SITE_SEARCH_CONSOLE_KIND}:${source.id}`,
        sourceTaskId: "task_1",
      },
    });
    expect(
      await resolveSiteIndexAction(tx(null).client, actor, source, ACTION_ID),
    ).toBeNull();
    expect(
      await resolveSiteIndexAction(
        tx(privateRow(source)).client,
        actor,
        source,
        "index-coverage:other",
      ),
    ).toBeNull();
    expect(
      await resolveSiteIndexAction(
        tx(privateRow(source)).client,
        actor,
        source,
        "0:1",
      ),
    ).toBeNull();
  });
});

describe("site index Action Task reuse", () => {
  const actor = {
    userId: "user_1",
    organizationId: null,
    workspaceId: "ws_1",
    owner: { kind: "project", id: randomUUID() },
  } as unknown as SeoActor;
  it("reuses the newest Task of this property only", async () => {
    const mine = audit();
    const other = audit();
    const links = [
      {
        ...link("task_other", "2026-12-02T00:00:00Z"),
        observationId: other.id,
      },
      { ...link("task_mine", "2026-12-01T00:00:00Z"), observationId: mine.id },
    ];
    const rows = [
      privateRow(mine),
      privateRow(other, {
        indexCoverage: { ...indexCoverage, property: "sc-domain:other.test" },
      }),
    ];
    const client = (linkRows: unknown[]) =>
      ({
        projectSeoActionTask: { findMany: async () => linkRows },
        projectSeoObservation: { findMany: async () => rows },
      }) as unknown as Prisma.TransactionClient;
    expect(
      (await sameSiteIndexLink(client(links), actor, ACTION_ID, PROPERTY))
        ?.taskId,
    ).toBe("task_mine");
    expect(
      await sameSiteIndexLink(
        client(links.slice(0, 1)),
        actor,
        ACTION_ID,
        PROPERTY,
      ),
    ).toBeNull();
    expect(
      await sameSiteIndexLink(client([]), actor, ACTION_ID, PROPERTY),
    ).toBeNull();
  });
});

describe("site index Task link history", () => {
  const actor = {
    userId: "user_1",
    organizationId: null,
    workspaceId: "ws_1",
    owner: { kind: "project", id: randomUUID() },
  } as unknown as SeoActor;
  it("loads the viewer's read of a linked audit the workspace history left out, and only that", async () => {
    const shown = audit();
    const old = audit();
    const loaded = [privateRow(shown)];
    const links = [
      { ...link("t1", "2026-12-01T00:00:00Z"), observationId: shown.id },
      { ...link("t2", "2026-11-01T00:00:00Z"), observationId: old.id },
      { ...link("t3", "2026-11-01T00:00:00Z"), actionId: "0:1" },
    ];
    findMany.mockReset().mockResolvedValue([]);
    await loadSiteIndexLinkRows(actor, links as never, loaded, true);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany.mock.calls[0][0]).toMatchObject({
      where: {
        kind: SITE_SEARCH_CONSOLE_KIND,
        ownerId: "user_1",
        visibility: "PRIVATE",
        sourceKey: { in: [`${SITE_SEARCH_CONSOLE_KIND}:${old.id}`] },
      },
    });
    findMany.mockClear();
    expect(
      await loadSiteIndexLinkRows(actor, links as never, loaded, false),
    ).toEqual([]);
    expect(
      await loadSiteIndexLinkRows(
        actor,
        links.slice(0, 1) as never,
        loaded,
        true,
      ),
    ).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe("site top actions", () => {
  const second = {
    ...legacyReport(),
    request: { url: SEO_TEST_SECOND_PAGE },
  };
  const report = (actions: unknown[]) => ({
    ...siteStrategyReport(),
    pages: [legacyReport(), second],
    actions,
  });
  const top = (n: number, page: number, extra: Record<string, unknown>) => ({
    n,
    page,
    title: "Top action",
    why: "Why",
    effort: "low",
    whatToExpect: "Effect",
    findings: [],
    level: "major",
    ...extra,
  });

  it("ranks the page Action the bot names with pageAction, and no other", () => {
    const parsed = parsePublicSeoArtifact(
      report([
        top(1, 2, { pageAction: 1 }),
        top(2, 1, { strategy: true }),
        top(3, 1, {}),
        top(4, 1, { pageAction: 99 }),
        // Past the top five: no rank, and the report still parses.
        top(6, 1, { pageAction: 1 }),
      ]),
    );
    expect(parsed.actions.map((a) => [a.id, a.siteRank])).toEqual([
      ["0:1", undefined],
      ["1:1", 1],
    ]);
  });

  it("maps the bot's page number through its selection when a page was skipped", () => {
    const parsed = parsePublicSeoArtifact({
      ...siteStrategyReport(),
      pages: [second],
      selection: {
        pages: [
          { n: 1, url: SEO_TEST_PAGE },
          { n: 2, url: SEO_TEST_SECOND_PAGE },
        ],
        skipped: [{ url: SEO_TEST_PAGE, reason: "timeout" }],
        picked: [],
      },
      actions: [top(1, 2, { pageAction: 1 }), top(2, 1, { pageAction: 1 })],
    });
    expect(parsed.actions.map((a) => [a.id, a.siteRank])).toEqual([["0:1", 1]]);
  });
});
