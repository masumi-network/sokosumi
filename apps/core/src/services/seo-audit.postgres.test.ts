import { randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { getEnv } from "@/config/env";
import prisma from "@/lib/db/prisma";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import audits from "@/routes/v1/seo/audits";
import {
  requestSeoAnalysisSchema,
  type SeoActor,
} from "@/schemas/project-seo.schema";
import {
  addProjectSeoPage,
  createProjectSeoScope,
  getProjectSeoWorkspace,
  saveProjectSeoCompetitor,
  saveProjectSeoKeyword,
} from "./project-seo.service";
import { requestProjectSeoAnalysis } from "./project-seo-operations.service";
import { createSeoAudit, listSeoAudits } from "./seo-audit.service";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const userId = randomUUID(),
  workspaceId = randomUUID(),
  foreignUserId = randomUUID(),
  foreignWorkspaceId = randomUUID();
const actor = { userId, workspaceId, organizationId: null };
const foreignActor = {
  userId: foreignUserId,
  workspaceId: foreignWorkspaceId,
  organizationId: null,
};
const firstPage = {
  url: "https://example.test/landing#section",
  relationship: "primary" as const,
};
function auditActor(id: string): SeoActor {
  return { ...actor, owner: { kind: "audit", id } };
}

function routeApp(
  authContext: AuthenticationContext = {
    actor: "user",
    userId,
    organizationId: null,
    role: "user",
  },
) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("requestId", "native-seo-audit-test");
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    c.set("workspaceContext", { userId, workspaceId, organizationId: null });
    await next();
  });
  app.onError((error, c) =>
    c.json(
      { error: error.message },
      error instanceof HTTPException ? error.status : 500,
    ),
  );
  app.route("/seo/audits", audits);
  return app;
}

