import type { z } from "@hono/zod-openapi";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { adminSeoAlerts } from "@/schemas/admin-seo-alerts.schema";
import { operations as adminSurface } from "../../../../agent-surface/admin.json";

const { queryRawMock, projectSeoObservationGroupByMock } = vi.hoisted(() => ({
  queryRawMock: vi.fn(),
  projectSeoObservationGroupByMock: vi.fn(),
}));

type SeoAlertQueryRow = Omit<
  z.output<typeof adminSeoAlerts>,
  "pageSize" | "failurePercent" | "importGraceMinutes"
>;

/**
 * Integration test that mounts the real `adminRouter` (including the
 * auto-applied auth middleware from `OpenAPIHonoWithAuth` and the
 * `requireAdmin` guard on the parent router) and drives it through a mocked
 * Better Auth session. This proves the parent-level admin guard actually
 * protects the mounted `/search`, `/users`, and `/organizations` sub-routers —
 * the place where an authorization regression could silently expose admin data.
 */

const {
  taskMock,
  getSessionMock,
  verifyApiKeyMock,
  findUserMock,
  searchUsersMock,
  searchOrganizationsMock,
  getOrgBySlugMock,
  refundReviewedClaimMock,
  resolveReviewedClaimMock,
  retryReviewedClaimMock,
  seoImpactRowsMock,
  reopenMock,
  markHandledMock,
} = vi.hoisted(() => ({
  taskMock: vi.fn(),
  reopenMock: vi.fn(),
  markHandledMock: vi.fn(),
  getSessionMock: vi.fn(),
  verifyApiKeyMock: vi.fn(),
  findUserMock: vi.fn(),
  searchUsersMock: vi.fn(),
  searchOrganizationsMock: vi.fn(),
  getOrgBySlugMock: vi.fn(),
  refundReviewedClaimMock: vi.fn(),
  resolveReviewedClaimMock: vi.fn(),
  retryReviewedClaimMock: vi.fn(),
  seoImpactRowsMock: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: getSessionMock,
      verifyApiKey: verifyApiKeyMock,
    },
  },
}));

vi.mock("@/services/admin-seo-alert-handled", () => ({
  markAdminSeoAlertHandled: markHandledMock,
  reopenAdminSeoAlert: reopenMock,
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: vi.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
    $queryRaw: queryRawMock,
    task: { findFirst: taskMock },
    user: { findMany: searchUsersMock, findUnique: findUserMock },
    organization: { findMany: searchOrganizationsMock },
    projectSeoObservation: { groupBy: projectSeoObservationGroupByMock },
    projectSeoImpactVerdict: {
      groupBy: vi.fn(async () => [
        { state: "waiting_crawl", _count: { _all: 1 } },
      ]),
      findMany: seoImpactRowsMock,
    },
  },
}));

vi.mock("@sokosumi/database/repositories", () => ({
  organizationRepository: {
    getOrganizationLimitedInfoBySlug: getOrgBySlugMock,
  },
}));

vi.mock("@/services/task-payment-claim.service", () => ({
  refundReviewedTaskPaymentClaim: refundReviewedClaimMock,
  resolveReviewedTaskPaymentClaim: resolveReviewedClaimMock,
  retryReviewedTaskPaymentClaim: retryReviewedClaimMock,
}));

const { default: adminRouter } = await import("./index.js");

function mockSession(role: string) {
  getSessionMock.mockResolvedValue({
    session: { activeOrganizationId: null },
    user: { id: "user_1", role },
  });
}

beforeEach(() => {
  queryRawMock.mockResolvedValue([
    {
      total: 0,
      critical: 0,
      warning: 0,
      info: 0,
      handled: 0,
      reopened: 0,
      billingTotal: 0,
      pricingAttention: 0,
      billing: [],
      connectionTotal: 0,
      reconnect: 0,
      connections: [],
      items: [],
    } satisfies SeoAlertQueryRow,
  ]);
  projectSeoObservationGroupByMock.mockResolvedValue([]);
});

