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
import { seoTaskCorrectionsSchema } from "@/schemas/seo-task-corrections.schema";
import { setSeoReviewDismissed } from "@/services/seo-review-dismissals";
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
  process.env.DATABASE_URL?.startsWith("postgres") &&
  ["127.0.0.1", "localhost"].includes(
    new URL(process.env.DATABASE_URL).hostname,
  );
const ownerId = randomUUID(),
  foreignOwnerId = randomUUID(),
  workspaceId = randomUUID(),
  foreignWorkspaceId = randomUUID(),
  organizationId = randomUUID(),
  vendorId = randomUUID(),
  otherCoworkerId = randomUUID(),
  auditId = randomUUID(),
  foreignAuditId = randomUUID();
const PAGE_URLS = ["https://example.test/a", "https://example.test/b"];
const REASON = "this is a seasonal offer";
const expectedContext = { ownerId, organizationId, workspaceId };
const owner: SeoActor = {
  owner: { kind: "audit", id: auditId },
  workspaceId,
  organizationId,
  userId: ownerId,
};
const priceFinding = {
  id: "price",
  pageUrl: PAGE_URLS[0],
  device: "mobile",
  rowId: "offer-price",
  title: "Offer price differs from the listed price",
  severity: "major",
  evidence: ["Listed 49 EUR, offer 29 EUR"],
  sourceRef: "fixture",
  observedAt: new Date().toISOString(),
};

function auditPayload(findings: (typeof priceFinding)[]) {
  return {
    version: 1,
    kind: "audit_full",
    requestId: null,
    pageUrls: PAGE_URLS,
    observedAt: new Date().toISOString(),
    countryCode: "US",
    languageCode: "en",
    rulebookVersion: "fixture",
    checks: [],
    keywords: [],
    competitors: [],
    findings,
    actions: [],
    coverage: { checked: 1, skipped: 0, failed: 0 },
    notes: [],
  };
}

