import { randomUUID } from "node:crypto";
import type {
  TaskFileStatus,
  TaskStatus,
  TaskVisibility,
} from "@sokosumi/database";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import prisma from "@/lib/db/prisma";
import type { AuthenticationContext } from "@/middleware/auth";
import { seoTaskPlanHistorySchema } from "@/schemas/seo-task-plan-history.schema";
import {
  createTaskScheduleTestApp,
  jsonRequest,
} from "@/test-fixtures/task-schedule-app";
import mount from "./post";

const ids = vi.hoisted(() => ({ executor: crypto.randomUUID() }));
vi.mock("@/middleware/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/auth")>()),
  authMiddleware: async (_c: unknown, next: () => Promise<void>) => next(),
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
  ["127.0.0.1", "localhost"].includes(
    URL.parse(process.env.DATABASE_URL ?? "")?.hostname ?? "",
  );
const makeContext = (organizationId: string | null) => ({
  ownerId: randomUUID(),
  workspaceId: randomUUID(),
  organizationId,
});
const own = makeContext(randomUUID());
const foreign = makeContext(randomUUID());
const personal = makeContext(null);
const vendorId = randomUUID();
const otherCoworkerId = randomUUID();
const pageUrl = "https://example.test/landing";
const otherSite = "https://other.test/landing";
const expectedSiteKey = "example.test";

async function createAudit(context: typeof own) {
  return prisma.seoAudit.create({
    data: {
      workspaceId: context.workspaceId,
      createdById: context.ownerId,
      name: "History audit",
    },
  });
}

async function createRunning(context: typeof own, url: string) {
  const audit = await createAudit(context);
  const page = await prisma.projectSeoPage.create({
    data: { auditId: audit.id, url },
  });
  const task = await prisma.task.create({
    data: {
      ...context,
      assigneeId: ids.executor,
      name: "Running SEO audit",
      status: "RUNNING",
    },
  });
  await prisma.projectSeoAnalysis.create({
    data: {
      auditId: audit.id,
      taskId: task.id,
      requestedBy: context.ownerId,
      kind: "audit_full",
      requestHash: "fixture",
      idempotencyKey: randomUUID(),
      pageIds: [page.id],
      request: { pageUrls: [url] },
    },
  });
  return task.id;
}

async function delivered(
  context: typeof own,
  url: string,
  action: string,
  observedAt: Date,
  options: {
    status?: TaskStatus;
    visibility?: TaskVisibility;
    archivedAt?: Date;
    fileStatus?: TaskFileStatus;
    kind?: string;
    projectId?: string;
    shared?: boolean | "ga4";
  } = {},
) {
  const audit = options.projectId ? null : await createAudit(context);
  const task = await prisma.task.create({
    data: {
      ...context,
      name: action,
      status: options.status ?? "COMPLETED",
      visibility: options.visibility ?? "PUBLIC",
      archivedAt: options.archivedAt ?? null,
      projectId: options.projectId ?? null,
    },
  });
  const file = await prisma.taskFile.create({
    data: {
      taskId: task.id,
      name: "report.json",
      status: options.fileStatus ?? "READY",
    },
  });
  const provenance = {
    auditId: audit?.id ?? null,
    projectId: options.projectId ?? null,
    sourceTaskId: task.id,
    sourceFileId: file.id,
    artifactHash: randomUUID(),
    observedAt,
    pageIds: [],
  };
  const report = await prisma.projectSeoObservation.create({
    select: { id: true },
    data: {
      ...provenance,
      kind: options.kind ?? "audit_full",
      source: "seo_coworker",
      sourceKey: randomUUID(),
      payload: {
        pageUrls: [url],
        ...(options.shared !== "ga4" && { plan: { steps: [{ action }] } }),
      },
    },
  });
  if (options.shared)
    await prisma.projectSeoObservation.create({
      select: { id: true },
      data: {
        ...provenance,
        kind: "task_search_plan",
        source: options.shared === "ga4" ? "ga4" : "search_console",
        visibility: "SHARED",
        sourceKey: `task_search_plan:${report.id}`,
        ownerId: context.ownerId,
        payload: {
          steps: [
            {
              action:
                options.shared === "ga4"
                  ? action
                  : "Use the shared Search Console plan",
            },
          ],
        },
      },
    });
}

const worker: AuthenticationContext = {
  actor: "coworker",
  coworkerId: ids.executor,
  vendorId,
};

function read(taskId: string, context: typeof own = own, actor = worker) {
  return createTaskScheduleTestApp(mount, actor, null).request(
    `http://localhost/${taskId}/seo-plan-history/context-v1`,
    jsonRequest("POST", { expectedContext: context }),
  );
}

