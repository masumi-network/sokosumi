/** Real Task authorization, the owner's saved choice, the grant check and PostgreSQL budget locking. The provider is a local fake. */
import { randomUUID } from "node:crypto";
import {
  afterAll,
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
  connectionVersion,
  resolveSeoStatisticsIntegration,
} from "@/services/seo-connections.service";
import {
  auditTrafficAccess,
  getSavedSeoWebAnalytics,
  readSeoWebAnalytics,
} from "@/services/seo-web-analytics.service";
import { expectCoreLog } from "@/test/core-log";
import {
  createTaskScheduleTestApp,
  jsonRequest,
} from "@/test-fixtures/task-schedule-app";
import mountStatus from "../get";
import mount from "./post";

const { network, ids } = vi.hoisted(() => ({
  network: { proxy: vi.fn(), account: vi.fn() },
  ids: { executor: crypto.randomUUID() },
}));
vi.mock("@/middleware/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/auth")>()),
  authMiddleware: async (_c: unknown, next: () => Promise<void>) => next(),
}));
vi.mock("@/clients/composio.client", () => ({
  getComposio: () => ({}),
  getComposioConnectedAccount: network.account,
  projectComposioFetch: network.proxy,
  projectComposioResponse: async (value: unknown) => value,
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
const SITE = {
  id: "example.test",
  name: "example.test",
  hosts: ["example.test"],
};
const PERIOD = { from: "2026-01-01", to: "2026-01-28" };

describe.skipIf(!enabled)("Task-scoped web analytics reads", () => {
  const coworkerId = ids.executor;
  const ownerId = randomUUID(),
    workspaceId = randomUUID(),
    organizationId = randomUUID(),
    vendorId = randomUUID(),
    auditId = randomUUID();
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
  let providerHook: (() => unknown) | undefined;

  const read = (extra: Record<string, unknown> = {}) =>
    createTaskScheduleTestApp(mount, actor, null).request(
      `http://localhost/${taskId}/integrations/web-analytics/reads`,
      jsonRequest("POST", {
        expectedOwnerId: ownerId,
        expectedOrganizationId: organizationId,
        provider: "plausible",
        pageUrls: PAGE_URLS,
        ...PERIOD,
        ...extra,
      }),
    );
  async function sources() {
    const response = await createTaskScheduleTestApp(
      mountStatus,
      actor,
      null,
    ).request(
      `http://localhost/${taskId}/integrations/web-analytics`,
      jsonRequest("GET"),
    );
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.json()).data.sources;
  }
  const refused = async (response: Response) => [
    response.status,
    (await response.json()).kind,
  ];
  const reconnect = () =>
    prisma.seoConnection.update({
      where: { id: connectionId },
      data: { revision: { increment: 1 } },
    });
  const budgetKey = () => `task-web-analytics-reads:${taskId}`;

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: ownerId,
        name: "Web analytics bridge owner",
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
        name: "Web analytics bridge",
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
        name: "Web analytics bridge",
        slug: vendorId,
        coworkers: {
          create: {
            id: coworkerId,
            name: "Web analytics fixture worker",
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
        name: "Web analytics bridge",
      },
    });
  });
  beforeEach(async () => {
    vi.clearAllMocks();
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
          name: "SEO audit with Web analytics",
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
          provider: "plausible",
          status: "ACTIVE",
          revision: 1,
          composioAccountId,
          entityId: "fixture-owner-plausible",
        },
      })
    ).id;
    const integration = await resolveSeoStatisticsIntegration(
      { userId: ownerId, workspaceId },
      "plausible",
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
          trafficAccess: [
            { provider: "plausible", site: SITE, connectionVersion: version },
          ],
        },
      },
    });
    network.account.mockRejectedValue(new Error("Composio outage fixture"));
    network.proxy.mockImplementation(async (_path, { jsonBody }) => {
      const overridden = await providerHook?.();
      if (overridden) return overridden;
      if (jsonBody.endpoint.endsWith("/v1/sites"))
        return { status: 200, data: { sites: [{ domain: "example.test" }] } };
      const [dimension] = jsonBody.body.dimensions ?? [];
      return {
        status: 200,
        data: {
          results: [
            {
              metrics: [7, 9, 12],
              dimensions: dimension === "event:page" ? ["/a"] : ["Google"],
            },
          ],
        },
      };
    });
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

  it("returns page numbers without site totals and asks only for the audit pages", async () => {
    expect(await sources()).toEqual([
      {
        provider: "plausible",
        name: "Plausible",
        siteName: "example.test",
        status: "CONNECTED",
      },
    ]);
    const response = await read();
    expect(response.status, await response.clone().text()).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await response.json()).data).toMatchObject({
      provider: "plausible",
      totals: null,
      pages: [
        { host: null, path: "/a", visitors: 7, visits: 9, pageviews: 12 },
      ],
    });
    for (const [, { jsonBody }] of network.proxy.mock.calls) {
      expect(jsonBody).toMatchObject({
        connected_account_id: composioAccountId,
        body: {
          site_id: "example.test",
          filters: [["is", "event:page", ["/a", "/a/", "/b", "/b/"]]],
        },
      });
    }
  });

  it("refuses other pages, other sources and a replaced key before any provider call", async () => {
    expect(
      (await read({ pageUrls: ["https://example.test/private"] })).status,
    ).toBe(422);
    expect(await refused(await read({ provider: "vercel_analytics" }))).toEqual(
      [409, "seo_web_analytics_not_connected"],
    );
    await reconnect();
    expect(await refused(await read())).toEqual([
      409,
      "seo_web_analytics_reconnect",
    ]);
    expect(await sources()).toMatchObject([{ status: "RECONNECT" }]);
    expect(network.proxy).not.toHaveBeenCalled();
  });

  it("drops the numbers when the key is replaced during the read", async () => {
    let changed = false;
    providerHook = async () => {
      if (!changed) {
        changed = true;
        await reconnect();
      }
      return undefined;
    };
    expect(await refused(await read())).toEqual([
      409,
      "seo_web_analytics_reconnect",
    ]);
  });

  it("stops at the Task budget, also for parallel reads", async () => {
    expect((await read()).status).toBe(200);
    await prisma.projectSeoObservation.updateMany({
      where: { auditId, sourceKey: budgetKey() },
      data: { payload: { reads: 59 } },
    });
    const statuses = (await Promise.all([read(), read()])).map(
      ({ status }) => status,
    );
    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    expect((await read()).status).toBe(429);
  });

  it("hides the provider's own text when it refuses the key", async () => {
    const warnings = expectCoreLog("warn", "Web analytics could not be read.");
    providerHook = () => ({ status: 403, data: { error: "secret detail" } });
    const response = await read();
    expect(await response.clone().text()).not.toContain("secret detail");
    expect(await refused(response)).toEqual([422, "seo_web_analytics_refused"]);
    expect(JSON.stringify(warnings)).not.toContain("secret detail");
  });

  it("grants new audits the site the owner chose, until the key is replaced", async () => {
    expect(await auditTrafficAccess(seoActor, prisma)).toEqual([]);
    await expect(
      readSeoWebAnalytics(seoActor, "plausible", {
        siteId: "other.test",
        ...PERIOD,
      }),
    ).rejects.toMatchObject({ status: 404 });
    await readSeoWebAnalytics(seoActor, "plausible", {
      siteId: SITE.id,
      ...PERIOD,
    });
    expect(await auditTrafficAccess(seoActor, prisma)).toEqual([
      { provider: "plausible", site: SITE, connectionVersion: version },
    ]);
    expect((await getSavedSeoWebAnalytics(seoActor)).reports).toHaveLength(1);
    await reconnect();
    expect(await auditTrafficAccess(seoActor, prisma)).toEqual([]);
    expect((await getSavedSeoWebAnalytics(seoActor)).reports).toEqual([]);
  });
});
