import { randomUUID } from "node:crypto";
import { TaskStatus } from "@sokosumi/database";
import { createPrismaClient } from "@sokosumi/database/client";
import {
  CORE_API_ERROR_KINDS,
  seoFullAuditPrice,
  seoTaskRequestPacket,
} from "@sokosumi/utils";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { getEnv } from "@/config/env";
import {
  parsePublicSeoArtifact,
  publicSeoPayloadSchema,
} from "@/helpers/project-seo-report";
import prisma from "@/lib/db/prisma";
import { createSeoWorkspaceRouter } from "@/routes/v1/projects/[id]/seo";
import mountTaskEvents from "@/routes/v1/tasks/[id]/events/post";
import type { SeoActor } from "@/schemas/project-seo.schema";
import { testSchemaNames } from "@/test/split-layout";
import { focusedReport, legacyReport } from "@/test-fixtures/project-seo";
import {
  createTaskScheduleTestApp,
  jsonRequest,
} from "@/test-fixtures/task-schedule-app";
import {
  addProjectSeoPage,
  getProjectSeoWorkspace,
} from "./project-seo.service";
import {
  activeSeoAnalyses,
  seoTaskHoldsSlot,
} from "./project-seo-analysis-concurrency";
import { seoCheckSummary } from "./project-seo-check-summary";
import { listSeoAudits } from "./seo-audit.service";