describe("admin router (real mount, real auth + admin guard)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchUsersMock.mockResolvedValue([]);
    searchOrganizationsMock.mockResolvedValue([]);
    getOrgBySlugMock.mockResolvedValue(null);
  });

  it("only lets an admin retrieve the selected run's recorded timeline", async () => {
    const url =
      "http://localhost/seo-alerts/01960001-0001-7001-8001-000000000002/timeline";
    getSessionMock.mockResolvedValue(null);
    expect((await adminRouter.request(url)).status).toBe(401);
    mockSession("user");
    expect((await adminRouter.request(url)).status).toBe(403);
    expect(queryRawMock).not.toHaveBeenCalled();
    mockSession("admin");
    const timeline = {
      spans: [{ step: "vendor", page: 8, startMs: 10, endMs: 90, records: 2 }],
      omitted: 0,
    };
    queryRawMock
      .mockResolvedValueOnce([{ timeline }])
      .mockResolvedValueOnce([]);
    const response = await adminRouter.request(url);
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(timeline);
    expect((await adminRouter.request(url)).status).toBe(404);
  });

  it("streams only a delivered report from the assigned worker for this run, even without a timeline", async () => {
    const url =
      "http://localhost/seo-alerts/01960001-0001-7001-8001-000000000002/report/";
    getSessionMock.mockResolvedValue(null);
    expect((await adminRouter.request(url + "json")).status).toBe(401);
    mockSession("user");
    expect((await adminRouter.request(url + "pdf")).status).toBe(403);
    expect(queryRawMock).not.toHaveBeenCalled();
    mockSession("admin");
    const row = {
      taskId: "job_9",
      workspaceId: "workspace",
      artifactAccess: true,
      timeline: null,
    };
    queryRawMock
      .mockResolvedValueOnce([{ ...row, artifactAccess: false }])
      .mockResolvedValue([row]);
    const file = {
      name: "seo-report-job_9.data.json",
      mimeType: "application/json",
      size: 2n,
      fileUrl:
        "https://site.public.blob.vercel-storage.com/tasks/job_9/body.json",
      uploadedByCoworkerId: "seo",
    };
    const storage = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("{}"));
    try {
      expect((await adminRouter.request(url + "json")).status).toBe(404);
      expect(taskMock).not.toHaveBeenCalled();
      for (const bad of [
        { uploadedByCoworkerId: "other" },
        { name: "seo-report-other.json" },
        { fileUrl: file.fileUrl.replace("job_9", "other") },
        {
          fileUrl: file.fileUrl.replace(
            "public.blob.vercel-storage.com",
            "example.org",
          ),
        },
      ]) {
        taskMock.mockResolvedValueOnce({
          assigneeId: "seo",
          files: [{ ...file, ...bad }],
        });
        expect((await adminRouter.request(url + "json")).status).toBe(404);
      }
      expect(storage).not.toHaveBeenCalled();
      for (const [format, ext, mimeType] of [
        ["json", "data.json", "application/json"],
        ["pdf", "pdf", "application/pdf"],
        ["markdown", "md", "text/markdown"],
      ]) {
        taskMock.mockResolvedValueOnce({
          assigneeId: "seo",
          files: [{ ...file, name: "seo-report-job_9." + ext, mimeType }],
        });
        const resp = await adminRouter.request(url + format);
        expect(taskMock.mock.lastCall?.[0].select.files.orderBy).toEqual([
          { createdAt: "desc" },
          { id: "desc" },
        ]);
        expect(resp.status).toBe(200);
        expect(resp.headers.get("cache-control")).toContain("no-store");
        expect(resp.headers.get("content-disposition")).toContain("attachment");
        expect(resp.headers.get("content-type")).toContain(mimeType);
        expect(await resp.text()).toBe("{}");
      }
      expect(storage.mock.calls[0][1]).toMatchObject({
        redirect: "error",
        cache: "no-store",
      });
    } finally {
      storage.mockRestore();
    }
  });

  it("allows a platform admin outside the workspace to read only the exact recorded page", async () => {
    const url =
      "http://localhost/seo-alerts/01960001-0001-7001-8001-000000000002/timeline/0";
    getSessionMock.mockResolvedValue(null);
    expect((await adminRouter.request(url)).status).toBe(401);
    mockSession("user");
    expect((await adminRouter.request(url)).status).toBe(403);
    expect(queryRawMock).not.toHaveBeenCalled();
    mockSession("admin");
    const span = {
      step: "vendor",
      page: 8,
      startMs: 10,
      endMs: 90,
      snapshot: "2",
    };
    const row = {
      artifactAccess: true,
      taskId: "task_8",
      workspaceId: "workspace",
      organizationId: null,
      auditId: "audit",
      timeline: { spans: [span], omitted: 0 },
    };
    queryRawMock
      .mockResolvedValueOnce([{ ...row, artifactAccess: false }])
      .mockResolvedValue([row]);
    const env = await import("@/config/env");
    const key = "x".repeat(40);
    const config = vi.spyOn(env, "getEnv").mockReturnValue({
      ...env.getEnv(),
      SEO_AUDIT_SNAPSHOT_ENDPOINT: "https://worker.test/audit-snapshots/",
      SEO_AUDIT_SNAPSHOT_KEY: key,
    });
    const body = {
      schema: "seo-audit-step/1",
      index: 0,
      span,
      output: { title: "Example", copy: "ü".repeat(8_000_000) },
    };
    const worker = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({ ...body, span: { ...span, page: 9 } }),
      )
      .mockResolvedValueOnce(Response.json(body));
    try {
      expect((await adminRouter.request(url)).status).toBe(404);
      expect(worker).not.toHaveBeenCalled();
      expect((await adminRouter.request(url)).status).toBe(404);
      expect(String(worker.mock.calls[0][0])).toBe(
        "https://worker.test/audit-snapshots/task_8/0",
      );
      expect(worker.mock.calls[0][1]).toMatchObject({
        redirect: "error",
        cache: "no-store",
        headers: {
          authorization: "Bearer " + key,
          "x-seo-step-download": "full-v1",
        },
      });
      const response = await adminRouter.request(url);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(JSON.parse((await response.json()).data.json)).toEqual(body);
      expect((await adminRouter.request(url.slice(0, -1) + "1")).status).toBe(
        404,
      );
      const continuation = { headers: { "x-seo-step-offset": "77" } };
      expect(
        (
          await adminRouter.request(url, {
            headers: { "x-seo-step-offset": "-1" },
          })
        ).status,
      ).toBe(404);
      worker.mockResolvedValueOnce(
        Response.json({ ...body, output: null, offset: 78 }),
      );
      expect((await adminRouter.request(url, continuation)).status).toBe(404);
      const part = {
        schema: body.schema,
        index: 0,
        span,
        offset: 77,
        records: [
          { port: "search.console", output: { rows: [{ keys: ["[2026]"] }] } },
        ],
      };
      worker.mockResolvedValueOnce(Response.json(part));
      const next = await adminRouter.request(url, continuation);
      expect(next.status).toBe(200);
      expect(JSON.parse((await next.json()).data.json)).toEqual(part);
      expect(worker.mock.calls.at(-1)?.[1]?.headers).toMatchObject({
        "x-seo-step-offset": "77",
      });
      expect(worker).toHaveBeenCalledTimes(4);
    } finally {
      worker.mockRestore();
      config.mockRestore();
    }
  });

  it("serves SEO alert counts only to an authenticated admin", async () => {
    getSessionMock.mockResolvedValue(null);
    expect(
      (await adminRouter.request("http://localhost/seo-alerts")).status,
    ).toBe(401);
    mockSession("user");
    expect(
      (await adminRouter.request("http://localhost/seo-alerts")).status,
    ).toBe(403);
    mockSession("admin");
    const response = await adminRouter.request("http://localhost/seo-alerts");
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      total: 0,
      items: [],
      billingTotal: 0,
      pricingAttention: 0,
      billing: [],
    });
  });

  it("marks an SEO alert handled as the signed-in admin, and refuses everyone else", async () => {
    const alertId = "01960001-0001-7001-8001-000000000001";
    const runId = "01960001-0001-7001-8001-000000000002";
    const put = (body: unknown) =>
      adminRouter.request(`http://localhost/seo-alerts/${alertId}/handled`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const body = {
      runId,
      reasons: ["auditFailed", "auditFailed"],
      note: " fixed ",
      seenAt: "2026-12-01T10:00:00.000Z",
    };
    mockSession("user");
    expect((await put(body)).status).toBe(403);
    mockSession("admin");
    expect((await put({ ...body, reasons: ["notAReason"] })).status).toBe(422);
    const bodyless = await adminRouter.request(
      `http://localhost/seo-alerts/${alertId}/handled`,
      { method: "PUT" },
    );
    expect(bodyless.status).toBe(422);
    expect(markHandledMock).not.toHaveBeenCalled();
    // The service decides in one statement; the route maps its answer.
    markHandledMock.mockResolvedValueOnce("notFound");
    expect((await put(body)).status).toBe(404);
    markHandledMock.mockResolvedValueOnce("changed");
    expect((await put(body)).status).toBe(409);
    markHandledMock.mockResolvedValueOnce("handled");
    expect((await put(body)).status).toBe(204);
    expect(markHandledMock).toHaveBeenLastCalledWith({
      alertId,
      runId,
      reasons: ["auditFailed"],
      note: "fixed",
      handledBy: "user_1",
      seenAt: "2026-12-01T10:00:00.000Z",
    });
    const reopen = (query: string) =>
      adminRouter.request(
        `http://localhost/seo-alerts/${alertId}/handled${query}`,
        { method: "DELETE" },
      );
    expect((await reopen("")).status).toBe(422);
    // PostgreSQL has no year 0000: the route refuses it before the query fails with a 500.
    expect((await reopen("?seenAt=0000-01-01T00:00:00.000Z")).status).toBe(422);
    expect(reopenMock).not.toHaveBeenCalled();
    reopenMock.mockResolvedValueOnce("changed");
    expect((await reopen(`?seenAt=${body.seenAt}`)).status).toBe(409);
    reopenMock.mockResolvedValueOnce("reopened");
    expect((await reopen(`?seenAt=${body.seenAt}`)).status).toBe(204);
    expect(reopenMock).toHaveBeenLastCalledWith({
      alertId,
      seenAt: body.seenAt,
    });
  });

  it("serves the impact of done SEO actions only to an authenticated admin", async () => {
    const url = "http://localhost/seo-action-impact?days=14";
    getSessionMock.mockResolvedValue(null);
    expect((await adminRouter.request(url)).status).toBe(401);
    mockSession("user");
    expect((await adminRouter.request(url)).status).toBe(403);
    mockSession("admin");
    const response = await adminRouter.request(url);
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      hasNext: false,
      pageSize: 10,
      items: [],
    });
    expect(
      (await adminRouter.request("http://localhost/seo-action-impact?days=3"))
        .status,
    ).toBe(422);
  });

  it("serves tracked SEO page changes only to an authenticated admin", async () => {
    getSessionMock.mockResolvedValue(null);
    expect(
      (await adminRouter.request("http://localhost/seo-impact")).status,
    ).toBe(401);
    mockSession("user");
    expect(
      (await adminRouter.request("http://localhost/seo-impact")).status,
    ).toBe(403);
    mockSession("admin");
    seoImpactRowsMock.mockResolvedValue([
      {
        id: "0196f2a0-0000-7000-8000-000000000001",
        projectId: "0196f2a0-0000-7000-8000-000000000002",
        pageUrl: "https://battery-sensei.app/pricing",
        title: "Name the battery app in the title",
        changeSource: "cuso_done",
        changedAt: new Date("2026-11-20T10:00:00Z"),
        crawledAt: null,
        windowStart: null,
        windowEnd: null,
        state: "waiting_crawl",
        reason: "not_crawled_yet",
        project: {
          name: "Cuso",
          workspace: { organization: { slug: "battery-sensei" } },
        },
      },
    ]);
    expect(
      (await adminRouter.request("http://localhost/seo-impact?state=bogus"))
        .status,
    ).toBe(422);
    const response = await adminRouter.request(
      "http://localhost/seo-impact?state=waiting_crawl&source=cuso_done",
    );
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.counts).toHaveLength(6);
    expect(data).toMatchObject({
      total: 1,
      rows: [
        {
          organizationSlug: "battery-sensei",
          suggestionTitle: "Name the battery app in the title",
          state: "waiting_crawl",
        },
      ],
    });
  });

  it("rejects an authenticated non-admin with 403 on /search/users", async () => {
    mockSession("user");

    const response = await adminRouter.request(
      "http://localhost/search/users?query=ada",
    );

    expect(response.status).toBe(403);
    expect(searchUsersMock).not.toHaveBeenCalled();
  });

  it("rejects an authenticated non-admin with 403 on /search/organizations", async () => {
    mockSession("user");

    const response = await adminRouter.request(
      "http://localhost/search/organizations?query=acme",
    );

    expect(response.status).toBe(403);
    expect(searchOrganizationsMock).not.toHaveBeenCalled();
  });

  it("rejects a missing session with 401", async () => {
    getSessionMock.mockResolvedValue(null);

    const response = await adminRouter.request(
      "http://localhost/search/users?query=ada",
    );

    expect(response.status).toBe(401);
    expect(searchUsersMock).not.toHaveBeenCalled();
  });

  it("rejects a non-admin retry request before scheduling work", async () => {
    mockSession("user");

    const response = await adminRouter.request(
      "http://localhost/task-payment-claims/claim-1/retry",
      { method: "POST" },
    );

    expect(response.status).toBe(403);
    expect(retryReviewedClaimMock).not.toHaveBeenCalled();
  });

  it("rejects an unauthenticated retry request before scheduling work", async () => {
    getSessionMock.mockResolvedValue(null);

    const response = await adminRouter.request(
      "http://localhost/task-payment-claims/claim-1/retry",
      { method: "POST" },
    );

    expect(response.status).toBe(401);
    expect(retryReviewedClaimMock).not.toHaveBeenCalled();
  });

  it("allows an admin and returns mapped users", async () => {
    mockSession("admin");
    searchUsersMock.mockResolvedValue([
      { id: "user_1", name: "Ada", email: "ada@example.com", role: "user" },
    ]);

    const response = await adminRouter.request(
      "http://localhost/search/users?query=ada",
    );
    const body = (await response.json()) as {
      data: Array<{ id: string; name: string; email: string }>;
    };

    expect(response.status).toBe(200);
    expect(searchUsersMock).toHaveBeenCalledWith({
      where: {
        OR: [
          { name: { contains: "ada", mode: "insensitive" } },
          { email: { contains: "ada", mode: "insensitive" } },
        ],
      },
      select: { id: true, name: true, email: true },
      orderBy: { name: "asc" },
      take: 20,
    });
    expect(body.data).toEqual([
      { id: "user_1", name: "Ada", email: "ada@example.com" },
    ]);
  });

  it("allows an admin to reach the organizations search route", async () => {
    mockSession("admin");
    searchOrganizationsMock.mockResolvedValue([
      { id: "org_1", name: "Acme", slug: "acme" },
    ]);

    const response = await adminRouter.request(
      "http://localhost/search/organizations?query=acme",
    );
    const body = (await response.json()) as {
      data: Array<{ id: string; name: string; slug: string }>;
    };

    expect(response.status).toBe(200);
    expect(body.data).toEqual([{ id: "org_1", name: "Acme", slug: "acme" }]);
  });
});

