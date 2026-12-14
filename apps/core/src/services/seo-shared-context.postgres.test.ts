import { randomUUID } from "node:crypto";
import { convertCreditsToCents } from "@sokosumi/utils";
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

import { parsePublicSeoArtifact } from "@/helpers/project-seo-report";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { createSeoWorkspaceRouter } from "@/routes/v1/projects/[id]/seo";
import type { SeoActor } from "@/schemas/project-seo.schema";
import type { NativeSeoMetrics } from "@/schemas/project-seo-native-metrics.schema";
import { legacyReport, siteStrategyReport } from "@/test-fixtures/project-seo";
import {
  createTaskScheduleTestApp,
  jsonRequest,
} from "@/test-fixtures/task-schedule-app";
import {
  addProjectSeoPage,
  getProjectSeoWorkspace,
  recordNativeSeoMetrics,
} from "./project-seo.service";
import { listProjectSeoStatisticsProperties } from "./project-seo-statistics.service";
import { sha256 } from "./project-seo-store";
import {
  createSeoAudit,
  getSeoAuditWorkspaceMapping,
  listSeoAudits,
} from "./seo-audit.service";
import { setSeoAuditArchived } from "./seo-audit-archive";
import { saveSeoBrief } from "./seo-audit-brief.service";
import { listSeoChat, sendSeoChat } from "./seo-chat.service";
import { disconnectSeoConnection } from "./seo-connection-oauth.service";
import {
  connectionVersion,
  getSeoConnection,
  resolveSeoStatisticsIntegration,
} from "./seo-connections.service";
import { landingOutcomeAccountKey } from "./seo-statistics-landing";

const boundary = vi.hoisted(() => ({
  deleteAccount: vi.fn(async () => undefined),
  tools: vi.fn(async () => {
    throw new Error("Unexpected provider metadata request");
  }),
  read: vi.fn(async () => {
    throw new Error("Unexpected provider data request");
  }),
}));
vi.mock("@/middleware/auth", async (original) => ({
  ...(await original<typeof import("@/middleware/auth")>()),
  authMiddleware: (await import("@/test-fixtures/auth-middleware"))
    .stubAuthMiddleware,
}));
vi.mock("@/clients/composio.client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/clients/composio.client")>()),
  getComposio: () => ({}),
  deleteProjectSocialConnectionIntent: boundary.deleteAccount,
}));
vi.mock(
  "@/services/composio-integration-tools.service",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/services/composio-integration-tools.service")
    >()),
    listIntegrationTools: boundary.tools,
    readIntegrationTool: boundary.read,
  }),
);

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const mainnet = () => createNetworkScope("mainnet").networkDb;
const firstUserId = randomUUID(),
  secondUserId = randomUUID(),
  foreignUserId = randomUUID();
const organizationId = randomUUID(),
  workspaceId = randomUUID(),
  foreignWorkspaceId = randomUUID();
const firstMember = { userId: firstUserId, workspaceId, organizationId };
const secondMember = { userId: secondUserId, workspaceId, organizationId };
const outsider = {
  userId: foreignUserId,
  workspaceId: foreignWorkspaceId,
  organizationId: null,
};
const pageUrl = "https://example.test/shared-audit";
const FIXTURE_CREDITS = 100;
const modelReply = {
  text: JSON.stringify({
    reply: "Review the shared measurements.",
    actions: [],
  }),
  costUsd: 0.012,
};
const question = (text: string) => ({
  question: text,
  idempotencyKey: randomUUID(),
});

function metrics(value: number, name = "Shared page views"): NativeSeoMetrics {
  return {
    provider: "ga4",
    propertyId: "properties/123",
    pageUrls: [pageUrl],
    channel: "all",
    from: "2026-11-01",
    to: "2026-11-02",
    timeZone: "UTC",
    observedAt: new Date().toISOString(),
    coverage: "complete",
    notes: [],
    metrics: [
      { key: "page_views", label: name, unit: "count", value, points: [] },
    ],
  };
}

async function audit(name: string, projectId?: string) {
  const workspace = await createSeoAudit(firstMember, {
    name,
    firstPage: { url: pageUrl, relationship: "primary" },
    ...(projectId ? { projectId } : {}),
  });
  if (!workspace.auditId) throw new Error("Expected a native Audit");
  const actor: SeoActor = {
    ...firstMember,
    owner: { kind: "audit", id: workspace.auditId },
  };
  const other: SeoActor = { ...secondMember, owner: actor.owner };
  return { workspace, actor, other };
}

async function legacyPrivateRows(actor: SeoActor, pageIds: string[]) {
  const payload = metrics(987, "Legacy private measurement");
  const at = new Date();
  const legacyRequest = question("Legacy private question");
  // Omitted visibility exercises the additive migration's PRIVATE default.
  const observation = await prisma.projectSeoObservation.create({
    data: {
      auditId: actor.owner.id,
      ownerId: firstUserId,
      kind: "metrics",
      source: "ga4",
      sourceKey: randomUUID(),
      pageIds,
      artifactHash: sha256(JSON.stringify(payload)),
      payload,
      observedAt: at,
    },
  });
  const turn = await prisma.seoAuditChatTurn.create({
    data: {
      auditId: actor.owner.id,
      userId: firstUserId,
      idempotencyKey: legacyRequest.idempotencyKey,
      requestHash: sha256(JSON.stringify(legacyRequest)),
      question: legacyRequest.question,
      response: "Legacy private reply",
      status: "completed",
      model: "fixture-only",
      scopeSnapshot: {
        name: "All pages",
        pageIds,
        scopeId: null,
        version: 0,
        from: null,
        to: null,
      },
      leaseExpiresAt: at,
      completedAt: at,
    },
  });
  return { observation, turn };
}