vi.mock("@/middleware/auth", async (original) => ({
  ...(await original<typeof import("@/middleware/auth")>()),
  authMiddleware: (await import("@/test-fixtures/auth-middleware"))
    .stubAuthMiddleware,
}));
vi.mock("@/clients/composio.client", async (original) => ({
  ...(await original<typeof import("@/clients/composio.client")>()),
  getComposio: () => ({}),
}));
vi.mock("@vercel/functions", async (original) => ({
  ...(await original<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));
// A hook between the slot read and every later read of the workspace.
const slotRead = vi.hoisted(() => ({
  after: undefined as (() => Promise<unknown>) | undefined,
}));
vi.mock("./project-seo-analysis-concurrency", async (original) => {
  const actual =
    await original<typeof import("./project-seo-analysis-concurrency")>();
  return {
    ...actual,
    activeSeoAnalyses: async (
      ...args: Parameters<typeof actual.activeSeoAnalyses>
    ) => {
      const rows = await actual.activeSeoAnalyses(...args);
      const after = slotRead.after;
      slotRead.after = undefined;
      await after?.();
      return rows;
    },
  };
});
// The flow publishes over Ably; the test env has no real key.
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);

const url = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  url?.startsWith("postgres");
const mainnet =
  enabled && url
    ? createPrismaClient(url, {
        schema: testSchemaNames().DATABASE_SCHEMA_MAINNET,
      })
    : null;

afterAll(async () => {
  await mainnet?.$disconnect();
});

function networkDatabase() {
  if (!mainnet) throw new Error("Missing integration database");
  return mainnet;
}

const CREDIT = 10n ** 10n;
const userId = randomUUID(),
  workspaceId = randomUUID(),
  auditId = randomUUID(),
  vendorId = randomUUID(),
  coworkerId = randomUUID();
const actor: SeoActor = {
  owner: { kind: "audit", id: auditId },
  userId,
  workspaceId,
  organizationId: null,
};
const env = getEnv();
const previousExecutor = env.SEO_ANALYSIS_EXECUTOR,
  previousDispatch = env.SEO_ANALYSIS_DISPATCH_ENABLED;
const pages = {
  // Added before its focus page, so the stored order alone would put it first.
  aPricing: "https://a.example.test/pricing",
  aHome: "https://a.example.test/",
  bHome: "https://b.example.test/",
  cHome: "https://c.example.test/",
};
const ids: Record<keyof typeof pages, string> = {
  aPricing: "",
  aHome: "",
  bHome: "",
  cHome: "",
};

async function setBalance(credits: bigint) {
  await networkDatabase().creditBucket.deleteMany({ where: { userId } });
  if (credits === 0n) return;
  const topUp = await networkDatabase().transaction.create({
    data: { amount: credits * CREDIT, userId },
    select: { id: true },
  });
  await networkDatabase().creditBucket.create({
    data: { amount: credits * CREDIT, userId, sourceTransactionId: topUp.id },
  });
}

const app = () =>
  createTaskScheduleTestApp(
    (root) => root.route("/audits/:id", createSeoWorkspaceRouter("audit")),
    { actor: "user", userId, role: "user", organizationId: null },
    { workspaceId, userId, organizationId: null },
  );
const request = (body: Record<string, unknown>) =>
  app().request(
    `http://localhost/audits/${auditId}/analyses`,
    jsonRequest("POST", body),
  );
const fullAudit = (extra: Record<string, unknown> = {}) => ({
  kind: "audit_full",
  fullAuditPrice: seoFullAuditPrice(),
  allowLimitedAudit: true,
  pageIds: [ids.aPricing, ids.aHome, ids.bHome, ids.cHome],
  primaryPageIds: [ids.aHome, ids.bHome],
  countryCode: "US",
  languageCode: "en",
  idempotencyKey: randomUUID(),
  ...extra,
});
const analyses = () =>
  prisma.projectSeoAnalysis.findMany({
    where: { auditId },
    orderBy: { createdAt: "asc" },
  });
type FindManyCall = {
  args: { where?: unknown; select?: { request?: boolean } } | undefined;
  result: Promise<unknown>;
};
/** The `findMany` calls of a model, also those inside the workspace's snapshot transaction. */
function spyFindMany(model: "projectSeoObservation" | "projectSeoAnalysis") {
  const calls: FindManyCall[] = [];
  const record =
    (findMany: (args: FindManyCall["args"]) => Promise<unknown>) =>
    (args: FindManyCall["args"]) => {
      const result = findMany(args);
      calls.push({ args, result });
      return result;
    };
  const wrap = <T extends object>(client: T): T =>
    new Proxy(client, {
      get: (target, key) => {
        const value = Reflect.get(target, key) as object;
        return key === model
          ? new Proxy(value, {
              get: (delegate, name) =>
                name === "findMany"
                  ? record(Reflect.get(delegate, name).bind(delegate))
                  : Reflect.get(delegate, name),
            })
          : value;
      },
    });
  const transaction = prisma.$transaction.bind(prisma);
  const inSnapshot = vi
    .spyOn(prisma, "$transaction")
    .mockImplementation(((callback: unknown, options: unknown) =>
      typeof callback === "function"
        ? transaction(
            (tx) => callback(wrap(tx)),
            options as Parameters<typeof transaction>[1],
          )
        : transaction(callback as never)) as never);
  const delegate = prisma[model] as unknown as {
    findMany: (args: FindManyCall["args"]) => Promise<unknown>;
  };
  // Bound before the spy replaces it, so the spy calls the real read.
  const findMany = record(delegate.findMany.bind(delegate));
  const direct = vi.spyOn(delegate, "findMany").mockImplementation(findMany);
  return {
    calls,
    [Symbol.dispose]() {
      inSnapshot.mockRestore();
      direct.mockRestore();
    },
  };
}
const storedPageUrls = (request: unknown) =>
  (request as { pageUrls: string[] }).pageUrls;

describe.skipIf(!enabled)("SEO focus-page full audits", () => {
  beforeAll(async () => {
    env.SEO_ANALYSIS_DISPATCH_ENABLED = true;
    env.SEO_ANALYSIS_EXECUTOR = {
      coworkerId,
      workspaceId,
      ownerId: userId,
      organizationId: null,
      canUsePaidSearchData: true,
      canSchedule: true,
    };
    await prisma.user.create({
      data: {
        id: userId,
        name: "SEO batch owner",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        workspace: { create: { id: workspaceId } },
      },
    });
    await prisma.seoAudit.create({
      data: { id: auditId, workspaceId, createdById: userId, name: "Batch" },
    });
    await prisma.vendor.create({
      data: {
        id: vendorId,
        slug: vendorId,
        name: "SEO batch vendor",
        trustTier: "FIRST_PARTY",
      },
    });
    await prisma.coworker.create({
      data: {
        id: coworkerId,
        slug: coworkerId,
        name: "SEO checks",
        vendorId,
        isWhitelisted: true,
        capabilities: ["tasks"],
      },
    });
    for (const key of Object.keys(pages) as (keyof typeof pages)[])
      ids[key] = (
        await addProjectSeoPage(actor, {
          url: pages[key],
          relationship: key === "aPricing" ? "related" : "primary",
        })
      ).id;
  });
  beforeEach(async () => {
    await prisma.projectSeoObservation.deleteMany({ where: { auditId } });
    await prisma.projectSeoAnalysis.deleteMany({ where: { auditId } });
    await prisma.task.deleteMany({ where: { workspaceId } });
    await setBalance(1_500n);
  });
  afterAll(async () => {
    env.SEO_ANALYSIS_EXECUTOR = previousExecutor;
    env.SEO_ANALYSIS_DISPATCH_ENABLED = previousDispatch;
    await prisma.task.deleteMany({ where: { workspaceId } });
    await networkDatabase().creditBucket.deleteMany({ where: { userId } });
    await networkDatabase().transaction.deleteMany({ where: { userId } });
    await prisma.workspace.delete({ where: { id: workspaceId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.coworker.deleteMany({ where: { vendorId } });
    await prisma.vendor.delete({ where: { id: vendorId } });
  });

  it("starts one full audit per focus page and one page check for the other site", async () => {
    const response = await request(fullAudit());
    expect(response.status).toBe(200);
    const rows = await analyses();
    expect(rows.map((row) => row.kind).sort()).toEqual([
      "audit_full",
      "audit_full",
      "page_check",
    ]);
    const byFocus = (pageId: string) =>
      rows.find(
        (row) =>
          (row.request as { batch?: { focusPageId?: string } }).batch
            ?.focusPageId === pageId,
      );
    // The focus page leads its packet, although the related page was added first.
    expect(storedPageUrls(byFocus(ids.aHome)?.request)).toEqual([
      pages.aHome,
      pages.aPricing,
    ]);
    expect(byFocus(ids.aHome)?.pageIds).toEqual([ids.aHome, ids.aPricing]);
    expect(storedPageUrls(byFocus(ids.bHome)?.request)).toEqual([pages.bHome]);
    const check = rows.find((row) => row.kind === "page_check");
    expect(storedPageUrls(check?.request)).toEqual([pages.cHome]);
    expect(rows.every((row) => row.taskId)).toBe(true);
    const batchIds = new Set(
      rows.map((row) => (row.request as { batch: { id: string } }).batch.id),
    );
    expect(batchIds.size).toBe(1);

    const workspace = (await response.json()).data as {
      analyses: { kind: string; batchId?: string; primaryPageId?: string }[];
    };
    const [batchId] = batchIds;
    expect(
      workspace.analyses
        .map(({ kind, batchId, primaryPageId }) => ({
          kind,
          batchId,
          primaryPageId,
        }))
        .sort((a, b) =>
          `${a.kind}${a.primaryPageId}`.localeCompare(
            `${b.kind}${b.primaryPageId}`,
          ),
        ),
    ).toEqual(
      [
        { kind: "audit_full", batchId, primaryPageId: ids.aHome },
        { kind: "audit_full", batchId, primaryPageId: ids.bHome },
        { kind: "page_check", batchId, primaryPageId: undefined },
      ].sort((a, b) =>
        `${a.kind}${a.primaryPageId}`.localeCompare(
          `${b.kind}${b.primaryPageId}`,
        ),
      ),
    );
  });

  it("tells each audit of one host to leave the other focus pages of that host to their own audit", async () => {
    await setBalance(2_250n);
    const response = await request(
      fullAudit({ primaryPageIds: [ids.aHome, ids.aPricing, ids.bHome] }),
    );
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(
      200,
    );
    const rows = await analyses();
    const excludedBy = async (pageId: string) => {
      const row = rows.find(
        (item) =>
          (item.request as { batch?: { focusPageId?: string } }).batch
            ?.focusPageId === pageId,
      );
      const task = await prisma.task.findUniqueOrThrow({
        where: { id: row!.taskId! },
      });
      const packet = seoTaskRequestPacket(task.description ?? "", "seo_audit");
      return {
        stored: (row!.request as { excludePageUrls?: string[] })
          .excludePageUrls,
        sent: (packet as { excludePageUrls?: string[] }).excludePageUrls,
      };
    };
    // The worker would add the sibling focus page by itself, and the owner would pay for it twice.
    expect(await excludedBy(ids.aHome)).toEqual({
      stored: [pages.aPricing],
      sent: [pages.aPricing],
    });
    expect(await excludedBy(ids.aPricing)).toEqual({
      stored: [pages.aHome],
      sent: [pages.aHome],
    });
    expect(await excludedBy(ids.bHome)).toEqual({
      stored: undefined,
      sent: undefined,
    });
  });

  it("lets the worker start and settle every child Task of a batch", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const rows = await analyses();
    const worker = createTaskScheduleTestApp(
      mountTaskEvents,
      { actor: "coworker", coworkerId, vendorId, trustTier: "FIRST_PARTY" },
      null,
    );
    const expectedContext = {
      ownerId: userId,
      organizationId: null,
      workspaceId,
    };
    const post = (taskId: string, path: string, body: object) =>
      worker.request(
        `http://localhost/${taskId}/events${path}`,
        jsonRequest("POST", { expectedContext, ...body }),
      );
    for (const row of rows) {
      const start = await post(row.taskId!, "/context-v1", {
        status: "RUNNING",
      });
      expect(start.status, JSON.stringify(await start.clone().json())).toBe(
        201,
      );
    }
    const fullAuditCost = {
      version: 1,
      gatewayMicroUsd: 0,
      directModelMicroUsd: 0,
      dataForSeoMicroUsd: 0,
      otherApiMicroUsd: 0,
    };
    const debits = () =>
      networkDatabase().transaction.findMany({
        where: { userId, amount: { lt: 0 } },
        select: { id: true, amount: true },
      });
    let previousDebits = await debits();
    for (const row of rows.filter((item) => item.kind === "audit_full")) {
      expect(
        (
          await post(row.taskId!, "/seo-settlement-v1", {
            status: "COMPLETED",
            credits: 750,
            fullAuditCost,
          })
        ).status,
      ).toBe(201);
      const currentDebits = await debits();
      const previousIds = new Set(previousDebits.map(({ id }) => id));
      expect(
        currentDebits
          .filter(({ id }) => !previousIds.has(id))
          .map(({ amount }) => amount),
      ).toEqual([-750n * CREDIT]);
      previousDebits = currentDebits;
    }
    const check = rows.find((item) => item.kind === "page_check");
    expect(
      (await post(check!.taskId!, "/context-v1", { status: "COMPLETED" }))
        .status,
    ).toBe(201);
    expect((await debits()).map(({ id }) => id).sort()).toEqual(
      previousDebits.map(({ id }) => id).sort(),
    );
    expect(
      (
        await prisma.task.findMany({
          where: { workspaceId },
          select: { status: true },
        })
      ).map((task) => task.status),
    ).toEqual(["COMPLETED", "COMPLETED", "COMPLETED"]);
    const settled = await analyses();
    for (const row of settled.filter((item) => item.kind === "audit_full"))
      expect(row.request).toMatchObject({
        fullAuditCost,
        batch: (
          rows.find((item) => item.id === row.id)?.request as {
            batch: unknown;
          }
        ).batch,
      });
  });

  const [finding] = parsePublicSeoArtifact(legacyReport()).findings;
  /** A saved result of a batch check that reports these pages. */
  const saved = (
    row: { kind: string; taskId: string | null; pageIds: string[] },
    pageUrls: string[],
    findings: unknown[],
    observedAt: string,
  ) => ({
    id: randomUUID(),
    auditId,
    source: "seo_coworker",
    kind: row.kind,
    sourceKey: randomUUID(),
    sourceTaskId: row.taskId,
    pageIds: row.pageIds,
    artifactHash: randomUUID(),
    payload: parsePublicSeoArtifact({
      ...focusedReport(),
      observedAt,
      scope: { ...focusedReport().scope, pageUrls },
      checks: pageUrls.map((pageUrl) => ({
        ...focusedReport().checks[0],
        id: `title:${pageUrl}`,
        pageUrl,
      })),
      findings,
    }),
    observedAt: new Date(observedAt),
  });
  const focusOf = (row: { request: unknown }) =>
    (row.request as { batch: { focusPageId?: string } }).batch.focusPageId;
  const issuesOf = async (analysisId: string, pageIds: string[]) =>
    (
      await getProjectSeoWorkspace(actor, { pageIds })
    ).analysisBatches?.[0]?.checks.find(
      (check) => check.analysisId === analysisId,
    )?.issues;

  it("counts no issues for a full audit whose report skipped one of its pages", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const aAudit = (await analyses()).find(
      (row) => focusOf(row) === ids.aHome,
    )!;
    expect(aAudit.pageIds).toContain(ids.aPricing);
    // The pricing page timed out: the report names the home page alone, and finds nothing there.
    await prisma.projectSeoObservation.createMany({
      data: [saved(aAudit, [pages.aHome], [], "2026-11-02T12:00:00.000Z")],
    });
    expect(await issuesOf(aAudit.id, [ids.aHome])).toBeNull();
  });

  it("counts the private Search Console issues of a full audit as its runs row does", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const aAudit = (await analyses()).find(
      (row) => focusOf(row) === ids.aHome,
    )!;
    const report = saved(
      aAudit,
      [pages.aHome, pages.aPricing],
      [],
      "2026-11-02T12:00:00.000Z",
    );
    await prisma.projectSeoObservation.createMany({
      data: [
        report,
        {
          id: randomUUID(),
          auditId,
          source: "seo_worker",
          kind: "index_triage",
          sourceKey: randomUUID(),
          sourceTaskId: aAudit.taskId,
          ownerId: userId,
          visibility: "PRIVATE",
          pageIds: aAudit.pageIds,
          artifactHash: randomUUID(),
          observedAt: new Date("2026-11-02T12:05:00.000Z"),
          payload: {
            version: 1,
            taskId: aAudit.taskId,
            receiptHash: "a".repeat(64),
            checkedAt: "2026-11-02T12:05:00.000Z",
            assessments: [
              {
                pageUrl: pages.aHome,
                status: "issue",
                report: true,
                reason: "Not indexed",
                suggestedFix: "Request indexing",
                evidence: [],
              },
            ],
          },
        },
      ],
    });
    const shown = await getProjectSeoWorkspace(actor, { pageIds: [ids.aHome] });
    expect(
      shown.runs?.find((run) => run.observationId === report.id)?.issues,
    ).toBe(1);
    expect(
      shown.analysisBatches?.[0]?.checks.find(
        (check) => check.analysisId === aAudit.id,
      )?.issues,
    ).toBe(1);
    // A sibling read: the page filter shows another check of the batch.
    expect(await issuesOf(aAudit.id, [ids.cHome])).toBe(1);
  });

  it("marks the run of a batch page check outside the period in view", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const rows = await analyses();
    const aAudit = rows.find((row) => focusOf(row) === ids.aHome)!;
    const check = rows.find((row) => row.kind === "page_check")!;
    const audit = saved(
      aAudit,
      [pages.aHome, pages.aPricing],
      [],
      "2026-11-02T12:00:00.000Z",
    );
    const checked = saved(check, [pages.cHome], [], "2026-11-03T12:00:00.000Z");
    await prisma.projectSeoObservation.createMany({ data: [audit, checked] });

    const { runs } = await getProjectSeoWorkspace(actor, {
      pageIds: [ids.aHome, ids.cHome],
      to: "2026-11-02",
    });
    expect(
      runs
        ?.map(({ observationId, batchPageCheck }) => ({
          observationId,
          batchPageCheck,
        }))
        .sort((a, b) => a.observationId.localeCompare(b.observationId)),
    ).toEqual(
      [
        { observationId: audit.id, batchPageCheck: undefined },
        { observationId: checked.id, batchPageCheck: true },
      ].sort((a, b) => a.observationId.localeCompare(b.observationId)),
    );
  });

  it("retains the batch and its free page check after 50 newer analyses", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const rows = await analyses();
    const check = rows.find((row) => row.kind === "page_check")!;
    const report = saved(check, [pages.cHome], [], "2026-11-03T12:00:00.000Z");
    await prisma.projectSeoObservation.create({ data: report });

    const newest = Math.max(...rows.map((row) => row.createdAt.getTime()));
    await prisma.projectSeoAnalysis.createMany({
      data: Array.from({ length: 50 }, (_, index) => ({
        auditId,
        idempotencyKey: randomUUID(),
        requestHash: randomUUID(),
        kind: "page_check",
        status: "completed",
        pageIds: [ids.cHome],
        request: {},
        requestedBy: userId,
        createdAt: new Date(newest + index + 1),
      })),
    });

    const workspace = await getProjectSeoWorkspace(actor, {
      pageIds: [ids.cHome],
    });
    expect(workspace.analyses).toHaveLength(50);
    expect(workspace.analyses.map((row) => row.id)).not.toContain(check.id);
    expect(workspace.analysisBatches).toHaveLength(1);
    expect(workspace.analysisBatches?.[0]?.checks).toHaveLength(rows.length);
    expect(workspace.runs).toContainEqual(
      expect.objectContaining({
        observationId: report.id,
        batchPageCheck: true,
      }),
    );
  });

  it("reads every check of a batch when the page filter shows only one of them", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const rows = await analyses();
    const aAudit = rows.find((row) => focusOf(row) === ids.aHome)!;
    const bAudit = rows.find((row) => focusOf(row) === ids.bHome)!;
    const check = rows.find((row) => row.kind === "page_check")!;
    await prisma.task.update({
      where: { id: bAudit.taskId! },
      data: { status: "FAILED" },
    });
    await prisma.projectSeoObservation.createMany({
      data: [
        saved(
          aAudit,
          [pages.aHome, pages.aPricing],
          [{ ...finding, pageUrl: pages.aHome }],
          "2026-11-02T12:00:00.000Z",
        ),
        saved(check, [pages.cHome], [], "2026-11-03T12:00:00.000Z"),
      ],
    });
    await prisma.projectSeoAnalysis.updateMany({
      where: { id: { in: [aAudit.id, check.id] } },
      data: { status: "completed" },
    });

    const workspace = await getProjectSeoWorkspace(actor, {
      pageIds: [ids.aHome, ids.aPricing],
      to: "2026-11-02",
    });
    const [batch] = workspace.analysisBatches ?? [];
    expect(workspace.analysisBatches).toHaveLength(1);
    expect(batch?.state).toBe("partial");
    expect(
      batch?.checks
        .map(({ analysisId, status, savedAt, issues }) => ({
          analysisId,
          status,
          savedAt,
          issues,
        }))
        .sort((a, b) => a.analysisId.localeCompare(b.analysisId)),
    ).toEqual(
      [
        {
          analysisId: aAudit.id,
          status: "completed",
          savedAt: "2026-11-02T12:00:00.000Z",
          issues: 1,
        },
        {
          analysisId: bAudit.id,
          status: "failed",
          savedAt: null,
          issues: null,
        },
        {
          analysisId: check.id,
          status: "completed",
          savedAt: "2026-11-03T12:00:00.000Z",
          issues: 0,
        },
      ].sort((a, b) => a.analysisId.localeCompare(b.analysisId)),
    );
  });

  it("summarises a check without a stored summary from the Report the workspace load parsed", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const rows = await analyses();
    const aAudit = rows.find((row) => focusOf(row) === ids.aHome)!;
    const check = rows.find((row) => row.kind === "page_check")!;
    await prisma.projectSeoObservation.createMany({
      data: [
        saved(
          aAudit,
          [pages.aHome, pages.aPricing],
          [{ ...finding, pageUrl: pages.aHome }],
          "2026-11-02T12:00:00.000Z",
        ),
        saved(check, [pages.cHome], [], "2026-11-03T12:00:00.000Z"),
      ],
    });
    await prisma.projectSeoAnalysis.updateMany({
      where: { id: { in: [aAudit.id, check.id] } },
      data: { status: "completed" },
    });
    using parse = vi.spyOn(publicSeoPayloadSchema, "safeParse");
    const workspace = await getProjectSeoWorkspace(actor, {
      pageIds: [ids.aHome, ids.aPricing],
    });
    const parsesOf = (observedAt: string) =>
      parse.mock.calls.filter(
        ([payload]) =>
          (payload as { observedAt?: string } | null)?.observedAt ===
          observedAt,
      ).length;
    // The audit is in view: the load parsed it, the batch summary reads that. The page check is not: one parse.
    expect(parsesOf("2026-11-02T12:00:00.000Z")).toBe(1);
    expect(parsesOf("2026-11-03T12:00:00.000Z")).toBe(1);
    expect(
      workspace.analysisBatches?.[0]?.checks.find(
        (row) => row.analysisId === aAudit.id,
      )?.issues,
    ).toBe(1);
  });

  it("reads the facts of a check from its import summary without its payload, private issues only where they show", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const rows = await analyses();
    const aAudit = rows.find((row) => focusOf(row) === ids.aHome)!;
    const check = rows.find((row) => row.kind === "page_check")!;
    const reports = [
      {
        row: aAudit,
        result: saved(
          aAudit,
          [pages.aHome, pages.aPricing],
          [{ ...finding, pageUrl: pages.aHome }],
          "2026-11-02T12:00:00.000Z",
        ),
        scope: new Set([pages.aHome, pages.aPricing]),
      },
      {
        row: check,
        result: saved(check, [pages.cHome], [], "2026-11-03T12:00:00.000Z"),
        scope: new Set([pages.cHome]),
      },
    ];
    await prisma.projectSeoObservation.createMany({
      data: [
        ...reports.map(({ result }) => result),
        {
          id: randomUUID(),
          auditId,
          source: "seo_worker",
          kind: "index_triage",
          sourceKey: randomUUID(),
          sourceTaskId: aAudit.taskId,
          ownerId: userId,
          visibility: "PRIVATE",
          pageIds: aAudit.pageIds,
          artifactHash: randomUUID(),
          observedAt: new Date("2026-11-02T12:05:00.000Z"),
          payload: {
            version: 1,
            taskId: aAudit.taskId,
            receiptHash: "a".repeat(64),
            checkedAt: "2026-11-02T12:05:00.000Z",
            assessments: [
              {
                pageUrl: pages.aPricing,
                status: "issue",
                report: true,
                reason: "Not indexed",
                suggestedFix: "Request indexing",
                evidence: [],
              },
            ],
          },
        },
      ],
    });
    // The page filter shows the page check: the full audit is a sibling whose payload the workspace did not load.
    const facts = async (includePrivateIndexing: boolean) =>
      (
        await getProjectSeoWorkspace(
          actor,
          { pageIds: [ids.cHome] },
          { includePrivateIndexing },
        )
      ).analysisBatches?.[0]?.checks
        .map(({ analysisId, savedAt, issues }) => ({
          analysisId,
          savedAt,
          issues,
        }))
        .sort((a, b) => a.analysisId.localeCompare(b.analysisId));
    const fromPayload = await facts(true);
    const fromPayloadPublic = await facts(false);
    expect(
      fromPayload?.find((row) => row.analysisId === aAudit.id)?.issues,
    ).toBe(2);
    expect(
      fromPayloadPublic?.find((row) => row.analysisId === aAudit.id)?.issues,
    ).toBe(1);
    for (const { result, scope } of reports)
      await prisma.projectSeoObservation.update({
        where: { id: result.id },
        data: { checkSummary: seoCheckSummary(result.payload, scope)! },
      });
    using findObservations = spyFindMany("projectSeoObservation");

    expect(await facts(true)).toEqual(fromPayload);
    expect(await facts(false)).toEqual(fromPayloadPublic);
    const payloadReads = () =>
      findObservations.calls.filter(({ args }) =>
        reports.some(({ result }) =>
          JSON.stringify(args?.where ?? null).includes(result.id),
        ),
      );
    expect(payloadReads()).toEqual([]);
    // A summary of other pages than the check's own counts other pages: the payload answers instead.
    await prisma.projectSeoObservation.update({
      where: { id: reports[0]!.result.id },
      data: {
        checkSummary: seoCheckSummary(
          reports[0]!.result.payload,
          new Set([pages.aHome]),
        )!,
      },
    });
    expect(await facts(true)).toEqual(fromPayload);
    expect(payloadReads()).toHaveLength(1);
    // A summary that names one of the two pages twice counts one page: the payload answers too.
    const onePage = seoCheckSummary(
      reports[0]!.result.payload,
      new Set([pages.aHome]),
    )!;
    await prisma.projectSeoObservation.update({
      where: { id: reports[0]!.result.id },
      data: {
        checkSummary: {
          ...onePage,
          scopeUrls: [onePage.scopeUrls[0]!, onePage.scopeUrls[0]!],
        },
      },
    });
    expect(await facts(true)).toEqual(fromPayload);
    expect(payloadReads()).toHaveLength(2);
  });

  it("reads only checks of a batch for the saved results outside the analyses in view", async () => {
    await setBalance(3_000n);
    const single = await request(
      fullAudit({
        primaryPageIds: undefined,
        pageIds: [ids.aPricing, ids.aHome],
      }),
    );
    expect(single.status).toBe(200);
    const [audit] = await analyses();
    await prisma.task.update({
      where: { id: audit!.taskId! },
      data: { status: "COMPLETED" },
    });
    await prisma.projectSeoAnalysis.update({
      where: { id: audit!.id },
      data: { status: "completed" },
    });
    expect((await request(fullAudit())).status).toBe(200);
    const rows = await analyses();
    const check = rows.find((row) => row.kind === "page_check")!;
    // Both saved results show under the page filter; their analyses fall out of the newest 50.
    await prisma.projectSeoObservation.createMany({
      data: [
        saved(
          { ...audit!, pageIds: [ids.cHome] },
          [pages.cHome],
          [],
          "2026-11-02T12:00:00.000Z",
        ),
        saved(check, [pages.cHome], [], "2026-11-03T12:00:00.000Z"),
      ],
    });
    const newest = Math.max(...rows.map((row) => row.createdAt.getTime()));
    await prisma.projectSeoAnalysis.createMany({
      data: Array.from({ length: 50 }, (_, index) => ({
        auditId,
        idempotencyKey: randomUUID(),
        requestHash: randomUUID(),
        kind: "page_check",
        status: "completed",
        pageIds: [ids.cHome],
        request: {},
        requestedBy: userId,
        createdAt: new Date(newest + index + 1),
      })),
    });
    using findAnalyses = spyFindMany("projectSeoAnalysis");

    const workspace = await getProjectSeoWorkspace(actor, {
      pageIds: [ids.cHome],
    });

    expect(workspace.analysisBatches).toHaveLength(1);
    const call = findAnalyses.calls.find(
      ({ args }) => args?.select?.request === true,
    );
    expect(call).toBeDefined();
    const read = (await call!.result) as { request: unknown }[];
    expect(read).toHaveLength(1);
    expect(read[0]?.request).toHaveProperty("batch");
  });

  it("tells the Audit list that a sibling of a finished newest check holds the slot", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const rows = await analyses();
    const running = rows.find((row) => row.kind === "audit_full")!;
    await prisma.projectSeoAnalysis.updateMany({
      where: { auditId },
      data: { status: "completed" },
    });
    await prisma.task.updateMany({
      where: { workspaceId, id: { not: running.taskId! } },
      data: { status: "COMPLETED" },
    });
    await prisma.task.update({
      where: { id: running.taskId! },
      data: { status: "RUNNING" },
    });
    const listed = async () =>
      (await listSeoAudits(actor, {})).audits.find(
        (audit) => audit.id === auditId,
      );

    expect(await listed()).toMatchObject({
      lastCheck: { status: "completed" },
      hasActiveCheck: true,
      activeCheckNeedsAttention: false,
    });
    await prisma.task.update({
      where: { id: running.taskId! },
      data: { archivedAt: new Date() },
    });
    expect(await listed()).toMatchObject({ hasActiveCheck: false });
  });

  it("fails the open checks of archived Tasks on every surface", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    await prisma.task.updateMany({
      where: { workspaceId },
      data: { status: "RUNNING", archivedAt: new Date() },
    });
    const checkIds = (await analyses()).map((row) => row.id);

    const workspace = await getProjectSeoWorkspace(actor);
    const { audits } = await listSeoAudits(actor, {});

    expect(workspace.activeCheck).toBeNull();
    const [batch] = workspace.analysisBatches ?? [];
    expect(batch?.state).toBe("failed");
    expect(batch?.checks.map(({ status }) => status)).toEqual(
      checkIds.map(() => "failed"),
    );
    expect(
      workspace.analyses
        .filter((row) => checkIds.includes(row.id))
        .map(({ status }) => status),
    ).toEqual(checkIds.map(() => "failed"));
    expect(
      workspace.timeline
        .filter((row) => row.kind === "check")
        .map(({ status }) => status),
    ).toEqual(checkIds.map(() => "failed"));
    expect(
      audits.find((audit) => audit.id === auditId)?.lastCheck,
    ).toMatchObject({ status: "failed" });
  });

  it("fails an open check whose Task was archived", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const rows = await analyses();
    const bAudit = rows.find((row) => focusOf(row) === ids.bHome)!;
    await prisma.task.updateMany({
      where: { workspaceId },
      data: { status: "RUNNING" },
    });
    await prisma.task.update({
      where: { id: bAudit.taskId! },
      data: { archivedAt: new Date() },
    });

    const workspace = await getProjectSeoWorkspace(actor, {
      pageIds: [ids.aHome],
    });

    const [batch] = workspace.analysisBatches ?? [];
    expect(batch?.state).toBe("running");
    expect(
      batch?.checks.map(({ analysisId, status }) => [
        analysisId === bAudit.id,
        status,
      ]),
    ).toEqual(
      expect.arrayContaining([
        [true, "failed"],
        [false, "running"],
        [false, "running"],
      ]),
    );
  });

  it("skips the report payload query when the batch has no saved results", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    using findObservations = spyFindMany("projectSeoObservation");

    const workspace = await getProjectSeoWorkspace(actor, {
      pageIds: [ids.aHome],
    });

    expect(workspace.analysisBatches?.[0]?.checks).toHaveLength(3);
    expect(findObservations.calls.length).toBeGreaterThan(0);
    expect(findObservations.calls.map(({ args }) => args)).not.toContainEqual({
      where: { id: { in: [] } },
    });
  });

  it("uses the same newest Task report under every page filter", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const audit = (await analyses()).find((row) => focusOf(row) === ids.aHome)!;
    const earlier = saved(
      audit,
      [pages.aHome, pages.aPricing],
      [{ ...finding, pageUrl: pages.aHome }],
      "2026-11-02T12:00:00.000Z",
    );
    const latestAt = "2026-11-03T12:00:00.000Z";
    const tied = saved(
      audit,
      [pages.aHome, pages.aPricing],
      [{ ...finding, pageUrl: pages.aHome }],
      latestAt,
    );
    const winner = saved(audit, [pages.aPricing], [], latestAt);
    const createdAt = new Date(latestAt);
    await prisma.projectSeoObservation.createMany({
      data: [
        earlier,
        { ...tied, createdAt: new Date(earlier.observedAt) },
        {
          ...tied,
          id: "00000000-0000-4000-8000-000000000001",
          sourceKey: randomUUID(),
          artifactHash: randomUUID(),
          createdAt,
        },
        {
          ...winner,
          id: "00000000-0000-4000-8000-000000000002",
          pageIds: [ids.aPricing],
          createdAt,
        },
      ],
    });

    for (const pageIds of [[ids.aHome], [ids.aPricing], [ids.cHome]]) {
      using rawRead = vi.spyOn(prisma, "$queryRaw");
      const workspace = await getProjectSeoWorkspace(actor, { pageIds });
      expect(
        workspace.analysisBatches?.[0]?.checks.find(
          (check) => check.analysisId === audit.id,
        ),
      ).toMatchObject({ savedAt: latestAt, issues: null });
      // PostgreSQL picks the newest file of each Task: four files of one Task come back as one row.
      const idReads = (
        (await Promise.all(
          rawRead.mock.results.map((result) => result.value),
        )) as { id: string; sourceTaskId?: string }[][]
      ).flatMap((rows) =>
        rows.some((row) => Object.hasOwn(row, "sourceTaskId"))
          ? [rows.map(({ id, sourceTaskId }) => ({ id, sourceTaskId }))]
          : [],
      );
      expect(idReads).toEqual([
        [
          {
            id: "00000000-0000-4000-8000-000000000002",
            sourceTaskId: audit.taskId,
          },
        ],
      ]);
    }
  });

  it("reports the check in flight under any page filter, also past three hours, and starts a new one beside it", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const rows = await analyses();
    const check = rows.find((row) => row.kind === "page_check")!;
    const audits = rows.filter((row) => row.kind === "audit_full");
    await prisma.task.updateMany({
      where: { id: { in: audits.map((row) => row.taskId!) } },
      data: { status: "COMPLETED" },
    });
    await prisma.task.update({
      where: { id: check.taskId! },
      data: { status: "READY" },
    });
    const startedAt = new Date(Date.now() - 4 * 60 * 60_000);
    await prisma.projectSeoAnalysis.update({
      where: { id: check.id },
      data: { createdAt: startedAt },
    });

    const filtered = await getProjectSeoWorkspace(actor, {
      pageIds: [ids.aHome],
    });
    expect(filtered.analyses.map((row) => row.id)).not.toContain(check.id);
    const activeCheck = {
      analysisId: check.id,
      kind: "page_check",
      status: "requested",
      pageIds: [ids.cHome],
      createdAt: startedAt.toISOString(),
      taskId: check.taskId,
      needsAttention: false,
    };
    expect(filtered.activeCheck).toEqual(activeCheck);
    const outside = await addProjectSeoPage(actor, {
      url: "https://outside.example.test/",
      relationship: "related",
    });
    const outsideBatch = await getProjectSeoWorkspace(actor, {
      pageIds: [outside.id],
    });
    expect(outsideBatch.analysisBatches).toEqual([]);
    expect(outsideBatch.activeCheck).toEqual(activeCheck);
    // A person's batch does not wait for the open check.
    expect((await request(fullAudit())).status).toBe(200);

    await prisma.task.updateMany({
      where: { workspaceId, status: { notIn: ["COMPLETED", "CANCELED"] } },
      data: { status: "CANCELED" },
    });
    expect(
      (await getProjectSeoWorkspace(actor, { pageIds: [ids.aHome] }))
        .activeCheck,
    ).toBeNull();
  });

  it("names the Task of a check that waits for its owner, only where the reader sees that Task", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const check = (await analyses()).find((row) => row.kind === "page_check")!;
    await prisma.task.updateMany({
      where: { workspaceId, id: { not: check.taskId! } },
      data: { status: "COMPLETED" },
    });
    const activeCheck = async () =>
      (await getProjectSeoWorkspace(actor, { pageIds: [ids.aHome] }))
        .activeCheck;
    await prisma.task.update({
      where: { id: check.taskId! },
      data: { status: "OUT_OF_CREDITS" },
    });
    expect(await activeCheck()).toMatchObject({
      analysisId: check.id,
      status: "requested",
      taskId: check.taskId,
      needsAttention: true,
    });
    // The batch row of the same check says the same, from its own Task read.
    const batchCheck = async () =>
      (
        await getProjectSeoWorkspace(actor, { pageIds: [ids.aHome] })
      ).analysisBatches
        ?.flatMap((batch) => batch.checks)
        .find((item) => item.analysisId === check.id);
    expect(await batchCheck()).toMatchObject({
      taskId: check.taskId,
      needsAttention: true,
    });

    // A private Task of another reader: its id and status stay hidden, the stored status speaks.
    const otherId = randomUUID();
    await prisma.user.create({
      data: {
        id: otherId,
        name: "Other reader",
        email: `${otherId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    try {
      await prisma.task.update({
        where: { id: check.taskId! },
        data: { status: "RUNNING", visibility: "PRIVATE", ownerId: otherId },
      });
      expect(await activeCheck()).toMatchObject({
        analysisId: check.id,
        status: "requested",
        taskId: null,
        needsAttention: false,
      });
      // `analyses` and `timeline` name a hidden Task on main already; the rest of the response names it nowhere.
      const {
        analyses: _analyses,
        timeline: _timeline,
        ...rest
      } = await getProjectSeoWorkspace(actor, { pageIds: [ids.aHome] });
      expect(
        rest.analysisBatches
          ?.flatMap((batch) => batch.checks)
          .find((item) => item.analysisId === check.id),
      ).toMatchObject({ taskId: null, needsAttention: false });
      expect(JSON.stringify(rest)).not.toContain(check.taskId!);
      // A hidden Task that waits for its owner says nothing either.
      await prisma.task.update({
        where: { id: check.taskId! },
        data: { status: "INPUT_REQUIRED" },
      });
      expect(await batchCheck()).toMatchObject({
        taskId: null,
        needsAttention: false,
      });
      await prisma.task.update({
        where: { id: check.taskId! },
        data: { status: "RUNNING" },
      });
    } finally {
      await prisma.task.update({
        where: { id: check.taskId! },
        data: { visibility: "PUBLIC", ownerId: userId },
      });
      await prisma.user.delete({ where: { id: otherId } });
    }
    expect(await activeCheck()).toMatchObject({
      status: "running",
      taskId: check.taskId,
      needsAttention: false,
    });
  });

  it("shows a visible check that waits for its owner before a running sibling", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const rows = await analyses();
    const check = rows.find((row) => row.kind === "page_check")!;
    const audit = rows.find((row) => row.kind === "audit_full")!;
    await prisma.task.updateMany({
      where: { workspaceId, id: { notIn: [check.taskId!, audit.taskId!] } },
      data: { status: "COMPLETED" },
    });
    await prisma.task.update({
      where: { id: audit.taskId! },
      data: { status: "RUNNING" },
    });
    await prisma.task.update({
      where: { id: check.taskId! },
      data: { status: "INPUT_REQUIRED" },
    });

    expect(
      (await getProjectSeoWorkspace(actor, { pageIds: [ids.aHome] }))
        .activeCheck,
    ).toMatchObject({
      analysisId: check.id,
      taskId: check.taskId,
      needsAttention: true,
    });
  });

  it("shows a visible check that waits for its owner before a hidden failed sibling", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const rows = await analyses();
    const check = rows.find((row) => row.kind === "page_check")!;
    const audit = rows.find((row) => row.kind === "audit_full")!;
    await prisma.task.updateMany({
      where: { workspaceId, id: { notIn: [check.taskId!, audit.taskId!] } },
      data: { status: "COMPLETED" },
    });
    await prisma.task.update({
      where: { id: check.taskId! },
      data: { status: "INPUT_REQUIRED" },
    });
    const otherId = randomUUID();
    await prisma.user.create({
      data: {
        id: otherId,
        name: "Other reader",
        email: `${otherId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    try {
      // The sibling failed and holds the slot, but its Task is private to another reader.
      await prisma.task.update({
        where: { id: audit.taskId! },
        data: { status: "RUNNING", visibility: "PRIVATE", ownerId: otherId },
      });
      await prisma.projectSeoAnalysis.update({
        where: { id: audit.id },
        data: { status: "failed", failureReason: "rejected" },
      });
      expect(
        (await getProjectSeoWorkspace(actor, { pageIds: [ids.aHome] }))
          .activeCheck,
      ).toMatchObject({
        analysisId: check.id,
        taskId: check.taskId,
        needsAttention: true,
      });
    } finally {
      await prisma.task.update({
        where: { id: audit.taskId! },
        data: { visibility: "PUBLIC", ownerId: userId },
      });
      await prisma.user.delete({ where: { id: otherId } });
    }
  });

  it.each([
    {
      write: "a rejected report",
      taskStatus: "RUNNING" as const,
      change: (check: { id: string; taskId: string }) =>
        prisma.projectSeoAnalysis.update({
          where: { id: check.id },
          data: { status: "failed", failureReason: "rejected" },
        }),
      before: { status: "running", needsAttention: false },
    },
    {
      write: "a Task that ends",
      taskStatus: "INPUT_REQUIRED" as const,
      change: (check: { id: string; taskId: string }) =>
        prisma.task.update({
          where: { id: check.taskId },
          data: { status: "FAILED" },
        }),
      before: { status: "requested", needsAttention: true },
    },
  ])(
    "reads the slot and the batch in one snapshot around $write",
    async ({ taskStatus, change, before }) => {
      expect((await request(fullAudit())).status).toBe(200);
      const row = (await analyses()).find(
        (item) => item.kind === "page_check",
      )!;
      const check = { id: row.id, taskId: row.taskId! };
      await prisma.task.updateMany({
        where: { workspaceId, id: { not: check.taskId } },
        data: { status: "COMPLETED" },
      });
      await prisma.task.update({
        where: { id: check.taskId },
        data: { status: taskStatus },
      });
      // The write commits right after the slot read, before any other read of the workspace.
      slotRead.after = () => change(check);
      const workspace = await getProjectSeoWorkspace(actor, {
        pageIds: [ids.cHome],
      });
      expect(slotRead.after).toBeUndefined();
      expect(workspace.activeCheck).toMatchObject({
        analysisId: check.id,
        ...before,
      });
      expect(
        workspace.analyses.find((item) => item.id === check.id)?.status,
      ).toBe(before.status);
      expect(
        workspace.analysisBatches
          ?.flatMap((batch) => batch.checks)
          .find((item) => item.analysisId === check.id),
      ).toMatchObject(before);
    },
  );

  it("shows a failed check whose Task stays open as the check in flight, and starts a new one beside it", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const check = (await analyses()).find((row) => row.kind === "page_check")!;
    await prisma.task.updateMany({
      where: { workspaceId, id: { not: check.taskId! } },
      data: { status: "COMPLETED" },
    });
    await prisma.task.update({
      where: { id: check.taskId! },
      data: { status: "RUNNING" },
    });
    // A rejected report fails the check; its Task stays open.
    await prisma.projectSeoAnalysis.update({
      where: { id: check.id },
      data: { status: "failed", failureReason: "rejected" },
    });

    const workspace = await getProjectSeoWorkspace(actor, {
      pageIds: [ids.aHome],
    });
    // The open Task can still deliver a report that revives the check, so it stays in flight and the reader is sent to it.
    expect(workspace.activeCheck).toMatchObject({
      analysisId: check.id,
      status: "failed",
      taskId: check.taskId,
      needsAttention: true,
    });
    expect(
      workspace.analysisBatches
        ?.flatMap((batch) => batch.checks)
        .find((item) => item.analysisId === check.id),
    ).toMatchObject({
      status: "failed",
      taskId: check.taskId,
      needsAttention: true,
    });
    expect(
      (await listSeoAudits(actor, {})).audits.find(
        (audit) => audit.id === auditId,
      ),
    ).toMatchObject({ hasActiveCheck: true, activeCheckNeedsAttention: true });
    expect((await request(fullAudit())).status).toBe(200);
  });

  it("holds the slot by one Task rule in SQL and for a Task already read", async () => {
    expect((await request(fullAudit())).status).toBe(200);
    const check = (await analyses()).find((row) => row.kind === "page_check")!;
    await prisma.task.updateMany({
      where: { workspaceId, id: { not: check.taskId! } },
      data: { status: "COMPLETED" },
    });
    for (const status of Object.values(TaskStatus))
      for (const archivedAt of [null, new Date()]) {
        const task = await prisma.task.update({
          where: { id: check.taskId! },
          data: { status, archivedAt },
          select: { status: true, archivedAt: true },
        });
        const inSql = (await activeSeoAnalyses(prisma, actor)).some(
          (row) => row.id === check.id,
        );
        expect({ status, archivedAt, holds: seoTaskHoldsSlot(task) }).toEqual({
          status,
          archivedAt,
          holds: inSql,
        });
      }
  });

  it("creates nothing new when the same request is sent again", async () => {
    const body = fullAudit();
    expect((await request(body)).status).toBe(200);
    const first = await analyses();
    expect((await request(body)).status).toBe(200);
    expect(await analyses()).toEqual(first);
    expect(await prisma.task.count({ where: { workspaceId } })).toBe(3);

    const changed = await request({
      ...body,
      primaryPageIds: [ids.aHome],
    });
    expect(changed.status).toBe(409);
    expect(await analyses()).toEqual(first);
  });

  const finishTasks = () =>
    prisma.task.updateMany({
      where: { workspaceId },
      data: { status: "COMPLETED" },
    });

  it("refuses a single audit with the key of a finished batch", async () => {
    const body = fullAudit();
    expect((await request(body)).status).toBe(200);
    await finishTasks();
    const first = await analyses();
    const single = await request(
      fullAudit({
        primaryPageIds: undefined,
        pageIds: [ids.aHome],
        idempotencyKey: body.idempotencyKey,
      }),
    );
    expect(single.status).toBe(409);
    expect(await analyses()).toEqual(first);
  });

  it("refuses a single audit that repeats the first child's own request", async () => {
    const body = fullAudit();
    expect((await request(body)).status).toBe(200);
    await finishTasks();
    const first = await analyses();
    const { primaryPageIds: _focus, ...child } = body;
    const single = await request({
      ...child,
      pageIds: [ids.aHome, ids.aPricing],
    });
    expect(single.status, await single.clone().text()).toBe(409);
    expect(await analyses()).toEqual(first);
  });

  it("replays an exact retry after the saved page group changes", async () => {
    const scope = await prisma.projectSeoScope.create({
      data: {
        auditId,
        name: "Batch group",
        pageIds: [ids.aPricing, ids.aHome, ids.bHome, ids.cHome],
      },
    });
    const body = fullAudit({
      pageIds: undefined,
      scopeId: scope.id,
      expectedScopeVersion: scope.version,
    });
    expect((await request(body)).status).toBe(200);
    const first = await analyses();
    await prisma.projectSeoScope.update({
      where: { id: scope.id },
      data: { pageIds: [ids.aHome, ids.bHome], version: { increment: 1 } },
    });
    const retry = await request(body);
    expect(retry.status, await retry.clone().text()).toBe(200);
    expect(await analyses()).toEqual(first);
  });

  it("treats LIKE wildcards in a batch key as plain characters", async () => {
    const suffix = randomUUID();
    const other = await request(
      fullAudit({
        primaryPageIds: undefined,
        pageIds: [ids.aHome],
        idempotencyKey: `aX${suffix}:other`,
      }),
    );
    expect(other.status).toBe(200);
    await finishTasks();
    for (const key of [`a_${suffix}`, `%${suffix}`]) {
      const batch = await request(fullAudit({ idempotencyKey: key }));
      expect(batch.status, await batch.clone().text()).toBe(200);
      await finishTasks();
    }
  });

  it("refuses the batch when the balance covers fewer audits than it starts", async () => {
    await setBalance(1_499n);
    const response = await request(fullAudit());
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      kind: CORE_API_ERROR_KINDS.INSUFFICIENT_BALANCE,
    });
    expect(await analyses()).toEqual([]);
    expect(await prisma.task.count({ where: { workspaceId } })).toBe(0);
  });

  it("refuses a focus page outside the selected pages", async () => {
    const response = await request(
      fullAudit({ pageIds: [ids.aHome, ids.aPricing] }),
    );
    expect(response.status).toBe(400);
    expect(await analyses()).toEqual([]);
  });

  it("refuses a focus page whose other encoding joins another focus page's audit", async () => {
    const about = await addProjectSeoPage(actor, {
      url: "https://a.example.test/about",
      relationship: "primary",
    });
    // The same page in another encoding, attached to the home page's audit. Saved before the add path reused
    // such a page, so it is written directly.
    const encoded = await prisma.projectSeoPage.create({
      data: {
        auditId,
        url: "https://a.example.test/%61bout",
        relationship: "related",
        relatedToPageId: ids.aHome,
      },
    });
    try {
      expect(encoded.id).not.toBe(about.id);
      const response = await request(
        fullAudit({
          pageIds: [ids.aHome, about.id, encoded.id],
          primaryPageIds: [ids.aHome, about.id],
        }),
      );
      expect(response.status).toBe(400);
      expect((await response.json()).message).toBe(
        "Select each audit page once, including equivalent URL encodings",
      );
      expect(await analyses()).toEqual([]);
      // The request debits no credit: a paid audit charges through its Task, so no Task means no charge.
      expect(await prisma.task.count({ where: { workspaceId } })).toBe(0);
    } finally {
      await prisma.projectSeoPage.deleteMany({
        where: { id: { in: [about.id, encoded.id] } },
      });
    }
  });

  it("refuses two focus pages that are one page in http and https", async () => {
    // A twin saved before the add path reused one: the batch must not start and charge two audits of one page.
    const twin = await prisma.projectSeoPage.create({
      data: { auditId, url: "http://b.example.test/", relationship: "primary" },
    });
    try {
      const response = await request(
        fullAudit({
          pageIds: [ids.aHome, ids.bHome, twin.id],
          primaryPageIds: [ids.aHome, ids.bHome, twin.id],
        }),
      );
      expect(response.status).toBe(400);
      expect((await response.json()).message).toBe(
        "Select each audit page once, including equivalent URL encodings",
      );
      expect(await analyses()).toEqual([]);
      expect(await prisma.task.count({ where: { workspaceId } })).toBe(0);
    } finally {
      await prisma.projectSeoPage.delete({ where: { id: twin.id } });
    }
  });

  it("adds a page in the other scheme as the saved page", async () => {
    const page = await addProjectSeoPage(actor, {
      url: "http://b.example.test/",
      relationship: "primary",
    });
    expect(page.id).toBe(ids.bHome);
    expect(
      await prisma.projectSeoPage.count({
        where: { auditId, url: { contains: "b.example.test" } },
      }),
    ).toBe(1);
  });

  it("re-adds a saved URL as that page, not as an older twin", async () => {
    const twin = await prisma.projectSeoPage.create({
      data: {
        auditId,
        url: "http://b.example.test/",
        relationship: "primary",
        createdAt: new Date("2000-01-01T00:00:00.000Z"),
      },
    });
    try {
      const page = await addProjectSeoPage(actor, {
        url: pages.bHome,
        relationship: "primary",
      });
      expect(page.id).toBe(ids.bHome);
    } finally {
      await prisma.projectSeoPage.delete({ where: { id: twin.id } });
    }
  });

  it("refuses a page goal outside the selected pages", async () => {
    const response = await request(
      fullAudit({
        pageIds: [ids.aPricing, ids.aHome, ids.bHome],
        setupGoal: { pageId: ids.cHome, expectedRevision: 0, action: null },
      }),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).message).toBe(
      "Set a goal for one of the audited pages",
    );
    expect(await analyses()).toEqual([]);
    expect(await prisma.task.count({ where: { workspaceId } })).toBe(0);
  });

  it("keeps a request without focus pages a single audit of one site", async () => {
    const single = await request(
      fullAudit({
        primaryPageIds: undefined,
        pageIds: [ids.aPricing, ids.aHome],
      }),
    );
    expect(single.status).toBe(200);
    const rows = await analyses();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe("audit_full");
    expect(rows[0]?.request).not.toHaveProperty("batch");
    // Without focus pages the stored page order decides the first page, as before.
    expect(storedPageUrls(rows[0]?.request)).toEqual([
      pages.aPricing,
      pages.aHome,
    ]);
    const workspace = (await single.json()).data as {
      analyses: Record<string, unknown>[];
    };
    expect(workspace.analyses[0]).not.toHaveProperty("batchId");

    await prisma.projectSeoAnalysis.deleteMany({ where: { auditId } });
    await prisma.task.deleteMany({ where: { workspaceId } });
    const twoSites = await request(fullAudit({ primaryPageIds: undefined }));
    expect(twoSites.status).toBe(400);
    expect((await twoSites.json()).message).toBe(
      "A full related-page audit uses pages on the same host",
    );
  });
});