describe("admin routes by credential", () => {
  const bearer = { authorization: "Bearer soko_mainnet_fixture" };
  const ID = "00000000-0000-4000-8000-000000000001";
  const DENIED = {
    status: 403,
    text: "Interactive admin session required for this action",
  };
  const ALLOWED = { status: 200, text: "handler reached" };
  const guarded = [
    ["POST", "/credits"],
    ["GET", "/invoices"],
    ["POST", "/invoices"],
    ["POST", "/invoices/in_1/pay"],
    ["DELETE", "/invoices/in_1"],
    ["GET", "/matched-channels"],
    ["POST", `/matched-channels/${ID}/participants`],
    ["GET", "/task-payment-claims"],
    ["POST", `/task-payment-claims/${ID}/refund`],
    ["GET", "/task-x402-payments"],
    ["GET", "/task-x402-payments/aggregate"],
    ["GET", "/tasks"],
    ["GET", "/tasks/task_1"],
    ["GET", `/soko-bots/${ID}/chats`],
    ["GET", `/soko-bots/${ID}/chats/${ID}/messages`],
    ["GET", `/soko-bots/turns/${ID}`],
    ["GET", `/soko-bots/turns/${ID}/conversation`],
    ["DELETE", "/organizations/acme/members/member_1"],
    ["DELETE", "/organizations/acme/members/member_1/seat"],
    ["PATCH", "/organizations/acme/members/member_1/role"],
    ["GET", "/vendors"],
    ["POST", "/vendors"],
    ["PATCH", `/vendors/${ID}`],
    ["DELETE", `/vendors/${ID}`],
    ["GET", "/ad-evals/export"],
  ] as const;
  // The real router with each operation's own handler, its last entry, swapped
  // for a marker: auth, guards and validation still run.
  const app = new Hono();
  app.onError((error) => {
    if (error instanceof HTTPException) {
      return new Response(error.message, { status: error.status });
    }
    throw error;
  });
  adminRouter.routes.forEach((route, index, routes) => {
    const isHandler =
      route.method !== "ALL" &&
      !route.path.endsWith("*") &&
      !routes
        .slice(index + 1)
        .some(
          (later) => later.method === route.method && later.path === route.path,
        );
    app.on(
      route.method,
      route.path,
      isHandler ? (c) => c.text(ALLOWED.text) : route.handler,
    );
  });
  // The operations here whose validation needs a body.
  const bodies: Record<string, object> = {
    [`POST /task-payment-claims/${ID}/refund`]: { reason: "test" },
    [`POST /soko-bots/${ID}/chats/${ID}/messages`]: {
      operationId: ID,
      content: "test",
      reason: "test",
    },
    [`POST /soko-bots/${ID}/files`]: {
      filename: "test.png",
      contentType: "image/png",
      size: 1,
    },
    [`POST /soko-bots/${ID}/files/finalize`]: { pathname: "test.png" },
    [`POST /cmo-review/${ID}/flag`]: { note: "test" },
    [`POST /cmo-review/${ID}/media/upload`]: {
      filename: "test.png",
      contentType: "image/png",
      size: 1,
    },
    [`POST /cmo-review/${ID}/media`]: { pathname: "test.png" },
  };
  const ask = async (method: string, path: string, headers = {}) => {
    const body = bodies[`${method} ${path}`];
    const response = await app.request("http://localhost" + path, {
      method,
      headers: {
        ...headers,
        ...(body && { "content-type": "application/json" }),
      },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, text: await response.text() };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    verifyApiKeyMock.mockResolvedValue({
      valid: true,
      key: { referenceId: "user_1", prefix: "soko_mainnet_" },
    });
    findUserMock.mockResolvedValue({ id: "user_1", role: "admin" });
  });

  it.each(guarded)(
    "needs a browser session for %s %s",
    async (method, path) => {
      expect(await ask(method, path, bearer)).toEqual(DENIED);

      mockSession("admin");
      expect(await ask(method, path)).toEqual(ALLOWED);
    },
  );

  it("keeps an API key working on every operation the CLI runs", async () => {
    for (const operation of Object.keys(adminSurface)) {
      const [method = "", path = ""] = operation.split(" ");
      const answer = await ask(
        method,
        path.replace("/admin", "").replaceAll(/\{\w+\}/g, ID),
        bearer,
      );
      expect({ operation, ...answer }).toEqual({ operation, ...ALLOWED });
    }
  });
});
