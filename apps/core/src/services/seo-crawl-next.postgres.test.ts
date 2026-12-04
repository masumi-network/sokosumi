import { randomUUID } from "node:crypto";
import type { Prisma, Task } from "@sokosumi/database";
import { createPrismaClient } from "@sokosumi/database/client";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { seoCrawlNextPrice } from "@sokosumi/utils";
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
import { publicSeoPayloadSchema } from "@/helpers/project-seo-report";
import { applyGuardedTaskStatusUpdate } from "@/helpers/task-event-charge";
import { getRestClient } from "@/lib/ably/client";
import prisma from "@/lib/db/prisma";
import { CRAWL_STEP_CHARGED_COMMENT } from "@/lib/seo/audit-settlement";
import mountTaskEvents from "@/routes/v1/tasks/[id]/events/post";
import type { SeoActor } from "@/schemas/project-seo.schema";
import { requestSeoCrawlNextSchema } from "@/schemas/seo-audit-price.schema";
import { seoSiteCrawlSchema } from "@/schemas/seo-site-crawl.schema";
import { testSchemaNames } from "@/test/split-layout";
import {
  createTaskScheduleTestApp,
  jsonRequest,
} from "@/test-fixtures/task-schedule-app";
import {
  addProjectSeoPage,
  getProjectSeoWorkspace,
} from "./project-seo.service";
import { SEO_SLOT_LEASE_MS } from "./project-seo-analysis-concurrency";
import {
  importProjectSeoAudit,
  reconcileProjectSeoTaskFile,
} from "./project-seo-import.service";
import { SEO_WORKSPACE_EVIDENCE_LIMIT } from "./project-seo-store";
import { requestSeoCrawlNext } from "./seo-crawl-next.service";
import { archiveTaskRecord } from "./task-domain-archive";