const PRIVATE_CONSOLE_REASON =
  "Private Console reason: Google chose an unexpected canonical";
const PRIVATE_CONSOLE_FIX =
  "Private Console fix: confirm the intended canonical before changing it";
async function consoleFinding(actor: SeoActor, pageIds: string[]) {
  const taskId = randomUUID();
  const observedAt = new Date().toISOString();
  const publicPayload = {
    version: 1,
    kind: "audit_full",
    requestId: null,
    pageUrls: [pageUrl],
    observedAt,
    countryCode: "US",
    languageCode: "en",
    rulebookVersion: "fixture",
    checks: [],
    keywords: [],
    competitors: [],
    actions: [],
    findings: [
      {
        id: "public-title",
        pageUrl,
        device: null,
        rowId: "O-02",
        title: "Public title finding",
        severity: "minor",
        evidence: ["Public HTML reason"],
        sourceRef: "public-capture",
        observedAt,
      },
    ],
    coverage: { checked: 1, skipped: 0, failed: 0 },
    notes: [],
  };
  const receiptHash = sha256(`private-console-fixture:${taskId}`);
  const privatePayload = {
    version: 1,
    taskId,
    receiptHash,
    checkedAt: observedAt,
    assessments: [
      {
        pageUrl,
        status: "issue",
        report: true,
        reason: PRIVATE_CONSOLE_REASON,
        suggestedFix: PRIVATE_CONSOLE_FIX,
        evidence: ["Private Console evidence: Google URL Inspection NEUTRAL"],
      },
    ],
  };
  for (const data of [
    {
      kind: "audit_full",
      source: "seo_coworker",
      ownerId: null,
      payload: publicPayload,
    },
    {
      kind: "index_triage",
      source: "seo_worker",
      ownerId: actor.userId,
      payload: privatePayload,
    },
  ])
    await prisma.projectSeoObservation.create({
      data: {
        auditId: actor.owner.id,
        sourceKey: randomUUID(),
        sourceTaskId: taskId,
        visibility: "PRIVATE",
        pageIds,
        scopeVersion: 0,
        observedAt: new Date(observedAt),
        artifactHash: sha256(JSON.stringify(data.payload)),
        ...data,
      },
    });
}