describe.skipIf(!enabled)("Task-bound SEO history on PostgreSQL", () => {
  let running: string;

  beforeAll(async () => {
    for (const context of [own, foreign, personal]) {
      await prisma.user.create({
        data: {
          id: context.ownerId,
          name: "History fixture",
          email: `${context.ownerId}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          workspace: { create: { id: context.workspaceId } },
        },
      });
      if (!context.organizationId) continue;
      await prisma.organization.create({
        data: {
          id: context.organizationId,
          slug: context.organizationId,
          name: "History fixture",
          members: {
            create: {
              userId: context.ownerId,
              role: "member",
              seatAssignedAt: new Date(),
            },
          },
        },
      });
      await prisma.workspace.update({
        where: { id: context.workspaceId },
        data: { userId: null, organizationId: context.organizationId },
      });
    }
    await prisma.vendor.create({
      data: {
        id: vendorId,
        name: "History fixture",
        slug: vendorId,
        coworkers: {
          create: [ids.executor, otherCoworkerId].map((id) => ({
            id,
            name: "History worker",
            slug: id,
            capabilities: ["tasks"],
            isWhitelisted: true,
          })),
        },
      },
    });
    running = await createRunning(own, "https://WWW.Example.Test:443/current");
  });

  afterAll(async () => {
    const contexts = [own, foreign, personal];
    await prisma.task.deleteMany({
      where: { ownerId: { in: contexts.map((context) => context.ownerId) } },
    });
    await prisma.workspace.deleteMany({
      where: { id: { in: contexts.map((context) => context.workspaceId) } },
    });
    await prisma.organization.deleteMany({
      where: {
        id: { in: contexts.flatMap((context) => context.organizationId ?? []) },
      },
    });
    await prisma.coworker.deleteMany({ where: { vendorId } });
    await prisma.vendor.deleteMany({ where: { id: vendorId } });
    await prisma.user.deleteMany({
      where: { id: { in: contexts.map((context) => context.ownerId) } },
    });
  });

  it("uses the newest eligible audit and its shared plan, and filters verdicts before taking ten", async () => {
    const selected = new Date("2026-10-04T00:00:00Z");
    const newer = new Date("2026-10-05T00:00:00Z");
    const [project, foreignProject] = await Promise.all(
      [own, foreign].map((context) =>
        prisma.project.create({
          data: { workspaceId: context.workspaceId, name: "History project" },
        }),
      ),
    );
    const copy = await prisma.project.create({
      data: {
        workspaceId: own.workspaceId,
        name: "History test copy",
        testCopyOfProjectId: project!.id,
      },
    });
    await delivered(own, pageUrl, "Older public plan", new Date("2026-10-03"));
    await delivered(own, pageUrl, "Public fallback", selected, {
      shared: true,
      projectId: project!.id,
    });
    await delivered(own, pageUrl, "Private task", newer, {
      visibility: "PRIVATE",
    });
    await delivered(own, pageUrl, "Pending task", newer, { status: "RUNNING" });
    await delivered(own, pageUrl, "Pending file", newer, {
      fileStatus: "PENDING",
    });
    await delivered(own, pageUrl, "Archived task", newer, {
      archivedAt: newer,
    });
    await delivered(own, pageUrl, "Light check", newer, {
      kind: "audit_light",
    });
    await delivered(own, pageUrl, "Test copy", newer, { projectId: copy.id });
    await delivered(own, otherSite, "Other host", newer);
    await delivered(foreign, pageUrl, "Other org", newer);

    const change = {
      changeSource: "audit_recheck",
      changedAt: selected,
      state: "not_measurable",
      reason: "worker_failed",
      pageUrl,
    };
    const ownVerdict = await prisma.projectSeoImpactVerdict.create({
      data: { ...change, projectId: project!.id, verdictAt: selected },
    });
    await prisma.projectSeoImpactVerdict.createMany({
      data: [
        { ...change, projectId: foreignProject!.id, verdictAt: newer },
        ...Array.from({ length: 10 }, (_, n) => ({
          ...change,
          pageUrl: `${otherSite}/${n}`,
          projectId: project!.id,
          verdictAt: newer,
        })),
      ],
    });

    const response = await read(running);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(
      seoTaskPlanHistorySchema.parse((await response.json()).data),
    ).toEqual({
      version: 1,
      taskId: running,
      siteKey: expectedSiteKey,
      previousPlan: {
        deliveredOn: "2026-10-04",
        source: "search_console",
        steps: [{ action: "Use the shared Search Console plan" }],
      },
      impactVerdicts: [
        {
          id: ownVerdict.id,
          pageUrl,
          changeSource: "audit_recheck",
          changedOn: "2026-10-04",
          verdictOn: "2026-10-04",
          outcome: "not measurable",
          direction: null,
          controlled: false,
          reason: "worker_failed",
          windowStart: null,
          windowEnd: null,
        },
      ],
    });
  });

  it("keeps the previous Analytics-only plan when the public report has no plan", async () => {
    const url = "https://shop.analytics-example.test/buy";
    await delivered(
      own,
      url,
      "Check the purchase path",
      new Date("2026-10-04"),
      { shared: "ga4" },
    );
    const response = await read(await createRunning(own, url));
    expect(response.status, await response.clone().text()).toBe(200);
    expect(
      seoTaskPlanHistorySchema.parse((await response.json()).data).previousPlan,
    ).toEqual({
      deliveredOn: "2026-10-04",
      source: "ga4",
      steps: [{ action: "Check the purchase path" }],
    });
  });

  it("returns empty context for a personal audit even with prior same-site history", async () => {
    const taskId = await createRunning(personal, pageUrl);
    await delivered(
      personal,
      pageUrl,
      "Personal history",
      new Date("2026-10-04"),
    );
    const response = await read(taskId, personal);
    expect(response.status, await response.clone().text()).toBe(200);
    expect((await response.json()).data).toEqual({
      version: 1,
      taskId,
      siteKey: expectedSiteKey,
      previousPlan: null,
      impactVerdicts: [],
    });
  });

  it("rejects a non-executor, stale context, and a completed Task", async () => {
    const taskId = await createRunning(own, pageUrl);
    await prisma.task.update({
      where: { id: taskId },
      data: { assigneeId: otherCoworkerId },
    });
    expect(
      (await read(taskId, own, { ...worker, coworkerId: otherCoworkerId }))
        .status,
    ).toBe(403);
    await prisma.task.update({
      where: { id: taskId },
      data: { assigneeId: ids.executor },
    });
    expect(
      (await read(taskId, { ...own, ownerId: foreign.ownerId })).status,
    ).toBe(409);
    await prisma.task.update({
      where: { id: taskId },
      data: { status: "COMPLETED" },
    });
    expect((await read(taskId)).status).toBe(409);
  });
});
