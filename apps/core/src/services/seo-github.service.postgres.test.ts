import { randomUUID } from "node:crypto";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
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
import { seoGithubChange } from "@/schemas/seo-github.schema";
import {
  auditGithubEvidence,
  auditGithubGrant,
  changeSeoGithub,
  getSeoGithub,
} from "./seo-github.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const proxyExecute = vi.hoisted(() => vi.fn());
vi.mock("./composio-integration-tools.service", async (original) => ({
  ...(await original<typeof import("./composio-integration-tools.service")>()),
  requireComposio: async () => ({ tools: { proxyExecute } }),
}));
vi.mock("./soko-bot-github.service", () => ({
  githubAccountAccess: async () => "read_only",
  githubApps: () => [{ access: "read_only" }],
}));
const repository = "acme/private";
const metadata = { status: 200, data: { id: 42, full_name: repository } };
const text = Buffer.from("# SecretName payment gateway\ncolor: #ffee88");
const readme = {
  status: 200,
  data: {
    type: "file",
    path: "README.md",
    encoding: "base64",
    size: text.length,
    content: text.toString("base64"),
  },
};

describe.skipIf(!enabled)("Recurring SEO GitHub access", () => {
  const userId = randomUUID(),
    teammate = randomUUID(),
    organizationId = randomUUID(),
    workspaceId = randomUUID();
  const personal = randomUUID(),
    shared = randomUUID(),
    other = randomUUID();
  async function audit(projectId?: string) {
    const { id } = await prisma.seoAudit.create({
      data: {
        workspaceId,
        createdById: teammate,
        name: "SEO",
        projectId: projectId ?? null,
      },
    });
    return {
      userId,
      organizationId,
      workspaceId,
      owner: { kind: "audit" as const, id },
    };
  }
  beforeAll(async () => {
    for (const id of [userId, teammate])
      await prisma.user.create({
        data: {
          id,
          name: "Fixture",
          email: id + "@example.test",
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    await prisma.organization.create({
      data: {
        id: organizationId,
        name: "Fixture",
        slug: organizationId,
        workspace: { create: { id: workspaceId } },
        members: {
          create: [userId, teammate].map((userId) => ({
            userId,
            role: "member",
            seatAssignedAt: new Date(),
          })),
        },
      },
    });
    for (const [id, owner] of [
      [personal, userId],
      [shared, null],
      [other, teammate],
    ] as const) {
      const bot = await prisma.sokoBot.create({
        data: { workspaceId, userId: owner, versionId: "fixture" },
      });
      await prisma.sokoBotIntegration.create({
        data: {
          id,
          sokoBotId: bot.id,
          connectorUserId: owner ?? userId,
          composioAccountId: randomUUID(),
          provider: "github",
          status: "ACTIVE",
        },
      });
    }
  });
  beforeEach(() => {
    proxyExecute.mockImplementation(async ({ endpoint }) =>
      endpoint.endsWith("/readme") ? readme : metadata,
    );
  });
  afterAll(async () => {
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: { in: [teammate, userId] } } });
    await prisma.$disconnect();
  });
  it("offers both scopes, never a teammate's account or arbitrary paths", async () => {
    const actor = await audit();
    const { accounts } = await getSeoGithub(actor);
    expect(accounts.map((a) => a.id).sort()).toEqual([personal, shared].sort());
    await expect(
      changeSeoGithub(actor, { integrationId: other, repository }),
    ).rejects.toMatchObject({ status: 403 });
    for (const name of [
      "acme/..",
      "acme/repo?ref=main",
      "acme/repo/contents/file",
      "acme/evil%2Fpath",
    ]) {
      expect(
        seoGithubChange.safeParse({ integrationId: shared, repository: name })
          .success,
      ).toBe(false);
    }
  });
  it("lets teammates run future audits without disclosing the repository or authorizing other operations", async () => {
    const actor = await audit();
    const runner = { ...actor, userId: teammate };
    await changeSeoGithub(actor, { integrationId: personal, repository });
    const { grant } = await getSeoGithub(runner);
    expect(grant).toMatchObject({ repository: null, canRevoke: false });
    await expect(
      changeSeoGithub(runner, { revoke: grant!.id }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      changeSeoGithub(runner, { integrationId: other, repository }),
    ).rejects.toMatchObject({ status: 409 });
    expect(await auditGithubGrant(prisma, runner, new Date(0))).toBeNull();
    const future = new Date(Date.now() + 365 * 86400000);
    const source = await auditGithubGrant(prisma, runner, future);
    proxyExecute.mockClear();
    const result = await auditGithubEvidence(source!, false);
    expect(result).toEqual({
      id: grant!.id,
      profile: { product: "payment infrastructure", goal: undefined },
    });
    const base = "https://api.github.com/repos/" + repository;
    expect(
      proxyExecute.mock.calls.map(([r]) => [r.method, r.endpoint]),
    ).toEqual([
      ["GET", base],
      ["GET", base + "/readme"],
      ["GET", base],
    ]);
    proxyExecute.mockResolvedValueOnce({
      ...metadata,
      data: { ...metadata.data, id: 999 },
    });
    expect(await auditGithubEvidence(source!, false)).toBeNull();
    proxyExecute
      .mockResolvedValueOnce(metadata)
      .mockResolvedValueOnce({ status: 404 });
    expect(await auditGithubEvidence(source!, false)).toEqual(
      await auditGithubEvidence(source!, true),
    );
    await changeSeoGithub(actor, { revoke: grant!.id });
    expect(await auditGithubGrant(prisma, runner, future)).toBeNull();
  });
  it("refuses a new grant on a CMO project and allows revocation after closure", async () => {
    const { id: projectId } = await prisma.project.create({
      data: { workspaceId, name: "SEO" },
    });
    const actor = await audit(projectId);
    await changeSeoGithub(actor, { integrationId: shared, repository });
    const { grant } = await getSeoGithub(actor);
    await prisma.sokoBot.create({
      data: { workspaceId, projectId, versionId: CMO_SOKO_BOT_VERSION_IDS[0] },
    });
    const otherAudit = await audit(projectId);
    await expect(
      changeSeoGithub(otherAudit, { integrationId: shared, repository }),
    ).rejects.toMatchObject({ status: 409 });
    await prisma.project.update({
      where: { id: projectId },
      data: { closedAt: new Date() },
    });
    await changeSeoGithub(actor, { revoke: grant!.id });
    expect((await getSeoGithub(actor)).grant).toBeNull();
  });
  it("drops access on membership loss, account replacement and integration deletion", async () => {
    const actor = await audit();
    await changeSeoGithub(actor, { integrationId: shared, repository });
    const resolve = () =>
      auditGithubGrant(
        prisma,
        { ...actor, userId: teammate },
        new Date(Date.now() + 10000),
      );
    const where = { organizationId, userId };
    await prisma.member.deleteMany({ where });
    try {
      expect(await resolve()).toBeNull();
    } finally {
      await prisma.member.create({
        data: { ...where, role: "member", seatAssignedAt: new Date() },
      });
    }
    expect(await resolve()).not.toBeNull();
    await prisma.sokoBotIntegration.update({
      where: { id: shared },
      data: { composioAccountId: randomUUID() },
    });
    expect(await resolve()).toBeNull();
    await prisma.sokoBotIntegration.delete({ where: { id: shared } });
    expect((await getSeoGithub(actor)).grant).toBeNull();
  });
});