vi.mock("@/middleware/auth", async (original) => ({
  ...(await original<typeof import("@/middleware/auth")>()),
  authMiddleware: (await import("@/test-fixtures/auth-middleware"))
    .stubAuthMiddleware,
}));
vi.mock("@vercel/functions", async (original) => ({
  ...(await original<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));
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

const CREDIT = 10n ** 10n;
const SITE = "https://example.test/";
const AUDIT_CRAWL = "a".repeat(64),
  NEXT_CRAWL = "b".repeat(64);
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
const previous = {
  executor: env.SEO_ANALYSIS_EXECUTOR,
  dispatch: env.SEO_ANALYSIS_DISPATCH_ENABLED,
  crawlNext: env.SEO_CRAWL_NEXT_ENABLED,
};
let pageId: string;

const request = (continues = AUDIT_CRAWL, idempotencyKey = randomUUID()) =>
  requestSeoCrawlNextSchema.parse({
    continues,
    price: seoCrawlNextPrice(),
    idempotencyKey,
  });

/** A stored crawl, as the import writes it. */
async function storeCrawl(
  kind: "audit_full" | "crawl_next",
  crawl: { snapshotId: string; continues?: string; stop: string },
  observedAt: Date,
  pageIds = [pageId],
) {
  const siteCrawl = seoSiteCrawlSchema.parse({
    state: "crawled",
    startUrl: SITE,
    fetched: 500,
    read: 480,
    links: null,
    javascript: null,
    orphans: null,
    pageChecks: null,
    gaps: [],
    ...crawl,
  });
  const payload = publicSeoPayloadSchema.parse({
    version: 1,
    kind,
    requestId: null,
    pageUrls: [SITE],
    observedAt: observedAt.toISOString(),
    countryCode: "US",
    languageCode: "en",
    rulebookVersion: "crawl",
    siteCrawl,
    checks: [],
    keywords: [],
    competitors: [],
    findings: [],
    actions: [],
    coverage: { checked: 0, skipped: 0, failed: 0 },
    notes: [],
  });
  await prisma.projectSeoObservation.create({
    data: {
      auditId,
      kind,
      source: "seo_coworker",
      sourceKey: randomUUID(),
      pageIds,
      artifactHash: randomUUID(),
      payload: JSON.parse(JSON.stringify(payload)),
      observedAt,
    },
  });
}

async function setBalance(credits: bigint) {
  if (!mainnet) throw new Error("Missing integration database");
  await mainnet.creditBucket.deleteMany({ where: { userId } });
  if (credits === 0n) return;
  const topUp = await mainnet.transaction.create({
    data: { amount: credits * CREDIT, userId },
    select: { id: true },
  });
  await mainnet.creditBucket.create({
    data: { amount: credits * CREDIT, userId, sourceTransactionId: topUp.id },
  });
}

const continueFrom = async () =>
  (await getProjectSeoWorkspace(actor)).availableActions.continueCrawlFrom;

const debits = () =>
  mainnet!.transaction.count({ where: { userId, amount: { lt: 0 } } });

/** A failed continuation of the audit's crawl and the replacement sold after it. */
async function failAndReplace() {
  await storeCrawl(
    "audit_full",
    { snapshotId: AUDIT_CRAWL, stop: "page cap" },
    new Date("2026-11-01"),
  );
  await setBalance(250n);
  const first = await requestSeoCrawlNext(actor, request());
  await prisma.task.update({
    where: { id: first.taskId! },
    data: { status: "FAILED" },
  });
  return { first, replacement: await requestSeoCrawlNext(actor, request()) };
}

/** Runs and settles a continuation's Task as the SEO check service does. */
async function settleCrawl(
  taskId: string,
  start = true,
  extra: Record<string, unknown> = {},
) {
  const app = createTaskScheduleTestApp(
    mountTaskEvents,
    { actor: "coworker", coworkerId, vendorId },
    null,
  );
  const post = (path: string, body: Record<string, unknown>) =>
    app.request(
      `http://localhost/${taskId}/events${path}`,
      jsonRequest("POST", {
        expectedContext: { ownerId: userId, organizationId: null, workspaceId },
        ...body,
      }),
    );
  const task = await prisma.task.findUniqueOrThrow({ where: { id: taskId } });
  if (start && task.status !== "RUNNING")
    expect((await post("/context-v1", { status: "RUNNING" })).status).toBe(201);
  return post("/seo-settlement-v1", {
    status: "COMPLETED",
    credits: 100,
    fullAuditCost: {
      version: 1,
      gatewayMicroUsd: 0,
      directModelMicroUsd: 0,
      dataForSeoMicroUsd: 0,
      otherApiMicroUsd: 0,
    },
    ...extra,
  });
}

/** Imports the Report of a continuation that read the next crawl. */
async function importCrawl(taskId: string) {
  const body = JSON.stringify({
    kind: "crawl_next",
    request: { url: SITE, continues: AUDIT_CRAWL },
    crawl: {
      snapshotId: NEXT_CRAWL,
      request: { url: SITE },
      crawl: { fetched: 500, read: 480, stop: "page cap" },
    },
    head: { parent: AUDIT_CRAWL, crawl: NEXT_CRAWL, pages: [], skipped: [] },
    pages: [],
  });
  const file = await prisma.taskFile.create({
    data: {
      taskId,
      name: `seo-report-${taskId}.json`,
      fileUrl: `https://seo-test.public.blob.vercel-storage.com/tasks/${taskId}/report.json`,
      mimeType: "application/json",
      size: BigInt(Buffer.byteLength(body)),
      uploadedByCoworkerId: coworkerId,
    },
  });
  await importProjectSeoAudit(
    actor,
    { taskId, fileId: file.id },
    { fetchImpl: async () => new Response(body) },
  );
}

/** Moves a continuation's charge, its row and its Task to `when`, as if that much time passed since. */
async function ageCharge(taskId: string, when: Date) {
  const analysis = await prisma.projectSeoAnalysis.findUniqueOrThrow({
    where: { taskId },
  });
  await prisma.projectSeoAnalysis.update({
    where: { taskId },
    data: {
      createdAt: when,
      updatedAt: when,
      request: {
        ...(analysis.request as Record<string, unknown>),
        fullAuditChargedAt: when.toISOString(),
      },
    },
  });
  await prisma.task.update({
    where: { id: taskId },
    data: { updatedAt: when },
  });
}

/** Sets a Task's status as its owner does in the Task view. */
const setStatus = (taskId: string, status: string) =>
  createTaskScheduleTestApp(
    mountTaskEvents,
    { actor: "user", userId, organizationId: null, role: "user" },
    { workspaceId, userId, organizationId: null },
  ).request(
    `http://localhost/${taskId}/events`,
    jsonRequest("POST", { status }),
  );

describe.skipIf(!enabled)("crawl continuation request", () => {
  beforeAll(async () => {
    env.SEO_ANALYSIS_DISPATCH_ENABLED = true;
    env.SEO_CRAWL_NEXT_ENABLED = true;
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
        name: "SEO crawl owner",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
        workspace: { create: { id: workspaceId } },
      },
    });
    await prisma.seoAudit.create({
      data: { id: auditId, workspaceId, createdById: userId, name: "Crawl" },
    });
    await prisma.vendor.create({
      data: { id: vendorId, slug: vendorId, name: "SEO crawl vendor" },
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
    pageId = (
      await addProjectSeoPage(actor, { url: SITE, relationship: "primary" })
    ).id;
  });
  beforeEach(async () => {
    await prisma.projectSeoAnalysis.deleteMany({ where: { auditId } });
    await prisma.projectSeoObservation.deleteMany({ where: { auditId } });
    await prisma.task.deleteMany({ where: { workspaceId } });
    await setBalance(0n);
    env.SEO_CRAWL_NEXT_ENABLED = true;
  });
  afterAll(async () => {
    env.SEO_ANALYSIS_EXECUTOR = previous.executor;
    env.SEO_ANALYSIS_DISPATCH_ENABLED = previous.dispatch;
    env.SEO_CRAWL_NEXT_ENABLED = previous.crawlNext;
    await prisma.task.deleteMany({ where: { workspaceId } });
    await mainnet?.creditBucket.deleteMany({ where: { userId } });
    await mainnet?.transaction.deleteMany({ where: { userId } });
    await prisma.workspace.delete({ where: { id: workspaceId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.coworker.deleteMany({ where: { vendorId } });
    await prisma.vendor.delete({ where: { id: vendorId } });
    await mainnet?.$disconnect();
  });

  it("offers nothing and refuses while the flag is off", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    env.SEO_CRAWL_NEXT_ENABLED = false;
    expect(await continueFrom()).toBeNull();
    await expect(requestSeoCrawlNext(actor, request())).rejects.toMatchObject({
      status: 404,
    });
  });

  it("goes on from the newest crawl of the chain and starts a Task the SEO check service can run", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    await storeCrawl(
      "crawl_next",
      { snapshotId: NEXT_CRAWL, continues: AUDIT_CRAWL, stop: "time" },
      new Date("2026-11-02"),
    );
    expect(await continueFrom()).toBe(NEXT_CRAWL);
    await setBalance(100n);
    await expect(requestSeoCrawlNext(actor, request())).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("A newer crawl goes on from this one"),
    });

    await setBalance(99n);
    await expect(
      requestSeoCrawlNext(actor, request(NEXT_CRAWL)),
    ).rejects.toMatchObject({ status: 422 });
    expect(await prisma.task.count({ where: { workspaceId } })).toBe(0);

    await setBalance(100n);
    const body = request(NEXT_CRAWL);
    const analysis = await requestSeoCrawlNext(actor, body);
    expect(analysis).toMatchObject({ kind: "crawl_next", pageIds: [pageId] });
    // A retry with the same key replays the first request.
    expect((await requestSeoCrawlNext(actor, body)).id).toBe(analysis.id);
    await expect(
      requestSeoCrawlNext(actor, request(NEXT_CRAWL)),
    ).rejects.toMatchObject({ status: 409 });

    const task = await prisma.task.findUniqueOrThrow({
      where: { id: analysis.taskId! },
    });
    expect(task.description).toContain(
      `seo_crawl_next: ${JSON.stringify({ version: 1, url: SITE, continues: NEXT_CRAWL, price: seoCrawlNextPrice() })}`,
    );
    const app = createTaskScheduleTestApp(
      mountTaskEvents,
      { actor: "coworker", coworkerId, vendorId },
      null,
    );
    const started = await app.request(
      `http://localhost/${task.id}/events`,
      jsonRequest("POST", { status: "RUNNING" }),
    );
    expect(started.status).toBe(201);
  });

  it("waits for a completed continuation's Report before it buys the same pages again", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    await setBalance(100n);
    const first = await requestSeoCrawlNext(actor, request());
    await prisma.task.update({
      where: { id: first.taskId! },
      data: { status: "COMPLETED" },
    });
    // The chain still ends at the audit's crawl, as the Report has not arrived: no offer, and no sale.
    expect(await continueFrom()).toBeNull();
    await expect(requestSeoCrawlNext(actor, request())).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("has not arrived yet"),
    });
    // A rejected Report fails the analysis, yet a corrected Report can still arrive: the wait holds.
    await prisma.projectSeoAnalysis.update({
      where: { id: first.id },
      data: { status: "failed", failureReason: "rejected" },
    });
    expect(await continueFrom()).toBeNull();
    await expect(requestSeoCrawlNext(actor, request())).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("has not arrived yet"),
    });
    // Web waits three hours for a check that does not end, and Core waits as long.
    await prisma.task.update({
      where: { id: first.taskId! },
      data: { updatedAt: new Date(Date.now() - 16 * 60_000) },
    });
    await expect(requestSeoCrawlNext(actor, request())).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("has not arrived yet"),
    });
    // A Report that never arrives stops blocking: the offer is back, and the balance check is next.
    await prisma.projectSeoAnalysis.update({
      where: { id: first.id },
      data: { createdAt: new Date(Date.now() - 4 * 60 * 60_000) },
    });
    expect(await continueFrom()).toBe(AUDIT_CRAWL);
    await setBalance(99n);
    await expect(requestSeoCrawlNext(actor, request())).rejects.toMatchObject({
      status: 422,
    });
    // A Task that ended late still gets its time for the Report.
    await prisma.task.update({
      where: { id: first.taskId! },
      data: { updatedAt: new Date() },
    });
    expect(await continueFrom()).toBeNull();
    await expect(requestSeoCrawlNext(actor, request())).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("has not arrived yet"),
    });
  });

  it("offers the continuation only in a view that shows the crawl's start page and has no date range", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    const related = await addProjectSeoPage(actor, {
      url: `${SITE}pricing`,
      relationship: "related",
    });
    try {
      expect(await continueFrom()).toBe(AUDIT_CRAWL);
      const filtered = await getProjectSeoWorkspace(actor, {
        pageId: related.id,
      });
      expect(filtered.availableActions.continueCrawlFrom).toBeNull();
      // A view that ends at a date hides the continuation's result.
      const ended = await getProjectSeoWorkspace(actor, { to: "2026-12-31" });
      expect(ended.availableActions.continueCrawlFrom).toBeNull();
      // A view that starts at a date may leave out the crawl's full audit.
      const started = await getProjectSeoWorkspace(actor, {
        from: "2026-11-01",
      });
      expect(started.availableActions.continueCrawlFrom).toBeNull();
    } finally {
      await prisma.projectSeoPage.delete({ where: { id: related.id } });
    }
  });

  it("offers no continuation while a check of another page runs, as the sale would refuse it", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    const related = await addProjectSeoPage(actor, {
      url: `${SITE}pricing`,
      relationship: "related",
    });
    try {
      await setBalance(100n);
      const running = await requestSeoCrawlNext(actor, request());
      // The running check is of a page the view of the start page does not show.
      await prisma.projectSeoAnalysis.update({
        where: { id: running.id },
        data: { pageIds: [related.id] },
      });
      expect(await continueFrom()).toBeNull();
      await expect(requestSeoCrawlNext(actor, request())).rejects.toMatchObject(
        { status: 409 },
      );
      await prisma.task.update({
        where: { id: running.taskId! },
        data: { status: "CANCELED" },
      });
      expect(await continueFrom()).toBe(AUDIT_CRAWL);
    } finally {
      await prisma.projectSeoAnalysis.deleteMany({
        where: { auditId, pageIds: { has: related.id } },
      });
      await prisma.projectSeoPage.delete({ where: { id: related.id } });
    }
  });

  it("offers and sells a continuation when the only open check left its lease", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    const stuck = await prisma.task.create({
      data: {
        name: "SEO page check",
        workspaceId,
        status: "READY",
        ownerId: userId,
        updatedAt: new Date(Date.now() - SEO_SLOT_LEASE_MS - 60_000),
      },
    });
    await prisma.projectSeoAnalysis.create({
      data: {
        auditId,
        idempotencyKey: randomUUID(),
        requestHash: "x",
        kind: "page_check",
        pageIds: [pageId],
        taskId: stuck.id,
        request: {},
        requestedBy: userId,
      },
    });
    expect(await continueFrom()).toBe(AUDIT_CRAWL);
    await setBalance(100n);
    expect((await requestSeoCrawlNext(actor, request())).kind).toBe(
      "crawl_next",
    );
  });

  it("charges one continuation of a crawl while an earlier one is open past its lease", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    await setBalance(250n);
    const first = await requestSeoCrawlNext(actor, request());
    await prisma.task.update({
      where: { id: first.taskId! },
      data: { updatedAt: new Date(Date.now() - SEO_SLOT_LEASE_MS - 60_000) },
    });
    expect(await continueFrom()).toBeNull();
    await expect(requestSeoCrawlNext(actor, request())).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("still open"),
    });
    const app = createTaskScheduleTestApp(
      mountTaskEvents,
      { actor: "coworker", coworkerId, vendorId },
      null,
    );
    const expectedContext = {
      ownerId: userId,
      organizationId: null,
      workspaceId,
    };
    const debits = () =>
      mainnet!.transaction.count({ where: { userId, amount: { lt: 0 } } });
    const before = await debits();
    const tasks = await prisma.task.findMany({ where: { workspaceId } });
    for (const { id } of tasks) {
      const post = (path: string, body: Record<string, unknown>) =>
        app.request(
          `http://localhost/${id}/events${path}`,
          jsonRequest("POST", { expectedContext, ...body }),
        );
      expect((await post("/context-v1", { status: "RUNNING" })).status).toBe(
        201,
      );
      const settled = await post("/seo-settlement-v1", {
        status: "COMPLETED",
        credits: 100,
        fullAuditCost: {
          version: 1,
          gatewayMicroUsd: 0,
          directModelMicroUsd: 0,
          dataForSeoMicroUsd: 0,
          otherApiMicroUsd: 0,
        },
      });
      expect(settled.status).toBe(201);
    }
    expect(await debits()).toBe(before + 1);
  });

  it("refuses to reopen a continuation while another of the same crawl is open past its lease", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    await setBalance(250n);
    const first = await requestSeoCrawlNext(actor, request());
    await prisma.task.update({
      where: { id: first.taskId! },
      data: { status: "FAILED" },
    });
    const second = await requestSeoCrawlNext(actor, request());
    await prisma.task.update({
      where: { id: second.taskId! },
      data: { updatedAt: new Date(Date.now() - SEO_SLOT_LEASE_MS - 60_000) },
    });
    await expect(
      prisma.$transaction((tx) =>
        applyGuardedTaskStatusUpdate({
          tx,
          taskId: first.taskId!,
          expectedStatus: "FAILED",
          eventStatus: "READY",
        }),
      ),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("refuses to reopen a failed continuation after its replacement completed and charged", async () => {
    const { first, replacement } = await failAndReplace();
    const before = await debits();
    await settleCrawl(replacement.taskId!);
    await importCrawl(replacement.taskId!);
    expect(await continueFrom()).toBe(NEXT_CRAWL);
    await expect(
      prisma.$transaction((tx) =>
        applyGuardedTaskStatusUpdate({
          tx,
          taskId: first.taskId!,
          expectedStatus: "FAILED",
          eventStatus: "READY",
        }),
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      (await prisma.task.findUniqueOrThrow({ where: { id: first.taskId! } }))
        .status,
    ).toBe("FAILED");
    expect(await debits()).toBe(before + 1);
  });

  it("charges a crawl step once after the owner cancels its old replacement charged just now", async () => {
    const { first, replacement } = await failAndReplace();
    const old = new Date(Date.now() - SEO_SLOT_LEASE_MS - 60_000);
    await prisma.projectSeoAnalysis.update({
      where: { taskId: replacement.taskId! },
      data: { createdAt: old, updatedAt: old },
    });
    const before = await debits();
    expect((await settleCrawl(replacement.taskId!)).status).toBe(201);
    expect((await setStatus(replacement.taskId!, "CANCELED")).status).toBe(201);
    expect((await setStatus(first.taskId!, "READY")).status).toBe(409);
    // Whatever path brings the failed continuation back to work, its settlement refuses the second charge.
    await prisma.task.update({
      where: { id: first.taskId! },
      data: { status: "RUNNING" },
    });
    const refused = await settleCrawl(first.taskId!);
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain(CRAWL_STEP_CHARGED_COMMENT);
    const ended = await prisma.task.findUniqueOrThrow({
      where: { id: first.taskId! },
      include: { events: { orderBy: { createdAt: "desc" }, take: 1 } },
    });
    expect(ended.status).toBe("FAILED");
    expect(ended.events[0]).toMatchObject({
      status: "FAILED",
      comment: CRAWL_STEP_CHARGED_COMMENT,
      cents: null,
    });
    expect(await debits()).toBe(before + 1);
  });

  it("ends a refused crawl step's Task once and tells its owner", async () => {
    const { first, replacement } = await failAndReplace();
    expect((await settleCrawl(replacement.taskId!)).status).toBe(201);
    await prisma.task.update({
      where: { id: first.taskId! },
      data: { status: "RUNNING" },
    });
    const publish = vi.mocked(getRestClient().channels.get("task").publish);
    publish.mockClear();
    expect(
      (
        await settleCrawl(first.taskId!, true, {
          mentionedUserIds: [userId],
        })
      ).status,
    ).toBe(409);
    expect(
      await prisma.taskEventMention.count({ where: { taskId: first.taskId! } }),
    ).toBe(0);
    expect(publish).toHaveBeenCalledWith("task_event", {
      taskId: first.taskId,
      eventType: "task_event",
    });
    expect((await settleCrawl(first.taskId!, false)).status).toBe(409);
    expect(
      await prisma.taskEvent.count({
        where: { taskId: first.taskId!, comment: CRAWL_STEP_CHARGED_COMMENT },
      }),
    ).toBe(1);
  });

  it("charges a refused crawl step's Task nothing after the winner's charge ages past the wait", async () => {
    const { first, replacement } = await failAndReplace();
    const before = await debits();
    expect((await settleCrawl(replacement.taskId!)).status).toBe(201);
    await prisma.task.update({
      where: { id: first.taskId! },
      data: { status: "RUNNING" },
    });
    expect((await settleCrawl(first.taskId!)).status).toBe(409);
    await ageCharge(
      replacement.taskId!,
      new Date(Date.now() - SEO_SLOT_LEASE_MS - 60_000),
    );
    expect((await settleCrawl(first.taskId!, false)).status).toBe(409);
    expect(
      (await prisma.task.findUniqueOrThrow({ where: { id: first.taskId! } }))
        .status,
    ).toBe("FAILED");
    expect(await debits()).toBe(before + 1);
  });

  it("keeps an owner's cancel when a refused crawl step settles after it", async () => {
    const { first, replacement } = await failAndReplace();
    expect((await settleCrawl(replacement.taskId!)).status).toBe(201);
    await prisma.task.update({
      where: { id: first.taskId! },
      data: { status: "RUNNING" },
    });
    expect((await setStatus(first.taskId!, "CANCELED")).status).toBe(201);
    expect((await settleCrawl(first.taskId!, false)).status).toBe(409);
    expect(
      (await prisma.task.findUniqueOrThrow({ where: { id: first.taskId! } }))
        .status,
    ).toBe("CANCELED");
  });

  it("keeps a crawl step charged by a receipt without its charge time after the ended-Task sweep runs in a database session of another time zone", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    await setBalance(250n);
    const first = await requestSeoCrawlNext(actor, request());
    const before = await debits();
    expect((await settleCrawl(first.taskId!)).status).toBe(201);
    expect((await setStatus(first.taskId!, "CANCELED")).status).toBe(201);
    const { fullAuditChargedAt: _chargedAt, ...receipt } = (
      await prisma.projectSeoAnalysis.findUniqueOrThrow({
        where: { taskId: first.taskId! },
      })
    ).request as Record<string, unknown>;
    await prisma.projectSeoAnalysis.update({
      where: { taskId: first.taskId! },
      data: { request: receipt as Prisma.InputJsonObject },
    });
    const cache = globalThis as { coreDatabase?: unknown };
    const shared = cache.coreDatabase;
    const original = await import("@/lib/db/prisma");
    let local: typeof prisma | undefined;
    try {
      delete cache.coreDatabase;
      vi.resetModules();
      vi.stubEnv("PGOPTIONS", "-c TimeZone=America/Los_Angeles");
      vi.doUnmock("@/lib/db/prisma");
      // biome-ignore lint/plugin/no-dynamic-import-in-try: The finally block cleans up the test fixture even when the import fails.
      local = (await import("@/lib/db/prisma")).default;
      const [session] = await local.$queryRaw<
        { zone: string }[]
      >`SELECT current_setting('TimeZone') AS zone`;
      expect(session?.zone).toBe("America/Los_Angeles");
      // biome-ignore lint/plugin/no-dynamic-import-in-try: The finally block cleans up the test fixture even when the import fails.
      const { failSeoAnalysesOfEndedTasks } = await import(
        "./project-seo-import.service"
      );
      await failSeoAnalysesOfEndedTasks();
    } finally {
      await local?.$disconnect();
      cache.coreDatabase = shared;
      vi.unstubAllEnvs();
      vi.doMock("@/lib/db/prisma", () => original);
      vi.resetModules();
    }
    expect(await continueFrom()).toBeNull();
    await expect(requestSeoCrawlNext(actor, request())).rejects.toMatchObject({
      status: 409,
    });
    expect((await debits()) - before).toBe(1);
  });

  it("charges one of two continuations of a crawl step that settle at once and ends the other", async () => {
    const { first, replacement } = await failAndReplace();
    const before = await debits();
    await prisma.task.updateMany({
      where: { id: { in: [first.taskId!, replacement.taskId!] } },
      data: { status: "RUNNING" },
    });
    const results = await Promise.all(
      [first, replacement].map((sale) => settleCrawl(sale.taskId!)),
    );
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    const refused = [first, replacement][
      results.findIndex((result) => result.status === 409)
    ]!;
    expect(
      (await prisma.task.findUniqueOrThrow({ where: { id: refused.taskId! } }))
        .status,
    ).toBe("FAILED");
    expect(await debits()).toBe(before + 1);
  });

  it("waits for a charged continuation's Report after the owner cancels its Task", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    await setBalance(250n);
    const first = await requestSeoCrawlNext(actor, request());
    await settleCrawl(first.taskId!);
    expect((await setStatus(first.taskId!, "CANCELED")).status).toBe(201);
    expect(await continueFrom()).toBeNull();
    await expect(requestSeoCrawlNext(actor, request())).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("has not arrived yet"),
    });
  });

  it.each([
    [
      "cancels",
      async (task: Task) =>
        expect((await setStatus(task.id, "CANCELED")).status).toBe(201),
    ],
    [
      "archives",
      async (task: Task) => {
        await prisma.$transaction((tx) => archiveTaskRecord(tx, task));
      },
    ],
  ] as const)(
    "waits for the Report of an old continuation charged just now after the owner %s its Task",
    async (_, end) => {
      await storeCrawl(
        "audit_full",
        { snapshotId: AUDIT_CRAWL, stop: "page cap" },
        new Date("2026-11-01"),
      );
      await setBalance(250n);
      const first = await requestSeoCrawlNext(actor, request());
      const old = new Date(Date.now() - SEO_SLOT_LEASE_MS - 60_000);
      await prisma.projectSeoAnalysis.update({
        where: { taskId: first.taskId! },
        data: { createdAt: old, updatedAt: old },
      });
      const before = await debits();
      expect((await settleCrawl(first.taskId!)).status).toBe(201);
      await end(
        await prisma.task.findUniqueOrThrow({ where: { id: first.taskId! } }),
      );
      expect(await continueFrom()).toBeNull();
      await expect(requestSeoCrawlNext(actor, request())).rejects.toMatchObject(
        {
          status: 409,
          message: expect.stringContaining("has not arrived yet"),
        },
      );
      expect(await debits()).toBe(before + 1);
    },
  );

  it("charges the step again when a charged continuation's Report never arrived", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    await setBalance(250n);
    const first = await requestSeoCrawlNext(actor, request());
    const before = await debits();
    expect((await settleCrawl(first.taskId!)).status).toBe(201);
    await ageCharge(
      first.taskId!,
      new Date(Date.now() - SEO_SLOT_LEASE_MS - 60_000),
    );
    const replacement = await requestSeoCrawlNext(actor, request());
    expect((await settleCrawl(replacement.taskId!)).status).toBe(201);
    expect(await debits()).toBe(before + 2);
  });

  it("sells the step again after a charge past the wait whose rejected Report arrives again", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    await setBalance(250n);
    const first = await requestSeoCrawlNext(actor, request());
    expect((await settleCrawl(first.taskId!)).status).toBe(201);
    await ageCharge(
      first.taskId!,
      new Date(Date.now() - SEO_SLOT_LEASE_MS - 60_000),
    );
    const body = "{}";
    const file = await prisma.taskFile.create({
      data: {
        taskId: first.taskId!,
        name: `seo-report-${first.taskId}.json`,
        fileUrl: `https://seo-test.public.blob.vercel-storage.com/tasks/${first.taskId}/report.json`,
        mimeType: "application/json",
        size: BigInt(Buffer.byteLength(body)),
        uploadedByCoworkerId: coworkerId,
      },
    });
    vi.stubGlobal("fetch", async () => new Response(body));
    try {
      await reconcileProjectSeoTaskFile(first.taskId!, file.id);
      expect(await continueFrom()).toBe(AUDIT_CRAWL);
      await reconcileProjectSeoTaskFile(first.taskId!, file.id);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(
      await prisma.projectSeoAnalysis.findUniqueOrThrow({
        where: { taskId: first.taskId! },
      }),
    ).toMatchObject({ status: "failed" });
    expect(await continueFrom()).toBe(AUDIT_CRAWL);
    const replacement = await requestSeoCrawlNext(actor, request());
    expect((await settleCrawl(replacement.taskId!)).status).toBe(201);
  });

  it("offers and sells no continuation of a full audit past the history the workspace loads", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    await setBalance(100n);
    // Newer evidence of the same page: crawls of another chain.
    const newer = (from: number, to: number) =>
      Promise.all(
        Array.from({ length: to - from }, (_, i) =>
          storeCrawl(
            "crawl_next",
            {
              snapshotId: (from + i).toString(16).padStart(64, "0"),
              continues: "f".repeat(64),
              stop: "page cap",
            },
            new Date("2026-11-02"),
          ),
        ),
      );
    // The continuation's own row must still leave the full audit in the history the workspace loads.
    await newer(0, SEO_WORKSPACE_EVIDENCE_LIMIT - 2);
    expect(await continueFrom()).toBe(AUDIT_CRAWL);
    await newer(
      SEO_WORKSPACE_EVIDENCE_LIMIT - 2,
      SEO_WORKSPACE_EVIDENCE_LIMIT - 1,
    );
    expect(await continueFrom()).toBeNull();
    await expect(requestSeoCrawlNext(actor, request())).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("older than the history"),
    });
    expect(await prisma.task.count({ where: { workspaceId } })).toBe(0);
  });

  it("offers no continuation in a view of the start page that other pages' evidence would refuse", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    const related = await addProjectSeoPage(actor, {
      url: `${SITE}pricing`,
      relationship: "related",
    });
    try {
      // Newer evidence of another page only: the view of the start page loads none of it, the sale reads all of it.
      await Promise.all(
        Array.from({ length: SEO_WORKSPACE_EVIDENCE_LIMIT - 1 }, (_, i) =>
          storeCrawl(
            "crawl_next",
            {
              snapshotId: i.toString(16).padStart(64, "0"),
              continues: "f".repeat(64),
              stop: "page cap",
            },
            new Date("2026-11-02"),
            [related.id],
          ),
        ),
      );
      const view = await getProjectSeoWorkspace(actor, { pageId });
      expect(view.availableActions.continueCrawlFrom).toBeNull();
    } finally {
      await prisma.projectSeoObservation.deleteMany({ where: { auditId } });
      await prisma.projectSeoPage.delete({ where: { id: related.id } });
    }
  });

  it("keeps one crawl per paid continuation when its Task holds two Report files", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    await setBalance(100n);
    const analysis = await requestSeoCrawlNext(actor, request());
    const taskId = analysis.taskId!;
    await prisma.task.update({
      where: { id: taskId },
      data: { status: "COMPLETED" },
    });
    // The SEO bot's crawl_next Report, with no problem page to audit.
    const report = (snapshotId: string) =>
      JSON.stringify({
        kind: "crawl_next",
        request: { url: SITE, continues: AUDIT_CRAWL },
        crawl: {
          snapshotId,
          request: { url: SITE },
          crawl: { fetched: 500, read: 480, stop: "page cap" },
        },
        head: {
          parent: AUDIT_CRAWL,
          crawl: snapshotId,
          pages: [],
          skipped: [],
        },
        pages: [],
      });
    // The two names the SEO bot may give a JSON Report.
    const upload = async (name: string, body: string) => {
      const file = await prisma.taskFile.create({
        data: {
          taskId,
          name: `seo-report-${taskId}${name}`,
          fileUrl: `https://seo-test.public.blob.vercel-storage.com/tasks/${taskId}/${randomUUID()}.json`,
          mimeType: "application/json",
          size: BigInt(Buffer.byteLength(body)),
          uploadedByCoworkerId: coworkerId,
        },
      });
      return importProjectSeoAudit(
        actor,
        { taskId, fileId: file.id },
        { fetchImpl: async () => new Response(body) },
      );
    };
    const first = await upload(".json", report(NEXT_CRAWL));
    const second = await upload(".data.json", report("c".repeat(64)));
    expect(second.id).toBe(first.id);
    expect(
      await prisma.projectSeoObservation.count({
        where: { auditId, kind: "crawl_next", sourceTaskId: taskId },
      }),
    ).toBe(1);
  });

  it("imports a paid continuation's Report past a page audit's size limit, up to its own", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    await setBalance(100n);
    const analysis = await requestSeoCrawlNext(actor, request());
    const taskId = analysis.taskId!;
    await prisma.task.update({
      where: { id: taskId },
      data: { status: "COMPLETED" },
    });
    // The crawl's examples and 15 page audits make a Report of some MB: here, text the import ignores.
    const report = (bytes: number) =>
      JSON.stringify({
        kind: "crawl_next",
        request: { url: SITE, continues: AUDIT_CRAWL },
        crawl: {
          snapshotId: NEXT_CRAWL,
          request: { url: SITE },
          crawl: { fetched: 500, read: 480, stop: "page cap" },
        },
        head: {
          parent: AUDIT_CRAWL,
          crawl: NEXT_CRAWL,
          pages: [],
          skipped: [],
        },
        pages: [],
        padding: "x".repeat(bytes),
      });
    const upload = async (body: string) => {
      const file = await prisma.taskFile.create({
        data: {
          taskId,
          name: `seo-report-${taskId}.json`,
          fileUrl: `https://seo-test.public.blob.vercel-storage.com/tasks/${taskId}/${randomUUID()}.json`,
          mimeType: "application/json",
          size: BigInt(Buffer.byteLength(body)),
          uploadedByCoworkerId: coworkerId,
        },
      });
      return importProjectSeoAudit(
        actor,
        { taskId, fileId: file.id },
        { fetchImpl: async () => new Response(body) },
      );
    };
    await expect(upload(report(9 * 1024 * 1024))).rejects.toMatchObject({
      message: "The SEO report has an invalid size",
    });
    expect(await upload(report(3 * 1024 * 1024))).toMatchObject({
      kind: "crawl_next",
    });
  });

  it("offers and sells no continuation through the audit of a CMO Project", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    await setBalance(100n);
    const project = await prisma.project.create({
      data: { workspaceId, name: "example.test" },
      select: { id: true },
    });
    const cuso = await prisma.sokoBot.create({
      data: {
        workspaceId,
        projectId: project.id,
        userId: null,
        createdByUserId: userId,
        versionId: CMO_SOKO_BOT_VERSION_IDS[0] ?? null,
        name: "Cuso",
      },
      select: { id: true },
    });
    await prisma.seoAudit.update({
      where: { id: auditId },
      data: { projectId: project.id },
    });
    try {
      expect(await continueFrom()).toBeNull();
      await expect(requestSeoCrawlNext(actor, request())).rejects.toMatchObject(
        { status: 409, message: expect.stringContaining("managed by CMO") },
      );
      expect(await prisma.task.count({ where: { workspaceId } })).toBe(0);
    } finally {
      await prisma.seoAudit.update({
        where: { id: auditId },
        data: { projectId: null },
      });
      await prisma.sokoBot.delete({ where: { id: cuso.id } });
      await prisma.project.delete({ where: { id: project.id } });
    }
  });

  it("refuses a crawl that stopped for good", async () => {
    await storeCrawl(
      "audit_full",
      { snapshotId: AUDIT_CRAWL, stop: "page cap" },
      new Date("2026-11-01"),
    );
    await storeCrawl(
      "crawl_next",
      { snapshotId: NEXT_CRAWL, continues: AUDIT_CRAWL, stop: "complete" },
      new Date("2026-11-02"),
    );
    await setBalance(100n);
    expect(await continueFrom()).toBeNull();
    await expect(
      requestSeoCrawlNext(actor, request(NEXT_CRAWL)),
    ).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("This crawl cannot go on"),
    });
  });
});
