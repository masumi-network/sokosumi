/** Real Task authorization, the grant check and PostgreSQL budget locking. Composio and Google are local fakes. */
import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import prisma from "@/lib/db/prisma";
import type { AuthenticationContext } from "@/middleware/auth";
import type { SeoActor } from "@/schemas/project-seo.schema";
import {
  checkAuditGoogleAnalytics,
  verifyRequestedAnalytics,
} from "@/services/seo-audit-google-analytics";
import {
  connectionVersion,
  resolveSeoStatisticsIntegration,
} from "@/services/seo-connections.service";
import { expectCoreLog } from "@/test/core-log";
import {
  createTaskScheduleTestApp,
  jsonRequest,
} from "@/test-fixtures/task-schedule-app";
import mountStatus from "../get";
import mount from "./post";

const { network, ids } = vi.hoisted(() => ({
  network: {
    tools: vi.fn(),
    describe: vi.fn(),
    fetch: vi.fn(),
    account: vi.fn(),
  },
  ids: { executor: crypto.randomUUID() },
}));
vi.mock("@/middleware/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/auth")>()),
  authMiddleware: async (_c: unknown, next: () => Promise<void>) => next(),
}));
vi.mock("@/clients/composio.client", () => ({
  getComposio: () => ({
    tools: {
      getRawComposioTools: network.tools,
      getRawComposioToolBySlug: network.describe,
    },
  }),
  getComposioConnectedAccount: network.account,
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      SEO_ANALYSIS_EXECUTOR: {
        mode: "global",
        coworkerId: ids.executor,
        canUsePaidSearchData: true,
        canSchedule: true,
      },
    }),
  };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres") &&
  ["127.0.0.1", "localhost"].includes(
    new URL(process.env.DATABASE_URL).hostname,
  );

const PAGE_URLS = ["https://example.test/a", "https://example.test/b/"];
const PROPERTY = "properties/123456";
const RUN_TOOL = "GOOGLE_ANALYTICS_RUN_REPORT",
  LIST_TOOL = "GOOGLE_ANALYTICS_LIST_ACCOUNT_SUMMARIES";
// The input names Composio declares for these tools.
const RUN_ARGS = [
  "property",
  "dateRanges",
  "dimensions",
  "metrics",
  "dimensionFilter",
  "orderBys",
  "limit",
  "offset",
  "returnPropertyQuota",
];
const descriptors = [RUN_TOOL, LIST_TOOL].map((slug) => ({
  slug,
  name: slug,
  tags: ["readOnlyHint"],
  inputParameters: {
    type: "object",
    properties: Object.fromEntries(
      (slug === RUN_TOOL ? RUN_ARGS : ["pageSize", "pageToken"]).map((key) => [
        key,
        { type: "string" },
      ]),
    ),
  },
}));
const SUMMARIES = {
  accountSummaries: [
    {
      propertySummaries: [
        { property: PROPERTY, displayName: "Example" },
        { property: "properties/777", displayName: "Other client" },
      ],
    },
  ],
};
const REPORT = {
  dimensionHeaders: [{ name: "landingPage" }],
  metricHeaders: [{ name: "sessions", type: "TYPE_INTEGER" }],
  rows: [
    { dimensionValues: [{ value: "/a" }], metricValues: [{ value: "12" }] },
  ],
  rowCount: 1,
  metadata: { currencyCode: "EUR", timeZone: "Europe/Berlin" },
  kind: "analyticsData#runReport",
};