describe.skipIf(!enabled)(
  "Task-bound SEO owner corrections on PostgreSQL",
  () => {
    let taskId: string;
    let pageIds: string[];
    let observationId: string;

    function read(
      actor: AuthenticationContext = {
        actor: "coworker",
        coworkerId: ids.executor,
        vendorId,
      },
      context: unknown = expectedContext,
    ) {
      return createTaskScheduleTestApp(mount, actor, null).request(
        `http://localhost/${taskId}/seo-corrections/context-v1`,
        jsonRequest("POST", { expectedContext: context }),
      );
    }
    async function corrections() {
      const response = await read();
      expect(response.status, await response.clone().text()).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      return seoTaskCorrectionsSchema.parse((await response.json()).data)
        .corrections;
    }
    const dismiss = (dismissed: boolean, reason?: string) =>
      setSeoReviewDismissed(owner, {
        kind: "finding",
        observationId,
        targetId: `${observationId}:price`,
        dismissed,
        ...(reason && { reason }),
        view: { pageId: pageIds[0]! },
      });

    beforeAll(async () => {
      for (const [id, ownWorkspace] of [
        [ownerId, workspaceId],
        [foreignOwnerId, foreignWorkspaceId],
      ])
        await prisma.user.create({
          data: {
            id: id!,
            name: "Correction fixture",
            email: `${id}@example.test`,
            emailVerified: true,
            createdAt: new Date(),
            updatedAt: new Date(),
            workspace: { create: { id: ownWorkspace! } },
          },
        });
      await prisma.organization.create({
        data: {
          id: organizationId,
          name: "Correction workspace",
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
          name: "Correction fixture",
          slug: vendorId,
          coworkers: {
            create: [ids.executor, otherCoworkerId].map((id) => ({
              id,
              name: "Correction fixture worker",
              slug: id,
              capabilities: ["tasks"],
              isWhitelisted: true,
            })),
          },
        },
      });
      for (const [id, ownWorkspace, createdById] of [
        [auditId, workspaceId, ownerId],
        [foreignAuditId, foreignWorkspaceId, foreignOwnerId],
      ])
        await prisma.seoAudit.create({
          data: {
            id: id!,
            workspaceId: ownWorkspace!,
            createdById: createdById!,
            name: "Correction fixture",
          },
        });
    });

    beforeEach(async () => {
      for (const id of [auditId, foreignAuditId]) {
        await prisma.projectSeoObservation.deleteMany({
          where: { auditId: id },
        });
        await prisma.projectSeoAnalysis.deleteMany({ where: { auditId: id } });
        await prisma.projectSeoPage.deleteMany({ where: { auditId: id } });
      }
      await prisma.task.deleteMany({ where: { ownerId } });
      pageIds = (
        await Promise.all(
          PAGE_URLS.map((url) =>
            prisma.projectSeoPage.create({ data: { auditId, url } }),
          ),
        )
      ).map((page) => page.id);
      taskId = (
        await prisma.task.create({
          data: {
            ownerId,
            organizationId,
            workspaceId,
            assigneeId: ids.executor,
            name: "SEO audit",
            status: "RUNNING",
          },
        })
      ).id;
      await prisma.projectSeoAnalysis.create({
        data: {
          auditId,
          taskId,
          requestedBy: ownerId,
          kind: "audit_full",
          requestHash: "fixture-request-hash",
          idempotencyKey: randomUUID(),
          pageIds,
          request: {
            pageUrls: PAGE_URLS,
            countryCode: "US",
            languageCode: "en",
          },
        },
      });
      observationId = (
        await prisma.projectSeoObservation.create({
          data: {
            auditId,
            kind: "audit_full",
            source: "seo_coworker",
            sourceKey: randomUUID(),
            pageIds,
            scopeVersion: 0,
            artifactHash: "earlier-audit",
            observedAt: new Date(Date.now() - 60_000),
            payload: auditPayload([priceFinding]),
          },
        })
      ).id;
    });

    afterAll(async () => {
      await prisma.task.deleteMany({ where: { ownerId } });
      await prisma.seoAudit.deleteMany({
        where: { id: { in: [auditId, foreignAuditId] } },
      });
      await prisma.workspace.deleteMany({
        where: { id: { in: [workspaceId, foreignWorkspaceId] } },
      });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.coworker.deleteMany({ where: { vendorId } });
      await prisma.vendor.deleteMany({ where: { id: vendorId } });
      await prisma.user.deleteMany({
        where: { id: { in: [ownerId, foreignOwnerId] } },
      });
    });

    it("gives the configured worker the owner's reason until the owner restores the finding", async () => {
      expect(await corrections()).toEqual([]);
      await dismiss(true, REASON);
      expect(await corrections()).toEqual([
        {
          rowId: "offer-price",
          pageUrl: PAGE_URLS[0],
          device: "mobile",
          title: priceFinding.title,
          severity: "major",
          evidence: priceFinding.evidence,
          countryCode: "US",
          languageCode: "en",
          rulebookVersion: "fixture",
          reason: REASON,
        },
      ]);
      await dismiss(false);
      expect(await corrections()).toEqual([]);
    });

    it("omits a dismissed finding outside the running Task's selected pages", async () => {
      await dismiss(true, REASON);
      await prisma.projectSeoAnalysis.update({
        where: { taskId },
        data: {
          pageIds: [pageIds[1]!],
          request: {
            pageUrls: [PAGE_URLS[1]!],
            countryCode: "US",
            languageCode: "en",
          },
        },
      });
      expect(await corrections()).toEqual([]);
    });

    it("requires a stored same-market page before using a secondary page's dismissal", async () => {
      const secondaryPage = PAGE_URLS[1]!;
      const payload = auditPayload([
        { ...priceFinding, pageUrl: secondaryPage },
      ]);
      const store = (marketPageUrls?: string[]) =>
        prisma.projectSeoObservation.update({
          where: { id: observationId },
          data: {
            payload: { ...payload, ...(marketPageUrls && { marketPageUrls }) },
          },
        });

      await store();
      await setSeoReviewDismissed(owner, {
        kind: "finding",
        observationId,
        targetId: `${observationId}:price`,
        dismissed: true,
        reason: REASON,
        view: { pageId: pageIds[1]! },
      });

      expect(await corrections()).toEqual([]);
      await store([PAGE_URLS[0]!]);
      expect(await corrections()).toEqual([]);
      await store(PAGE_URLS);
      expect(await corrections()).toEqual([
        expect.objectContaining({ pageUrl: secondaryPage, reason: REASON }),
      ]);
    });

    it("refuses every caller but the configured worker on the current running Task", async () => {
      await dismiss(true, REASON);
      await prisma.task.update({
        where: { id: taskId },
        data: { assigneeId: otherCoworkerId },
      });
      const assignedOther = await read({
        actor: "coworker",
        coworkerId: otherCoworkerId,
        vendorId,
      });
      expect(assignedOther.status).toBe(403);
      expect(await assignedOther.text()).not.toContain(REASON);
      const unassigned = await read();
      expect(unassigned.status).toBe(403);
      await prisma.task.update({
        where: { id: taskId },
        data: { assigneeId: ids.executor },
      });
      const stale = await read(undefined, {
        ...expectedContext,
        ownerId: foreignOwnerId,
      });
      expect(stale.status).not.toBe(200);
      await prisma.task.update({
        where: { id: taskId },
        data: { status: "COMPLETED" },
      });
      expect((await read()).status).toBe(409);
    });

    it("leaves out private, foreign and no longer matching dismissals", async () => {
      await dismiss(true, REASON);
      const shared = await prisma.projectSeoObservation.findFirstOrThrow({
        where: { auditId, kind: "review_dismissal" },
      });
      const copy = (data: Record<string, unknown>) =>
        prisma.projectSeoObservation.create({
          data: {
            kind: "review_dismissal",
            source: shared.source,
            sourceKey: randomUUID(),
            pageIds: [],
            artifactHash: shared.artifactHash,
            // Newer than the shared receipt, so its reason would win if it were read.
            payload: { ...(shared.payload as object), reason: "leaked" },
            observedAt: new Date(),
            auditId,
            ...data,
          },
        });
      await copy({ ownerId, visibility: "PRIVATE" });
      await copy({ auditId: foreignAuditId });
      expect((await corrections()).map((row) => row.reason)).toEqual([REASON]);
      // The source finding changed after the dismissal, so the stored fingerprint no longer matches.
      await prisma.projectSeoObservation.update({
        where: { id: observationId },
        data: {
          payload: auditPayload([
            { ...priceFinding, evidence: ["Listed 59 EUR, offer 29 EUR"] },
          ]),
        },
      });
      expect(await corrections()).toEqual([]);
    });
  },
);