describe.skipIf(!enabled)(
  "Organization Audit context with real storage and membership",
  () => {
    beforeAll(async () => {
      for (const [id, name] of [
        [firstUserId, "First shared Audit member"],
        [secondUserId, "Second shared Audit member"],
        [foreignUserId, "Foreign Audit owner"],
      ])
        await prisma.user.create({
          data: {
            id,
            name,
            email: `${id}@example.test`,
            emailVerified: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        });
      await prisma.organization.create({
        data: {
          id: organizationId,
          name: "Shared Audit fixture",
          slug: organizationId,
          workspace: { create: { id: workspaceId } },
          members: {
            create: [firstUserId, secondUserId].map((userId) => ({
              userId,
              role: "member",
              seatAssignedAt: new Date(),
            })),
          },
        },
      });
      await prisma.workspace.create({
        data: { id: foreignWorkspaceId, userId: foreignUserId },
      });
      // Fund the real payer wallets so these tests reach their sharing and revocation checks.
      for (const payer of [
        { userId: firstUserId, organizationId },
        { userId: foreignUserId, organizationId: null },
      ]) {
        const amount = convertCreditsToCents(FIXTURE_CREDITS);
        const topUp = await mainnet().transaction.create({
          data: { ...payer, amount },
        });
        await mainnet().creditBucket.create({
          data: {
            amount,
            ...(payer.organizationId
              ? { organizationId: payer.organizationId }
              : { userId: payer.userId }),
            sourceTransactionId: topUp.id,
          },
        });
      }
    });
    beforeEach(() => {
      vi.clearAllMocks();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error("Unexpected live network request");
        }),
      );
    });
    afterEach(() => vi.unstubAllGlobals());
    afterAll(async () => {
      await mainnet().transaction.deleteMany({
        where: {
          OR: [
            { organizationId },
            { userId: { in: [firstUserId, secondUserId, foreignUserId] } },
          ],
        },
      });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.workspace.deleteMany({ where: { id: foreignWorkspaceId } });
      await prisma.user.deleteMany({
        where: { id: { in: [firstUserId, secondUserId, foreignUserId] } },
      });
      await prisma.$disconnect();
    });

    it("lets a teammate archive and restore the same report with its history", async () => {
      const { workspace, actor, other } = await audit("Shared archive");
      const id = actor.owner.id;
      const observation = await recordNativeSeoMetrics(actor, metrics(14));
      const turn = await sendSeoChat(actor, question("Keep this history"), {
        generate: async () => modelReply,
      });
      await expect(
        setSeoAuditArchived(outsider, id, true),
      ).rejects.toMatchObject({ status: 404 });
      await setSeoAuditArchived(other, id, true);
      await expect(getProjectSeoWorkspace(actor)).rejects.toMatchObject({
        status: 404,
      });
      await expect(
        getSeoAuditWorkspaceMapping(other.userId, id),
      ).rejects.toMatchObject({ status: 404 });
      expect(
        (await listSeoAudits(other, { status: "archived" })).audits.map(
          (row) => row.id,
        ),
      ).toContain(id);
      await expect(
        setSeoAuditArchived(outsider, id, false),
      ).rejects.toMatchObject({ status: 404 });
      await setSeoAuditArchived(other, id, false);
      const restored = await getProjectSeoWorkspace(other);
      expect(restored.scope.pageIds).toEqual(workspace.scope.pageIds);
      expect(restored.metrics).toMatchObject([{ value: 14 }]);
      expect(
        await prisma.projectSeoObservation.findUnique({
          where: { id: observation.id },
        }),
      ).toMatchObject({ auditId: id });
      expect((await listSeoChat(other)).turns.map((row) => row.id)).toContain(
        turn.id,
      );
    });

    it("keeps legacy deleted reports out of the archive and refuses their restoration", async () => {
      const { actor, other } = await audit("Previously deleted");
      const id = actor.owner.id;
      await prisma.seoAudit.update({
        where: { id },
        data: { deletedAt: new Date() },
      });
      expect(
        (await listSeoAudits(other, { status: "archived" })).audits.map(
          (row) => row.id,
        ),
      ).not.toContain(id);
      await expect(setSeoAuditArchived(other, id, false)).rejects.toMatchObject(
        { status: 404 },
      );
      await expect(setSeoAuditArchived(actor, id, true)).rejects.toMatchObject({
        status: 404,
      });
    });

    it("shares a dismissed action across members, restores it on retry, and rejects foreign or private sources", async () => {
      const { actor, other, workspace } = await audit(
        "Shared action dismissal",
      );
      const page = workspace.pages[0]!;
      const raw = legacyReport();
      const payload = parsePublicSeoArtifact({
        ...raw,
        request: { url: page.url },
      });
      const observation = await prisma.projectSeoObservation.create({
        data: {
          auditId: actor.owner.id,
          source: "seo_coworker",
          sourceKey: randomUUID(),
          kind: "audit_full",
          pageIds: [page.id],
          artifactHash: "dismissal-fixture",
          observedAt: new Date(payload.observedAt),
          payload,
        },
      });
      const [action] = (await getProjectSeoWorkspace(actor)).actions;
      expect(action?.observationId).toBe(observation.id);
      const input = {
        observationId: observation.id,
        actionId: action!.id,
        dismissed: true,
      };
      async function set(
        viewer: typeof firstMember | typeof outsider,
        body = input,
        auditId = actor.owner.id,
      ) {
        const app = createTaskScheduleTestApp(
          (root) =>
            root.route("/audits/:id", createSeoWorkspaceRouter("audit")),
          {
            actor: "user",
            userId: viewer.userId,
            role: "user",
            organizationId: viewer.organizationId,
          },
          viewer,
        );
        const response = await app.request(
          `http://localhost/audits/${auditId}/actions/dismissal`,
          jsonRequest("PUT", body),
        );
        return response.status;
      }
      expect(await Promise.all([set(firstMember), set(secondMember)])).toEqual([
        204, 204,
      ]);
      const dismissed = await getProjectSeoWorkspace(other);
      expect(dismissed.actions).toEqual([{ ...action, dismissed: true }]);
      expect(dismissed.observations).toHaveLength(1);
      expect(
        await prisma.projectSeoObservation.count({
          where: { auditId: actor.owner.id, kind: "action_dismissal" },
        }),
      ).toBe(1);
      expect(await set(outsider)).toBe(404);
      const separate = await audit("Separate action dismissal");
      expect(await set(firstMember, input, separate.actor.owner.id)).toBe(404);
      expect(await set(firstMember, { ...input, actionId: "missing" })).toBe(
        404,
      );
      const privateSource = await legacyPrivateRows(actor, [page.id]);
      expect(
        await set(secondMember, {
          ...input,
          observationId: privateSource.observation.id,
        }),
      ).toBe(404);
      expect(
        await Promise.all([
          set(secondMember, { ...input, dismissed: false }),
          set(firstMember, { ...input, dismissed: false }),
        ]),
      ).toEqual([204, 204]);
      expect((await getProjectSeoWorkspace(actor)).actions).toEqual([action]);
      await setSeoAuditArchived(firstMember, actor.owner.id, true);
      expect(await set(firstMember)).toBe(404);
    });

    it("returns the viewer's own Search Console selection when a colleague synced the same pages", async () => {
      const { actor, other } = await audit("Shared Search Console pages");
      const property = "sc-domain:example.test";
      await recordNativeSeoMetrics(actor, {
        ...metrics(0),
        provider: "search_console",
        propertyId: property,
        channel: "organic",
        metrics: [],
      });
      async function readSelection(viewer: SeoActor) {
        const app = createTaskScheduleTestApp(
          (root) =>
            root.route("/audits/:id", createSeoWorkspaceRouter("audit")),
          {
            actor: "user",
            userId: viewer.userId,
            role: "user",
            organizationId,
          },
          { userId: viewer.userId, workspaceId, organizationId },
        );
        const response = await app.request(
          `http://localhost/audits/${viewer.owner.id}`,
        );
        expect(response.status).toBe(200);
        return (await response.json()).data.searchConsolePropertyId;
      }
      expect(await readSelection(other)).toBeNull();
      expect(await readSelection(actor)).toBe(property);
    });

    it("reopens only the owner's recommendation on named organic conversions and protects the acknowledgement from a teammate", async () => {
      const { actor, other, workspace } = await audit("Owner action review");
      const page = workspace.pages[0]!;
      const connection = await prisma.seoConnection.create({
        data: {
          workspaceId,
          userId: firstUserId,
          provider: "ga4",
          status: "ACTIVE",
          composioAccountId: randomUUID(),
          entityId: randomUUID(),
        },
      });
      try {
        const account = (await resolveSeoStatisticsIntegration(actor, "ga4"))!;
        const version = connectionVersion(account);
        await saveSeoBrief(actor, {
          expectedRevision: 0,
          objective: "sales",
          audience: null,
          outcome: null,
          constraints: null,
          pages: [
            {
              pageId: page.id,
              role: "product",
              action: "buy",
              indexIntent: "index",
              job: null,
            },
          ],
        });
        const origin = "2026-09-08T12:00:00Z";
        const raw = legacyReport();
        const payload = parsePublicSeoArtifact({
          ...raw,
          request: { url: page.url },
          header: { ...raw.header, capturedAt: origin },
          strategyDecisions: [
            {
              kind: "offer_availability",
              id: "stock",
              targetUrl: page.url,
              action: "Clarify the current stock status.",
              reason: "The stock information differs across page elements.",
              alternative: "Keep the current offer.",
              nextCheck: "Review the purchase outcomes for this page.",
              evidence: ["offerAvailability"],
            },
          ],
        });
        await prisma.projectSeoObservation.create({
          data: {
            auditId: actor.owner.id,
            source: "seo_coworker",
            kind: "audit_full",
            sourceKey: randomUUID(),
            pageIds: [page.id],
            artifactHash: "action-fixture",
            observedAt: new Date(origin),
            payload,
          },
        });
        async function sync(
          from: string,
          to: string,
          at: string,
          count: number,
        ) {
          return recordNativeSeoMetrics(
            actor,
            {
              ...metrics(50),
              from,
              to,
              observedAt: at,
              channel: "organic",
              landingPages: {
                channel: "organic",
                timeZone: "UTC",
                verifiedHost: "example.test",
                rows: [
                  {
                    pageUrl,
                    sessions: 100,
                    keyEvents: 99,
                    engagementSeconds: 4000,
                    views: 200,
                  },
                ],
              },
              landingEngagementEvidence: { connectionVersion: version },
            },
            {
              outcomes: {
                version: 1,
                accountKey: landingOutcomeAccountKey(account),
                propertyId: "properties/123",
                verifiedHost: "example.test",
                timeZone: "UTC",
                channel: "organic",
                from,
                to,
                rows: [
                  { pageUrl, event: "purchase", count },
                  { pageUrl, event: "sign_up", count: 77 },
                ],
              },
            },
          );
        }
        const baseline = await sync(
          "2026-09-01",
          "2026-09-07",
          "2026-09-08T06:00:00Z",
          10,
        );
        const change = await sync(
          "2026-09-09",
          "2026-09-15",
          "2026-09-16T12:00:00Z",
          3,
        );
        const app = (viewer: SeoActor) =>
          createTaskScheduleTestApp(
            (root) =>
              root.route("/audits/:id", createSeoWorkspaceRouter("audit")),
            {
              actor: "user",
              userId: viewer.userId,
              role: "user",
              organizationId,
            },
            { userId: viewer.userId, workspaceId, organizationId },
          );
        const url = `http://localhost/audits/${actor.owner.id}`;
        const lookup = async (viewer: SeoActor) => {
          const res = await app(viewer).request(url);
          expect(res.status).toBe(200);
          const data = (await res.json()).data;
          return data.actions.find(
            (a: { decision?: { kind: string } }) =>
              a.decision?.kind === "offer_availability",
          );
        };
        const item = await lookup(actor);
        expect(item).toMatchObject({
          followUpReview: {
            kind: "purchase_rate_changed",
            before: 10,
            after: 3,
            baselineObservationId: baseline.id,
            observationId: change.id,
            beforePeriod: { sessions: 100 },
            afterPeriod: { sessions: 100 },
          },
        });
        const input = {
          pageId: page.id,
          actionId: item.id,
          kind: item.followUpReview.kind,
          baselineObservationId: baseline.id,
          observationId: change.id,
        };
        const acknowledge = async (viewer: SeoActor) =>
          (
            await app(viewer).request(url + "/actions/reviews", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(input),
            })
          ).status;
        expect((await lookup(other)).followUpReview).toBeUndefined();
        expect(await acknowledge(other)).toBe(409);
        expect(await acknowledge(actor)).toBe(204);
        await sync("2026-09-09", "2026-09-15", "2026-09-17T12:00:00Z", 3);
        expect(await acknowledge(actor)).toBe(204);
        expect(await acknowledge(other)).toBe(409);
        expect((await lookup(actor)).followUpReview).toBeUndefined();
        const receipts = await prisma.projectSeoObservation.findMany({
          where: { auditId: actor.owner.id, kind: "recommendation_review" },
        });
        expect(receipts).toHaveLength(1);
        expect(receipts[0]).toMatchObject({
          ownerId: firstUserId,
          visibility: "PRIVATE",
          pageIds: [],
        });
        await sync("2026-09-16", "2026-09-22", "2026-09-23T12:00:00Z", 4);
        expect((await lookup(actor)).followUpReview).toBeUndefined();
        await sync("2026-09-23", "2026-09-29", "2026-09-30T12:00:00Z", 10);
        const later = await sync(
          "2026-09-30",
          "2026-10-06",
          "2026-10-07T12:00:00Z",
          4,
        );
        expect((await lookup(actor)).followUpReview.observationId).toBe(
          later.id,
        );
        expect(
          (await getProjectSeoWorkspace(actor)).actions.some(
            (a) => a.followUpReview,
          ),
        ).toBe(false);
        await prisma.seoConnection.update({
          where: { id: connection.id },
          data: { status: "DISCONNECTED" },
        });
        // The stored syncs are the report's evidence (ADR 0095): a disconnect does not withdraw them.
        expect((await lookup(actor)).followUpReview.observationId).toBe(
          later.id,
        );
        expect(
          await prisma.projectSeoActionTask.count({
            where: { auditId: actor.owner.id },
          }),
        ).toBe(0);
        expect(boundary.read).not.toHaveBeenCalled();
      } finally {
        await prisma.seoConnection.delete({ where: { id: connection.id } });
      }
    });

    it("corroborates a headline topic with one member's retained query across two pages and keeps it out of shared contexts", async () => {
      const { actor, other, workspace } = await audit(
        "Search evidence for a heading phrase",
      );
      const second = await addProjectSeoPage(actor, {
        url: "https://example.test/fuentes-termales-norte",
        relationship: "related",
        relatedToPageId: workspace.pages[0].id,
      });
      const pages = [workspace.pages[0], second],
        topic = "Fuentes termales",
        query = "Fuentes termales del norte";
      const raw = legacyReport();
      const children = pages.map((p, i) => ({
        ...raw,
        request: { url: p.url },
        articleDates: {
          publishedOn: i ? "2026-10-04" : "2026-10-01",
          headline: topic + ": " + (i ? "Agua mineral" : "Rutas cortas"),
          record: String(i + 1).repeat(64),
        },
      }));
      const dated = children.map((c) => ({
        url: c.request.url,
        publishedOn: c.articleDates.publishedOn,
        record: c.articleDates.record,
      }));
      const payload = parsePublicSeoArtifact({
        ...siteStrategyReport(),
        pages: children,
        request: { url: pageUrl, pages: [{ url: second.url }] },
        selection: {
          pages: pages.map((p) => ({ url: p.url, source: "owner" })),
        },
        topicLaunches: [
          {
            topic,
            basis: "headline_phrase",
            publishedFrom: dated[0].publishedOn,
            publishedThrough: dated[1].publishedOn,
            pages: dated,
          },
        ],
      });
      expect(payload.topicLaunches).toHaveLength(1);
      await prisma.projectSeoObservation.create({
        data: {
          auditId: actor.owner.id,
          kind: "audit_full",
          source: "seo_coworker",
          sourceKey: randomUUID(),
          pageIds: pages.map((p) => p.id),
          artifactHash: "public-topic",
          payload,
          observedAt: new Date(payload.observedAt),
        },
      });
      const base = {
        ...metrics(1),
        provider: "search_console" as const,
        propertyId: "sc-domain:example.test",
        channel: "organic" as const,
        pageUrls: pages.map((p) => p.url),
        observedAt: "2026-11-04T12:00:00Z",
      };
      const rows = pages.map((p) => ({
        query,
        pageUrl: p.url,
        clicks: 1,
        impressions: 15,
        ctr: 1 / 15,
        averagePosition: 9,
      }));
      await recordNativeSeoMetrics(actor, {
        ...base,
        queries: { rowLimit: 250, truncated: false, rows },
      });
      const opts = { includePrivateReviews: true };
      const results = await getProjectSeoWorkspace(actor, {}, opts);
      expect(results.privateTopicQueries).toMatchObject([
        { topic, query, pages: pages.map((p) => p.url).sort() },
      ]);
      // ADR 0095: another seated member of the report reads the same Search Console query evidence.
      expect(
        (await getProjectSeoWorkspace(other, {}, opts)).privateTopicQueries,
      ).toEqual(results.privateTopicQueries);
      // A teammate's later read of one group page cannot assess the query, so it keeps the earlier corroboration.
      await recordNativeSeoMetrics(other, {
        ...base,
        pageUrls: [pages[0].url],
        observedAt: "2026-11-04T18:00:00Z",
        queries: { rowLimit: 250, truncated: false, rows: rows.slice(0, 1) },
      });
      expect(
        (await getProjectSeoWorkspace(actor, {}, opts)).privateTopicQueries,
      ).toEqual(results.privateTopicQueries);
      expect(
        (await getProjectSeoWorkspace(actor)).privateTopicQueries,
      ).toBeUndefined();
      expect(
        (await getProjectSeoWorkspace(actor, { pageId: second.id }, opts))
          .privateTopicQueries,
      ).toBeUndefined();
      await recordNativeSeoMetrics(actor, {
        ...base,
        observedAt: "2026-11-05T12:00:00Z",
        queries: { rowLimit: 250, truncated: false, rows: rows.slice(0, 1) },
      });
      expect(
        (await getProjectSeoWorkspace(actor, {}, opts)).privateTopicQueries,
      ).toBeUndefined();
    });

    it("shares new organization measurements and authored chat across current members without transferring account access", async () => {
      const { actor, other } = await audit("Shared members");
      await prisma.seoConnection.create({
        data: {
          workspaceId,
          userId: firstUserId,
          provider: "ga4",
          status: "ACTIVE",
          composioAccountId: "shared-test-owner-account",
          entityId: "shared-test-owner-entity",
          authConfigId: "private-config-must-not-enter-model",
        },
      });
      const storedMetric = await recordNativeSeoMetrics(actor, metrics(321));
      expect(storedMetric).toMatchObject({
        ownerId: firstUserId,
        visibility: "SHARED",
      });
      const first = await sendSeoChat(actor, question("Shared measurements?"), {
        generate: vi.fn(async () => modelReply),
      });
      expect(first).toMatchObject({
        author: { id: firstUserId, name: "First shared Audit member" },
      });
      expect(
        await prisma.seoAuditChatTurn.findUniqueOrThrow({
          where: { id: first.id },
        }),
      ).toMatchObject({ visibility: "SHARED" });
      const shared = await getProjectSeoWorkspace(other);
      expect(shared).toMatchObject({
        sharing: "organization",
        metrics: [expect.objectContaining({ value: 321 })],
      });
      expect(await listSeoChat(other)).toMatchObject({
        sharing: "organization",
        turns: [
          expect.objectContaining({
            id: first.id,
            author: { id: firstUserId, name: "First shared Audit member" },
          }),
        ],
      });
      const generate = vi.fn(async (_system: string, prompt: string) => {
        const envelope = JSON.parse(prompt);
        expect(envelope.history).toEqual([
          {
            question: "Shared measurements?",
            reply: "Review the shared measurements.",
          },
        ]);
        expect(JSON.parse(envelope.auditEvidence).metrics).toMatchObject([
          { key: "page_views", value: 321 },
        ]);
        expect(prompt).not.toMatch(
          /shared-test-owner-account|shared-test-owner-entity|private-config-must-not-enter-model/,
        );
        return modelReply;
      });
      const second = await sendSeoChat(other, question("What changed?"), {
        generate,
      });
      expect(second).toMatchObject({
        author: { id: secondUserId, name: "Second shared Audit member" },
      });
      expect((await listSeoChat(actor)).turns.map((turn) => turn.id)).toEqual([
        first.id,
        second.id,
      ]);
      expect(
        await resolveSeoStatisticsIntegration(firstMember, "ga4"),
      ).toMatchObject({ composioAccountId: "shared-test-owner-account" });
      expect(
        await resolveSeoStatisticsIntegration(secondMember, "ga4"),
      ).toBeNull();
      expect(await getSeoConnection(secondMember, "ga4")).toMatchObject({
        status: "not_connected",
        source: "none",
      });
      expect(
        await listProjectSeoStatisticsProperties(other, "ga4"),
      ).toMatchObject({ status: "not_connected", properties: [] });
      await disconnectSeoConnection(secondMember, "ga4");
      expect(await getSeoConnection(firstMember, "ga4")).toMatchObject({
        status: "connected",
        source: "native",
      });
      expect(boundary.deleteAccount).not.toHaveBeenCalled();
      expect(boundary.tools).not.toHaveBeenCalled();
      expect(boundary.read).not.toHaveBeenCalled();
    });

    it("excludes legacy private turns and measurements from organization context even for their original author", async () => {
      const { actor, other, workspace } = await audit("Legacy isolation");
      const legacy = await legacyPrivateRows(actor, workspace.scope.pageIds);
      expect(legacy.observation).toMatchObject({ visibility: "PRIVATE" });
      expect(legacy.turn).toMatchObject({ visibility: "PRIVATE" });
      for (const reader of [actor, other]) {
        expect((await getProjectSeoWorkspace(reader)).metrics).toEqual([]);
        expect((await listSeoChat(reader)).turns).toEqual([]);
      }
      const deniedGenerate = vi.fn(async () => modelReply);
      await expect(
        sendSeoChat(
          actor,
          {
            question: legacy.turn.question,
            idempotencyKey: legacy.turn.idempotencyKey,
          },
          { generate: deniedGenerate },
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(deniedGenerate).not.toHaveBeenCalled();
      const generated = vi.fn(async (_system: string, prompt: string) => {
        const envelope = JSON.parse(prompt);
        expect(envelope.history).toEqual([]);
        expect(JSON.parse(envelope.auditEvidence).metrics).toEqual([]);
        expect(prompt).not.toContain("Legacy private");
        return modelReply;
      });
      await sendSeoChat(actor, question("Explain only shared context"), {
        generate: generated,
      });
      expect(generated).toHaveBeenCalledTimes(1);
    });

    it("keeps personal Audit context private while returning explicit sharing metadata", async () => {
      const workspace = await createSeoAudit(outsider, {
        name: "Personal remains private",
        firstPage: { url: pageUrl, relationship: "primary" },
      });
      if (!workspace.auditId) throw new Error("Expected personal Audit");
      const actor: SeoActor = {
        ...outsider,
        owner: { kind: "audit", id: workspace.auditId },
      };
      expect(workspace).toMatchObject({ sharing: "personal" });
      expect(await recordNativeSeoMetrics(actor, metrics(12))).toMatchObject({
        visibility: "PRIVATE",
      });
      const turn = await sendSeoChat(actor, question("My personal Audit"), {
        generate: async () => modelReply,
      });
      expect(await listSeoChat(actor)).toMatchObject({
        sharing: "personal",
        turns: [expect.objectContaining({ id: turn.id })],
      });
      expect((await getProjectSeoWorkspace(actor)).metrics).toMatchObject([
        { value: 12 },
      ]);
    });

    it("does not copy owner-only Console findings into a shared reply or another member's history", async () => {
      const { actor, other, workspace } = await audit("Shared chat boundary");
      await consoleFinding(actor, workspace.scope.pageIds);
      const ownerView = await getProjectSeoWorkspace(actor);
      expect(
        ownerView.findings.some((finding) => finding.visibility === "PRIVATE"),
      ).toBe(true);
      expect(ownerView.observations[0].issues).toBe(2);
      const sharedSource = await getProjectSeoWorkspace(
        actor,
        {},
        { includePrivateIndexing: false },
      );
      expect(sharedSource.observations[0].issues).toBe(1);
      const generate = vi.fn(async (_system: string, prompt: string) => {
        const context = JSON.parse(JSON.parse(prompt).auditEvidence);
        expect(prompt).not.toContain(PRIVATE_CONSOLE_REASON);
        expect(prompt).not.toContain(PRIVATE_CONSOLE_FIX);
        expect(prompt).not.toContain("Private Console evidence");
        expect(context.findings).toMatchObject([
          { title: "Public title finding" },
        ]);
        expect(context.totals.findings).toBe(1);
        return modelReply;
      });
      const turn = await sendSeoChat(actor, question("What needs a fix?"), {
        generate,
      });
      expect(generate).toHaveBeenCalledOnce();
      expect(
        await prisma.seoAuditChatTurn.findUniqueOrThrow({
          where: { id: turn.id },
        }),
      ).toMatchObject({
        visibility: "SHARED",
        response: "Review the shared measurements.",
      });
      const history = await listSeoChat(other);
      expect(history.turns.map((row) => row.id)).toEqual([turn.id]);
      expect(JSON.stringify(history)).not.toContain("Private Console");
      await sendSeoChat(other, question("Explain the previous reply"), {
        generate,
      });
      expect(generate).toHaveBeenCalledTimes(2);
    });

    it("retains Console evidence and its saved fix in the owner's personal private conversation", async () => {
      const workspace = await createSeoAudit(outsider, {
        name: "Private Console conversation",
        firstPage: { url: pageUrl, relationship: "primary" },
      });
      if (!workspace.auditId) throw new Error("Expected personal Audit");
      const actor: SeoActor = {
        ...outsider,
        owner: { kind: "audit", id: workspace.auditId },
      };
      await consoleFinding(actor, workspace.scope.pageIds);
      const generated = vi.fn(async (_system: string, prompt: string) => {
        expect(prompt).toContain(PRIVATE_CONSOLE_REASON);
        expect(prompt).toContain(PRIVATE_CONSOLE_FIX);
        expect(prompt).toContain("Google URL Inspection NEUTRAL");
        return {
          ...modelReply,
          text: JSON.stringify({ reply: PRIVATE_CONSOLE_FIX, actions: [] }),
        };
      });
      const turn = await sendSeoChat(
        actor,
        question("How should I fix the indexing issue?"),
        { generate: generated },
      );
      expect(generated).toHaveBeenCalledOnce();
      expect(
        await prisma.seoAuditChatTurn.findUniqueOrThrow({
          where: { id: turn.id },
        }),
      ).toMatchObject({ visibility: "PRIVATE", response: PRIVATE_CONSOLE_FIX });
      expect(JSON.stringify(await listSeoChat(actor))).toContain(
        PRIVATE_CONSOLE_FIX,
      );
      await expect(
        listSeoChat({ ...firstMember, owner: actor.owner }),
      ).rejects.toMatchObject({ status: 404 });
    });

    it("rejects a foreign Workspace and a member whose access was revoked", async () => {
      const { actor, other } = await audit("Membership fences");
      const deniedGenerate = vi.fn(async () => modelReply);
      const foreign: SeoActor = { ...outsider, owner: actor.owner };
      await expect(getProjectSeoWorkspace(foreign)).rejects.toMatchObject({
        status: 404,
      });
      await expect(listSeoChat(foreign)).rejects.toMatchObject({ status: 404 });
      await expect(
        sendSeoChat(foreign, question("Foreign read"), {
          generate: deniedGenerate,
        }),
      ).rejects.toMatchObject({ status: 404 });
      await prisma.member.deleteMany({
        where: { organizationId, userId: secondUserId },
      });
      try {
        await expect(getProjectSeoWorkspace(other)).rejects.toMatchObject({
          status: 404,
        });
        await expect(listSeoChat(other)).rejects.toMatchObject({ status: 404 });
        await expect(
          setSeoAuditArchived(other, actor.owner.id, true),
        ).rejects.toMatchObject({ status: 404 });
        await expect(
          sendSeoChat(other, question("Revoked read"), {
            generate: deniedGenerate,
          }),
        ).rejects.toMatchObject({ status: 404 });
        expect(deniedGenerate).not.toHaveBeenCalled();
      } finally {
        await prisma.member.create({
          data: {
            organizationId,
            userId: secondUserId,
            role: "member",
            seatAssignedAt: new Date(),
          },
        });
      }
    });

    it("maps an Audit to its workspace only for a reader who can open it after a switch", async () => {
      const { actor } = await audit("Workspace mapping");
      const id = actor.owner.id;
      const mapping = { workspaceId, organizationId };
      await expect(
        getSeoAuditWorkspaceMapping(firstUserId, id),
      ).resolves.toMatchObject(mapping);
      await expect(
        getSeoAuditWorkspaceMapping(secondUserId, id),
      ).resolves.toMatchObject(mapping);
      // A stranger gets the answer of an id that does not exist.
      const missing = await getSeoAuditWorkspaceMapping(
        foreignUserId,
        randomUUID(),
      ).catch((error: unknown) => error);
      const foreign = await getSeoAuditWorkspaceMapping(
        foreignUserId,
        id,
      ).catch((error: unknown) => error);
      expect(missing).toMatchObject({ status: 404 });
      expect(foreign).toMatchObject({
        status: 404,
        message: (missing as Error).message,
      });
      // On a plan with seats, a member without one cannot open the Audit
      // after a switch.
      const contract = await prisma.enterpriseContract.create({
        data: {
          organizationId,
          status: "active",
          activatedAt: new Date(),
          periodCount: 1,
          seats: 2,
          centsPerMonth: 0n,
        },
      });
      await prisma.member.updateMany({
        where: { organizationId, userId: secondUserId },
        data: { seatAssignedAt: null },
      });
      try {
        // The seated member still gets the mapping on that plan.
        await expect(
          getSeoAuditWorkspaceMapping(firstUserId, id),
        ).resolves.toMatchObject(mapping);
        await expect(
          getSeoAuditWorkspaceMapping(secondUserId, id),
        ).rejects.toMatchObject({ status: 404 });
        await prisma.member.deleteMany({
          where: { organizationId, userId: secondUserId },
        });
        await expect(
          getSeoAuditWorkspaceMapping(secondUserId, id),
        ).rejects.toMatchObject({ status: 404 });
      } finally {
        await prisma.enterpriseContract.delete({ where: { id: contract.id } });
        await prisma.member.deleteMany({
          where: { organizationId, userId: secondUserId },
        });
        await prisma.member.create({
          data: {
            organizationId,
            userId: secondUserId,
            role: "member",
            seatAssignedAt: new Date(),
          },
        });
      }
    });

    it("refuses to publish an organization reply when membership changes during model generation", async () => {
      const { actor, other } = await audit("Revoked during reply");
      const input = question("Member before the reply");
      let release!: (value: typeof modelReply) => void;
      let entered!: () => void;
      let memberRemoved = false;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const reply = new Promise<typeof modelReply>((resolve) => {
        release = resolve;
      });
      const active = sendSeoChat(actor, input, {
        generate: async () => {
          entered();
          return reply;
        },
      });
      await started;
      try {
        const concurrentGenerate = vi.fn(async () => modelReply);
        await expect(
          sendSeoChat(
            other,
            question("Another member while the shared reply runs"),
            { generate: concurrentGenerate },
          ),
        ).rejects.toMatchObject({ status: 409 });
        expect(concurrentGenerate).not.toHaveBeenCalled();
        await prisma.member.deleteMany({
          where: { organizationId, userId: firstUserId },
        });
        memberRemoved = true;
        release(modelReply);
        await expect(active).rejects.toMatchObject({ status: 404 });
        expect(
          await prisma.seoAuditChatTurn.findUniqueOrThrow({
            where: {
              auditId_userId_idempotencyKey: {
                auditId: actor.owner.id,
                userId: firstUserId,
                idempotencyKey: input.idempotencyKey,
              },
            },
          }),
        ).toMatchObject({
          status: "failed",
          response: null,
          costUsd: modelReply.costUsd,
        });
      } finally {
        release(modelReply);
        await active.catch(() => undefined);
        if (memberRemoved)
          await prisma.member.create({
            data: {
              organizationId,
              userId: firstUserId,
              role: "member",
              seatAssignedAt: new Date(),
            },
          });
      }
    });

    it("requires the linked Project to stay in the Audit Workspace", async () => {
      const foreignProject = await prisma.project.create({
        data: { workspaceId: foreignWorkspaceId, name: "Foreign Project" },
      });
      await expect(
        audit("Foreign link", foreignProject.id),
      ).rejects.toMatchObject({ status: 404 });
      const project = await prisma.project.create({
        data: { workspaceId, name: "Linked Project" },
      });
      const { actor } = await audit("Project moved later", project.id);
      await prisma.project.update({
        where: { id: project.id },
        data: { workspaceId: foreignWorkspaceId },
      });
      try {
        await expect(getProjectSeoWorkspace(actor)).rejects.toMatchObject({
          status: 404,
        });
        await expect(listSeoChat(actor)).rejects.toMatchObject({ status: 404 });
      } finally {
        await prisma.project.update({
          where: { id: project.id },
          data: { workspaceId },
        });
      }
    });

    it("blocks linked Project writes after closure and does not start a model call", async () => {
      const project = await prisma.project.create({
        data: { workspaceId, name: "Closing Project" },
      });
      const { actor } = await audit("Read-only linked Audit", project.id);
      await prisma.project.update({
        where: { id: project.id },
        data: { closingAt: new Date() },
      });
      const generate = vi.fn(async () => modelReply);
      expect(
        (await getProjectSeoWorkspace(actor)).availableActions.canEdit,
      ).toBe(false);
      await expect(
        addProjectSeoPage(actor, {
          url: "https://example.test/closed",
          relationship: "related",
        }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        recordNativeSeoMetrics(actor, metrics(42)),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        sendSeoChat(actor, question("Cannot write closed context"), {
          generate,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(generate).not.toHaveBeenCalled();
    });

    it("rechecks linked Project closure after a deferred model reply and records the incurred cost without publishing it", async () => {
      const project = await prisma.project.create({
        data: { workspaceId, name: "Project closes during reply" },
      });
      const { actor } = await audit("Closure race", project.id);
      let release!: (value: typeof modelReply) => void;
      let entered!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const reply = new Promise<typeof modelReply>((resolve) => {
        release = resolve;
      });
      const input = question("Explain before closing");
      const active = sendSeoChat(actor, input, {
        generate: async () => {
          entered();
          return reply;
        },
      });
      await started;
      try {
        await prisma.project.update({
          where: { id: project.id },
          data: { closingAt: new Date() },
        });
      } finally {
        release(modelReply);
      }
      await expect(active).rejects.toMatchObject({ status: 409 });
      expect(
        await prisma.seoAuditChatTurn.findUniqueOrThrow({
          where: {
            auditId_userId_idempotencyKey: {
              auditId: actor.owner.id,
              userId: firstUserId,
              idempotencyKey: input.idempotencyKey,
            },
          },
        }),
      ).toMatchObject({
        status: "failed",
        response: null,
        costUsd: modelReply.costUsd,
      });
    });
  },
);