function day(offset: number) {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

describe.skipIf(!enabled)("Task-scoped Google Analytics reads", () => {
  const coworkerId = ids.executor;
  const ownerId = randomUUID(),
    workspaceId = randomUUID(),
    organizationId = randomUUID(),
    vendorId = randomUUID(),
    auditId = randomUUID();
  const expected = {
    expectedOwnerId: ownerId,
    expectedOrganizationId: organizationId,
  };
  const actor: AuthenticationContext = {
    actor: "coworker",
    coworkerId,
    vendorId,
  } as AuthenticationContext;
  const seoActor: SeoActor = {
    owner: { kind: "audit", id: auditId },
    workspaceId,
    userId: ownerId,
    organizationId,
  };
  let taskId = "";
  let connectionId = "";
  let composioAccountId = "";
  let version = "";
  let reads: Array<{ slug: string; input: Record<string, unknown> }> = [];
  let providerHook:
    | ((slug: string) => Response | null | Promise<Response | null>)
    | undefined;

  const report = (extra: Record<string, unknown> = {}) => ({
    dateRanges: [{ startDate: day(-30), endDate: day(-1) }],
    dimensions: [{ name: "landingPage" }],
    metrics: [{ name: "sessions" }],
    dimensionFilter: {
      filter: {
        fieldName: "landingPage",
        inListFilter: { values: ["/a", "/b"] },
      },
    },
    limit: 100,
    offset: 0,
    ...extra,
  });
  const body = (
    extra: Record<string, unknown> = {},
    propertyId = PROPERTY,
  ) => ({
    operation: "runReport",
    propertyId,
    report: report(extra),
    ...expected,
  });
  const read = (payload: unknown) =>
    createTaskScheduleTestApp(mount, actor, null).request(
      `http://localhost/${taskId}/integrations/google-analytics/reads`,
      jsonRequest("POST", payload),
    );
  async function status() {
    const response = await createTaskScheduleTestApp(
      mountStatus,
      actor,
      null,
    ).request(
      `http://localhost/${taskId}/integrations/google-analytics`,
      jsonRequest("GET"),
    );
    expect(response.status, await response.clone().text()).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return (await response.json()).data;
  }
  async function setAccess(access: unknown) {
    const analysis = await prisma.projectSeoAnalysis.findUniqueOrThrow({
      where: { taskId },
    });
    const { analyticsAccess: _old, ...request } = analysis.request as Record<
      string,
      unknown
    >;
    await prisma.projectSeoAnalysis.update({
      where: { id: analysis.id },
      data: {
        request:
          access === undefined
            ? request
            : { ...request, analyticsAccess: access },
      } as never,
    });
  }
  const kindOf = async (response: Response) => (await response.json()).kind;
  const budgetRow = () =>
    prisma.projectSeoObservation.findFirst({
      where: { auditId, sourceKey: `task-ga4-reads:${taskId}` },
    });

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: ownerId,
        name: "Google Analytics bridge owner",
        email: `${ownerId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        workspace: { create: { id: workspaceId } },
      },
    });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Google Analytics bridge",
        slug: organizationId,
        members: {
          create: {
            userId: ownerId,
            role: "member",
            seatAssignedAt: new Date(),
          },
        },
      },
    });
    await prisma.workspace.update({
      where: { id: workspaceId },
      data: { userId: null, organizationId },
    });
    await prisma.vendor.create({
      data: {
        id: vendorId,
        name: "Google Analytics bridge",
        slug: vendorId,
        coworkers: {
          create: {
            id: coworkerId,
            name: "Google Analytics fixture worker",
            slug: coworkerId,
            capabilities: ["tasks"],
            isWhitelisted: true,
          },
        },
      },
    });
    await prisma.seoAudit.create({
      data: {
        id: auditId,
        workspaceId,
        createdById: ownerId,
        name: "Google Analytics bridge",
      },
    });
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    reads = [];
    providerHook = undefined;
    await prisma.projectSeoObservation.deleteMany({ where: { auditId } });
    await prisma.projectSeoAnalysis.deleteMany({ where: { auditId } });
    await prisma.projectSeoPage.deleteMany({ where: { auditId } });
    await prisma.task.deleteMany({ where: { ownerId } });
    await prisma.seoConnectionIntent.deleteMany({ where: { workspaceId } });
    await prisma.seoConnection.deleteMany({ where: { workspaceId } });
    const pages = await Promise.all(
      PAGE_URLS.map((url) =>
        prisma.projectSeoPage.create({ data: { auditId, url } }),
      ),
    );
    taskId = (
      await prisma.task.create({
        data: {
          ownerId,
          organizationId,
          workspaceId,
          assigneeId: coworkerId,
          name: "SEO audit with Google Analytics",
          status: "RUNNING",
        },
      })
    ).id;
    composioAccountId = randomUUID();
    connectionId = (
      await prisma.seoConnection.create({
        data: {
          workspaceId,
          userId: ownerId,
          provider: "ga4",
          status: "ACTIVE",
          revision: 1,
          composioAccountId,
          entityId: "fixture-owner-google-analytics",
        },
      })
    ).id;
    const integration = await resolveSeoStatisticsIntegration(
      { userId: ownerId, workspaceId },
      "ga4",
    );
    expect.assert(integration);
    version = connectionVersion(integration);
    await prisma.projectSeoAnalysis.create({
      data: {
        auditId,
        taskId,
        requestedBy: ownerId,
        kind: "audit_full",
        requestHash: "fixture-request-hash",
        idempotencyKey: randomUUID(),
        pageIds: pages.map((page) => page.id),
        request: {
          pageUrls: PAGE_URLS,
          countryCode: "US",
          languageCode: "en",
          analyticsAccess: { propertyId: PROPERTY, connectionVersion: version },
        },
      },
    });
    network.tools.mockResolvedValue(descriptors);
    network.describe.mockImplementation(async (slug: string) =>
      descriptors.find((tool) => tool.slug === slug),
    );
    network.account.mockRejectedValue(new Error("Composio outage fixture"));
    network.fetch.mockImplementation(
      async (url: string, options: RequestInit) => {
        const slug = decodeURIComponent(
          new URL(url).pathname.split("/").at(-1)!,
        );
        if (![RUN_TOOL, LIST_TOOL].includes(slug))
          throw new Error("Unexpected provider operation in the fixture");
        reads.push({ slug, input: JSON.parse(String(options.body)) });
        const overridden = await providerHook?.(slug);
        if (overridden) return overridden;
        return Response.json({
          successful: true,
          data: slug === RUN_TOOL ? REPORT : SUMMARIES,
        });
      },
    );
    vi.stubGlobal("fetch", network.fetch);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  afterAll(async () => {
    await prisma.task.deleteMany({ where: { ownerId } });
    await prisma.seoAudit.deleteMany({ where: { id: auditId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.organization.delete({ where: { id: organizationId } });
    await prisma.coworker.deleteMany({ where: { vendorId } });
    await prisma.vendor.delete({ where: { id: vendorId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
  });

  it("names the frozen property and returns GA4's native report for audit pages", async () => {
    expect(await status()).toEqual({
      provider: "google-analytics",
      status: "CONNECTED",
      authenticationUrl: expect.stringContaining(
        `/tasks/${taskId}?googleConnection=connect`,
      ),
      expiresAt: null,
      propertyId: PROPERTY,
      includePropertyTotals: false,
    });
    const response = await read(body());
    expect(response.status, await response.clone().text()).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).data).toEqual({ status: 200, body: REPORT });
    expect(reads.map((entry) => entry.slug)).toEqual([RUN_TOOL]);
    expect(reads[0]!.input.connected_account_id).toBe(composioAccountId);
    expect(reads[0]!.input.arguments).toEqual({
      property: PROPERTY,
      dateRanges: [{ startDate: day(-30), endDate: day(-1) }],
      dimensions: [{ name: "landingPage" }],
      metrics: [{ name: "sessions" }],
      // GA4 matches case-insensitively by default; Core pins audit paths to their exact case.
      dimensionFilter: {
        andGroup: {
          expressions: [
            {
              filter: {
                fieldName: "landingPage",
                inListFilter: { values: ["/a", "/b"], caseSensitive: true },
              },
            },
            {
              filter: {
                fieldName: "hostName",
                stringFilter: {
                  matchType: "EXACT",
                  value: "example.test",
                  caseSensitive: true,
                },
              },
            },
          ],
        },
      },
      limit: 100,
    });
    const budget = await budgetRow();
    expect(budget).toMatchObject({
      kind: "task_ga4_read_budget",
      source: "ga4",
      visibility: "PRIVATE",
      ownerId,
      payload: { runReport: 1 },
    });
  });

  it("reads as NOT_CONNECTED without a grant, and as reconnect on another account", async () => {
    await setAccess(undefined);
    expect(await status()).toMatchObject({
      status: "NOT_CONNECTED",
      reason: "not_connected",
      propertyId: null,
      includePropertyTotals: false,
    });
    const absent = await read(body());
    expect(absent.status).toBe(409);
    expect(await kindOf(absent)).toBe("seo_ga4_not_connected");
    await setAccess({
      propertyId: PROPERTY,
      connectionVersion: "0".repeat(64),
    });
    expect(await status()).toMatchObject({
      status: "NOT_CONNECTED",
      reason: "reconnect",
      propertyId: null,
    });
    const stale = await read(body());
    expect(stale.status).toBe(409);
    expect(await kindOf(stale)).toBe("seo_ga4_reconnect");
    expect(reads).toEqual([]);
    expect(await budgetRow()).toBeNull();
  });

  it("refuses another property with 409 before any budget or provider call", async () => {
    const other = await read(body({}, "properties/777"));
    expect(other.status).toBe(409);
    expect(await kindOf(other)).toBe("seo_ga4_property");
    expect(reads).toEqual([]);
    expect(await budgetRow()).toBeNull();
  });

  it("refuses a report beyond the audit pages unless the owner approved property totals", async () => {
    const outside = [
      report({ dimensionFilter: undefined }),
      report({
        dimensionFilter: {
          filter: {
            fieldName: "landingPage",
            stringFilter: { matchType: "BEGINS_WITH", value: "/a" },
          },
        },
      }),
      report({
        dimensionFilter: {
          filter: {
            fieldName: "pagePath",
            inListFilter: { values: ["/a", "/private"] },
          },
        },
      }),
      report({
        dimensionFilter: {
          filter: {
            fieldName: "sessionDefaultChannelGroup",
            stringFilter: { matchType: "EXACT", value: "/a" },
          },
        },
      }),
      // A second page dimension lists every other page the audit page's sessions reached.
      report({ dimensions: [{ name: "landingPage" }, { name: "pagePath" }] }),
      report({ orderBys: [{ dimension: { dimensionName: "pagePath" } }] }),
    ];
    for (const scoped of outside) {
      const response = await read({ ...body(), report: scoped });
      expect(response.status, JSON.stringify(scoped)).toBe(422);
    }
    const paired = await read(
      body({
        dimensions: [{ name: "pagePath" }],
        dimensionFilter: {
          andGroup: {
            expressions: [
              {
                filter: {
                  fieldName: "deviceCategory",
                  stringFilter: { matchType: "EXACT", value: "mobile" },
                },
              },
              {
                filter: {
                  fieldName: "pagePath",
                  stringFilter: { matchType: "EXACT", value: "/b/" },
                },
              },
            ],
          },
        },
      }),
    );
    expect(paired.status, await paired.clone().text()).toBe(200);
    await setAccess({
      propertyId: PROPERTY,
      connectionVersion: version,
      includePropertyTotals: true,
    });
    expect(await status()).toMatchObject({ includePropertyTotals: true });
    const totals = await read({
      ...body(),
      report: report({ dimensionFilter: undefined }),
    });
    expect(totals.status, await totals.clone().text()).toBe(200);
    expect(reads).toHaveLength(2);
  });

  it("refuses dates outside GA4's window and reports over the shape limits", async () => {
    for (const dateRanges of [
      [{ startDate: day(-3), endDate: day(3) }],
      [{ startDate: day(-1200), endDate: day(-1) }],
      [{ startDate: day(-1), endDate: day(-3) }],
    ]) {
      const response = await read(body({ dateRanges }));
      expect(response.status, JSON.stringify(dateRanges)).toBe(422);
    }
    for (const extra of [
      { metrics: [{ name: "sessions" }, { name: "sessions" }] },
      { metrics: [{ name: "purchaseRevenue" }] },
      { limit: 1001 },
      { offset: 10_001 },
      { returnPropertyQuota: true },
    ]) {
      const response = await read(body(extra));
      expect([400, 422], JSON.stringify(extra)).toContain(response.status);
    }
    expect(reads).toEqual([]);
  });

  it("stops at 200 reads for one Task", async () => {
    expect((await read(body())).status).toBe(200);
    await prisma.projectSeoObservation.updateMany({
      where: { auditId, sourceKey: `task-ga4-reads:${taskId}` },
      data: { payload: { runReport: 200 } },
    });
    const spent = await read(body());
    expect(spent.status).toBe(429);
    expect(reads).toHaveLength(1);
  });

  it.each(["completion", "unassignment", "disconnect", "replacement"] as const)(
    "withholds a successful provider reply after mid-read %s",
    async (change) => {
      let changed = false;
      providerHook = async (slug) => {
        if (slug !== RUN_TOOL || changed) return null;
        if (change === "completion" || change === "unassignment") {
          await prisma.task.update({
            where: { id: taskId },
            data:
              change === "completion"
                ? { status: "COMPLETED" }
                : { assigneeId: null },
          });
        } else {
          await prisma.seoConnection.update({
            where: { id: connectionId },
            data:
              change === "disconnect"
                ? { status: "DISCONNECTED" }
                : {
                    composioAccountId: randomUUID(),
                    revision: { increment: 1 },
                  },
          });
        }
        changed = true;
        return Response.json({ successful: true, data: REPORT });
      };
      const response = await read(body());
      expect(changed).toBe(true);
      expect(response.status).toBe(change === "unassignment" ? 403 : 409);
      expect(await response.text()).not.toContain("metricHeaders");
    },
  );

  it("reads only while the Task runs", async () => {
    await prisma.task.update({
      where: { id: taskId },
      data: { status: "COMPLETED" },
    });
    const done = await read(body());
    expect(done.status).toBe(409);
    expect(reads).toEqual([]);
    expect(await budgetRow()).toBeNull();
  });

  it("refuses a reply over 2 MiB and maps a provider failure to 503", async () => {
    providerHook = () =>
      Response.json({
        successful: true,
        data: {
          ...REPORT,
          rows: Array.from({ length: 40_000 }, (_, index) => ({
            dimensionValues: [{ value: `/a?ref=${"x".repeat(40)}${index}` }],
            metricValues: [{ value: "1" }],
          })),
        },
      });
    const large = await read(body());
    expect(large.status).toBe(502);
    expect(await kindOf(large)).toBe("seo_ga4_response_too_large");
    expectCoreLog("warn", "A Task-scoped Google Analytics read failed");
    providerHook = () => new Response("upstream failed", { status: 500 });
    expect((await read(body())).status).toBe(503);
  });

  describe("grant at full-audit approval", () => {
    it("freezes the property and account after one probe report", async () => {
      expect(await checkAuditGoogleAnalytics(seoActor, PROPERTY)).toEqual({
        propertyId: PROPERTY,
        connectionVersion: version,
      });
      expect(reads.map((entry) => entry.slug)).toEqual([LIST_TOOL, RUN_TOOL]);
      expect(reads[1]!.input.arguments).toMatchObject({
        property: PROPERTY,
        metrics: [{ name: "sessions" }],
        limit: 1,
      });
    });

    it("stops a required Analytics audit if the account cannot read the selection", async () => {
      expectCoreLog("warn", "Google Analytics verification failed");
      await expect(
        verifyRequestedAnalytics(seoActor, "properties/999", true),
      ).rejects.toMatchObject({ status: 409 });
      expect(reads.map((entry) => entry.slug)).toEqual([LIST_TOOL]);
    });

    it("leaves the grant absent, never throwing, when any check fails", async () => {
      expectCoreLog("warn", "Google Analytics verification failed", 3);
      expect(await checkAuditGoogleAnalytics(seoActor, undefined)).toBe(
        undefined,
      );
      expect(reads).toEqual([]);
      expect(
        await checkAuditGoogleAnalytics(seoActor, "properties/999"),
      ).toBeUndefined();
      providerHook = (slug) =>
        slug === RUN_TOOL
          ? Response.json({ successful: false, error: "PERMISSION_DENIED" })
          : null;
      expect(await checkAuditGoogleAnalytics(seoActor, PROPERTY)).toBe(
        undefined,
      );
      await prisma.seoConnection.delete({ where: { id: connectionId } });
      expect(await checkAuditGoogleAnalytics(seoActor, PROPERTY)).toBe(
        undefined,
      );
    });
  });
});