describe.skipIf(!enabled)("Workspace-owned SEO Audits", () => {
  beforeAll(async () => {
    for (const [id, ws] of [
      [userId, workspaceId],
      [foreignUserId, foreignWorkspaceId],
    ])
      await prisma.user.create({
        data: {
          id,
          name: "Independent SEO audit fixture",
          email: `${id}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          workspace: { create: { id: ws } },
        },
      });
  });
  afterAll(async () => {
    await prisma.task.deleteMany({
      where: { workspaceId: { in: [workspaceId, foreignWorkspaceId] } },
    });
    await prisma.workspace.deleteMany({
      where: { id: { in: [workspaceId, foreignWorkspaceId] } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: [userId, foreignUserId] } },
    });
    await prisma.$disconnect();
  });

  it("creates the first Audit and page through HTTP without a Project or provider call", async () => {
    expect(await prisma.project.count({ where: { workspaceId } })).toBe(0);
    const response = await routeApp().request("http://localhost/seo/audits", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Landing pages", firstPage }),
    });
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body.data).toMatchObject({
      projectId: null,
      auditName: "Landing pages",
      pages: [{ url: "https://example.test/landing" }],
    });
    const id: string = body.data.auditId;
    expect(await prisma.seoAudit.findUnique({ where: { id } })).toMatchObject({
      workspaceId,
      createdById: userId,
      projectId: null,
    });
    expect(
      await prisma.projectSeoPage.findMany({ where: { auditId: id } }),
    ).toMatchObject([{ projectId: null, auditId: id }]);
    expect(await prisma.project.count({ where: { workspaceId } })).toBe(0);
    const detail = await routeApp().request(
      `http://localhost/seo/audits/${id}`,
    );
    expect(detail.status).toBe(200);
    expect((await detail.json()).data.auditId).toBe(id);
  });

  it("maps an Audit to its workspace over HTTP for its owner only, never for a Coworker", async () => {
    const own = await createSeoAudit(actor, { name: "Mapped", firstPage });
    const foreign = await createSeoAudit(foreignActor, {
      name: "Foreign mapped",
      firstPage,
    });
    const url = (id: string | null) =>
      `http://localhost/seo/audits/${id}/workspace`;
    const mapped = await routeApp().request(url(own.auditId));
    expect(mapped.status).toBe(200);
    expect((await mapped.json()).data).toEqual({
      name: "Mapped",
      workspaceId,
      organizationId: null,
    });
    // Another user's personal Audit is the 404 of an unknown id.
    expect((await routeApp().request(url(foreign.auditId))).status).toBe(404);
    expect((await routeApp().request(url(randomUUID()))).status).toBe(404);
    // A Coworker acting for the owner gets no mapping, even for the owner's Audit.
    const coworker = await routeApp({
      actor: "coworker",
      coworkerId: randomUUID(),
      vendorId: randomUUID(),
      context: { userId, organizationId: null },
    }).request(url(own.auditId));
    expect(coworker.status).toBe(403);
  });

  it("isolates the same URL, keyword and competitor across Audits and rejects foreign page membership", async () => {
    const first = await createSeoAudit(actor, {
      name: "First collection",
      firstPage,
    });
    const second = await createSeoAudit(actor, {
      name: "Second collection",
      firstPage,
    });
    if (!first.auditId || !second.auditId)
      throw new Error("Expected real Audit identities");
    const a = auditActor(first.auditId),
      b = auditActor(second.auditId);
    expect(first.pages[0].id).not.toBe(second.pages[0].id);
    await expect(
      createProjectSeoScope(a, {
        name: "Foreign pages",
        pageIds: [second.pages[0].id],
      }),
    ).rejects.toMatchObject({ status: 404 });
    const keyword = {
      keyword: "release",
      countryCode: "US",
      languageCode: "en",
      priority: "medium" as const,
      saved: true,
    };
    expect((await saveProjectSeoKeyword(a, keyword)).id).not.toBe(
      (await saveProjectSeoKeyword(b, keyword)).id,
    );
    const competitor = {
      url: "https://competitor.example.test/",
      confirmed: true,
    };
    expect((await saveProjectSeoCompetitor(a, competitor)).id).not.toBe(
      (await saveProjectSeoCompetitor(b, competitor)).id,
    );
    await expect(
      getProjectSeoWorkspace({ ...foreignActor, owner: a.owner }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      addProjectSeoPage(
        { ...foreignActor, owner: a.owner },
        { url: "https://example.test/forbidden", relationship: "primary" },
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("paginates only real Audits in the active Workspace and refuses a foreign cursor", async () => {
    const foreign = await createSeoAudit(foreignActor, {
      name: "Foreign collection",
      firstPage,
    });
    const first = await listSeoAudits(actor, { limit: 1 });
    expect(first.audits).toHaveLength(1);
    expect(first.pagination.nextCursor).toBe(first.audits[0].id);
    const second = await listSeoAudits(actor, {
      limit: 1,
      cursor: first.pagination.nextCursor ?? undefined,
    });
    expect(second.audits[0].id).not.toBe(first.audits[0].id);
    expect(first.pagination.total).toBe(
      await prisma.seoAudit.count({ where: { workspaceId, deletedAt: null } }),
    );
    await expect(
      listSeoAudits(actor, { cursor: foreign.auditId ?? "", limit: 1 }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("lists only the named Audits of the active Workspace, at most one page of them", async () => {
    const named = await createSeoAudit(actor, { name: "Named", firstPage });
    await createSeoAudit(actor, { name: "Not named", firstPage });
    const foreign = await createSeoAudit(foreignActor, {
      name: "Foreign named",
      firstPage,
    });
    const read = (ids: string) =>
      routeApp().request(`http://localhost/seo/audits?ids=${ids}`);

    const response = await read(`${named.auditId},${foreign.auditId}`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.map((audit: { id: string }) => audit.id)).toEqual([
      named.auditId,
    ]);
    expect(body.meta.pagination).toMatchObject({ total: 1, nextCursor: null });
    const page = Array.from({ length: 101 }, () => randomUUID());
    expect((await read(page.join(","))).status).toBe(422);
    expect((await read(page.slice(0, 100).join(","))).status).toBe(200);
    expect((await read("not-an-id")).status).toBe(422);
  });

  it("lists each Audit's newest check, failed when its Task ended without a result", async () => {
    const created = await createSeoAudit(actor, {
      name: "Last check collection",
      firstPage: { ...firstPage, url: "https://last-check.example.test/" },
    });
    const auditId = created.auditId ?? "";
    const lastCheck = async () =>
      (await listSeoAudits(actor, { limit: 100 })).audits.find(
        (audit) => audit.id === auditId,
      )?.lastCheck;
    expect(await lastCheck()).toBeNull();
    const check = (
      kind: string,
      status: string,
      createdAt: Date,
      taskId?: string,
    ) =>
      prisma.projectSeoAnalysis.create({
        data: {
          auditId,
          idempotencyKey: randomUUID(),
          requestHash: "x",
          kind,
          status,
          createdAt,
          request: {},
          requestedBy: userId,
          ...(taskId && { taskId }),
        },
      });
    await check("audit_full", "completed", new Date("2026-11-01T10:00Z"));
    const canceled = await prisma.task.create({
      data: {
        name: "SEO page check",
        workspaceId,
        status: "CANCELED",
        ownerId: userId,
      },
    });
    await check(
      "page_check",
      "requested",
      new Date("2026-11-02T10:00Z"),
      canceled.id,
    );
    expect(await lastCheck()).toMatchObject({
      kind: "page_check",
      status: "failed",
    });
    // Another member's private Task: the reader sees the stored status, as on the audit page.
    const hidden = await prisma.task.create({
      data: {
        name: "Private SEO check",
        workspaceId,
        status: "CANCELED",
        ownerId: foreignUserId,
        visibility: "PRIVATE",
      },
    });
    await check(
      "rankings",
      "requested",
      new Date("2026-11-03T10:00Z"),
      hidden.id,
    );
    expect(await lastCheck()).toMatchObject({
      kind: "rankings",
      status: "requested",
    });
  });

  it("lists only the scoped Project's Audits and refuses a foreign Project scope", async () => {
    const project = await prisma.project.create({
      data: { workspaceId, name: "Scoped SEO Project" },
    });
    const linked = await createSeoAudit(actor, {
      name: "Linked Audit",
      firstPage,
      projectId: project.id,
    });
    const scoped = await listSeoAudits(actor, { projectId: project.id });
    expect(scoped.audits.map((audit) => audit.id)).toEqual([linked.auditId]);
    expect(scoped.pagination.total).toBe(1);
    const all = await listSeoAudits(actor, { limit: 100 });
    expect(all.audits.length).toBeGreaterThan(1);
    const foreignProject = await prisma.project.create({
      data: { workspaceId: foreignWorkspaceId, name: "Foreign scope" },
    });
    await expect(
      listSeoAudits(actor, { projectId: foreignProject.id }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("archives and restores an Audit over HTTP without losing a page or a previously issued cursor", async () => {
    const project = await prisma.project.create({
      data: { workspaceId, name: "Audit list cursor" },
    });
    for (const name of ["One", "Two", "Three"]) {
      await createSeoAudit(actor, { name, projectId: project.id, firstPage });
    }
    const scope = { projectId: project.id, limit: 1 };
    const first = await listSeoAudits(actor, scope);
    const selected = first.audits[0];
    const cursor = first.pagination.nextCursor!;
    const expected = await listSeoAudits(actor, { ...scope, cursor });
    const url = `http://localhost/seo/audits/${selected.id}`;
    const setArchived = (archived: boolean) =>
      routeApp().request(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived }),
      });
    expect((await routeApp().request(url, { method: "DELETE" })).status).toBe(
      404,
    );
    for (let attempt = 0; attempt < 2; attempt++)
      expect((await setArchived(true)).status).toBe(204);
    for (const path of ["", "/workspace", "/brief"])
      expect((await routeApp().request(url + path)).status).toBe(404);
    const next = await listSeoAudits(actor, { ...scope, cursor });
    expect(next.audits.map((item) => item.id)).toEqual(
      expected.audits.map((item) => item.id),
    );
    expect(next.pagination.total).toBe(2);
    expect((await listSeoAudits(actor, scope)).audits[0].id).not.toBe(
      selected.id,
    );
    expect(
      await prisma.projectSeoPage.count({ where: { auditId: selected.id } }),
    ).toBe(1);
    const archivedList = await routeApp().request(
      `http://localhost/seo/audits?projectId=${project.id}&status=archived`,
    );
    expect(await archivedList.json()).toMatchObject({
      data: [{ id: selected.id }],
    });
    for (let attempt = 0; attempt < 2; attempt++)
      expect((await setArchived(false)).status).toBe(204);
    expect((await listSeoAudits(actor, scope)).audits[0].id).toBe(selected.id);
    expect((await routeApp().request(url)).status).toBe(200);
  });

  it("returns the first Audit for a retried create with the same key and refuses the key with other input", async () => {
    const idempotencyKey = `create-${randomUUID()}`;
    const before = await prisma.seoAudit.count({ where: { workspaceId } });
    const first = await createSeoAudit(actor, {
      name: "Retried create",
      firstPage,
      idempotencyKey,
    });
    const retry = await createSeoAudit(actor, {
      name: "Retried create",
      firstPage,
      idempotencyKey,
    });
    expect(retry.auditId).toBe(first.auditId);
    expect(await prisma.seoAudit.count({ where: { workspaceId } })).toBe(
      before + 1,
    );
    await expect(
      createSeoAudit(actor, {
        name: "Other name",
        firstPage,
        idempotencyKey,
      }),
    ).rejects.toMatchObject({ status: 409 });
    // Changed input stays a 409, also with a Project that does not exist.
    await expect(
      createSeoAudit(actor, {
        name: "Retried create",
        firstPage,
        projectId: randomUUID(),
        idempotencyKey,
      }),
    ).rejects.toMatchObject({ status: 409 });
    // A create without a key never matches an earlier one.
    const keyless = await createSeoAudit(actor, {
      name: "Retried create",
      firstPage,
    });
    expect(keyless.auditId).not.toBe(first.auditId);
  });

  it("returns the first Audit for a retried create after its Project closed", async () => {
    const project = await prisma.project.create({
      data: { workspaceId, name: "Closed after create" },
    });
    const request = {
      name: "Replay on closed Project",
      firstPage,
      projectId: project.id,
      idempotencyKey: `create-${randomUUID()}`,
    };
    const first = await createSeoAudit(actor, request);
    await prisma.project.update({
      where: { id: project.id },
      data: { closedAt: new Date() },
    });
    const retry = await createSeoAudit(actor, request);
    expect(retry.auditId).toBe(first.auditId);
    // A fresh create on the closed Project is still refused.
    await expect(
      createSeoAudit(actor, {
        ...request,
        idempotencyKey: `create-${randomUUID()}`,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      await prisma.seoAudit.count({ where: { projectId: project.id } }),
    ).toBe(1);
  });

  it("refuses a create key another member of the same workspace already used", async () => {
    const [owner, teammate, organizationId, orgWorkspaceId] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    for (const id of [owner, teammate])
      await prisma.user.create({
        data: {
          id,
          name: "SEO key fixture",
          email: `${id}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "SEO key fixture",
        slug: organizationId,
        workspace: { create: { id: orgWorkspaceId } },
        members: {
          create: [owner, teammate].map((id) => ({
            userId: id,
            role: "member",
            seatAssignedAt: new Date(),
          })),
        },
      },
    });
    try {
      const idempotencyKey = `create-${randomUUID()}`;
      const request = { name: "Shared key", firstPage, idempotencyKey };
      await createSeoAudit(
        { userId: owner, workspaceId: orgWorkspaceId, organizationId },
        request,
      );
      // The same input from a teammate: the key is the first member's, not a replay for another.
      await expect(
        createSeoAudit(
          { userId: teammate, workspaceId: orgWorkspaceId, organizationId },
          request,
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(
        await prisma.seoAudit.count({ where: { workspaceId: orgWorkspaceId } }),
      ).toBe(1);
    } finally {
      await prisma.seoAudit.deleteMany({
        where: { workspaceId: orgWorkspaceId },
      });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.user.deleteMany({
        where: { id: { in: [owner, teammate] } },
      });
    }
  });

  it("rejects a foreign optional Project link without retaining an Audit or its first page", async () => {
    const foreignProject = await prisma.project.create({
      data: { workspaceId: foreignWorkspaceId, name: "Foreign native Project" },
    });
    const before = await prisma.seoAudit.count({ where: { workspaceId } });
    await expect(
      createSeoAudit(actor, {
        name: "Forbidden link",
        firstPage,
        projectId: foreignProject.id,
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(await prisma.seoAudit.count({ where: { workspaceId } })).toBe(
      before,
    );
  });

  it("keeps linked Audit history readable and blocks edits or new Tasks after its Project closes", async () => {
    const project = await prisma.project.create({
      data: { workspaceId, name: "Optional native link" },
    });
    const audit = await createSeoAudit(actor, {
      name: "Independent linked Audit",
      firstPage,
      projectId: project.id,
    });
    if (!audit.auditId) throw new Error("Expected an Audit identity");
    await prisma.project.update({
      where: { id: project.id },
      data: { closedAt: new Date() },
    });
    const owner = auditActor(audit.auditId);
    await expect(
      addProjectSeoPage(owner, {
        url: "https://example.test/related",
        relationship: "related",
        relatedToPageId: audit.pages[0].id,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await getProjectSeoWorkspace(owner)).availableActions.canEdit).toBe(
      false,
    );
    const previous = getEnv().SEO_ANALYSIS_DISPATCH_ENABLED;
    getEnv().SEO_ANALYSIS_DISPATCH_ENABLED = true;
    try {
      await expect(
        requestProjectSeoAnalysis(
          owner,
          requestSeoAnalysisSchema.parse({
            kind: "page_check",
            pageIds: [audit.pages[0].id],
            countryCode: "US",
            languageCode: "en",
            devices: ["desktop"],
            coworkerId: randomUUID(),
            idempotencyKey: "closed-project-must-not-dispatch",
          }),
        ),
      ).rejects.toMatchObject({ status: 409 });
      expect(
        await prisma.projectSeoAnalysis.count({
          where: { auditId: audit.auditId },
        }),
      ).toBe(0);
      expect(
        await prisma.task.count({ where: { projectId: project.id } }),
      ).toBe(0);
    } finally {
      getEnv().SEO_ANALYSIS_DISPATCH_ENABLED = previous;
    }
  });
});
