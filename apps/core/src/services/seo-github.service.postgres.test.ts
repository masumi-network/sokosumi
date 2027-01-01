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
import { githubBinding } from "./cmo-spot-check-sources";
import {
  auditGithubEvidence,
  auditGithubGrant,
  changeSeoGithub,
  getSeoGithub,
} from "./seo-github.service";
import { githubBotAccess, githubToolPolicy } from "./soko-bot-github.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");
const proxyExecute = vi.hoisted(() => vi.fn());
const accountsWithApp = vi.hoisted(() => new Set<string>());
vi.mock("@/config/env", async (original) => {
  const env = await original<typeof import("@/config/env")>();
  return {
    ...env,
    getEnv: () => ({
      ...env.getEnv(),
      GITHUB_READ_ONLY_APP_SLUG: "reader",
      COMPOSIO_GITHUB_READ_ONLY_AUTH_CONFIG_ID: "ac_read",
    }),
  };
});
vi.mock("@/clients/composio.client", async (original) => ({
  ...(await original<typeof import("@/clients/composio.client")>()),
  getComposio: async () => ({
    tools: { proxyExecute },
    connectedAccounts: {
      get: async (id: string) => ({
        id,
        status: "ACTIVE",
        isDisabled: false,
        toolkit: { slug: "github" },
        authConfig: {
          id: accountsWithApp.has(id) ? "ac_read" : "managed",
          isComposioManaged: !accountsWithApp.has(id),
          isDisabled: false,
        },
      }),
    },
  }),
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
  const sharedAccountId = randomUUID();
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
      const accountId = id === shared ? sharedAccountId : randomUUID();
      await prisma.sokoBotIntegration.create({
        data: {
          id,
          sokoBotId: bot.id,
          connectorUserId: id === personal ? null : (owner ?? userId),
          composioAccountId: accountId,
          provider: "github",
          status: "ACTIVE",
        },
      });
    }
  });
  beforeEach(() => {
    accountsWithApp.add(sharedAccountId);
    proxyExecute.mockImplementation(async ({ endpoint }) =>
      endpoint.endsWith("/readme") ? readme : metadata,
    );
  });
  afterAll(async () => {
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    await prisma.user.deleteMany({ where: { id: { in: [teammate, userId] } } });
    await prisma.$disconnect();
  });
  it("accepts legacy personal OAuth but refuses shared managed accounts, teammates and arbitrary paths", async () => {
    const actor = await audit();
    const { accounts } = await getSeoGithub(actor);
    expect(accounts.map((a) => a.id).sort()).toEqual([personal, shared].sort());
    accountsWithApp.delete(sharedAccountId);
    expect((await getSeoGithub(actor)).accounts.map((a) => a.id)).toEqual([
      personal,
    ]);
    const readAccount = (id: string) =>
      prisma.sokoBotIntegration.findUniqueOrThrow({
        where: { id },
        include: { sokoBot: true },
      });
    const mine = await readAccount(personal);
    const team = await readAccount(shared);
    expect(await githubBotAccess(team)).toBe("reconnect");
    expect(await githubBotAccess(mine)).toBe("managed_read_only");
    const policy = await githubToolPolicy(
      mine.composioAccountId,
      mine.sokoBotId,
    );
    expect(policy.allows("GITHUB_GET_A_REPOSITORY")).toBe(true);
    expect(policy.allows("GITHUB_CREATE_AN_ISSUE")).toBe(false);
    await expect(
      githubToolPolicy(mine.composioAccountId, team.sokoBotId),
    ).rejects.toThrow(/personal assistant/);
    const binding = await githubBinding(workspaceId, userId);
    expect(binding).toBeTruthy();
    expect(await githubBinding(workspaceId, teammate)).not.toBe(binding);
    await expect(
      changeSeoGithub(actor, { integrationId: shared, repository }),
    ).rejects.toMatchObject({ status: 422 });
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
  it("lets teammates run future audits and see the shared repository without using the account directly", async () => {
    const actor = await audit();
    const runner = { ...actor, userId: teammate };
    await changeSeoGithub(actor, { integrationId: personal, repository });
    const { grant } = await getSeoGithub(runner);
    expect(grant).toMatchObject({
      repository,
      shared: true,
      available: true,
      canRevoke: false,
    });
    proxyExecute.mockResolvedValueOnce({ status: 404 });
    expect((await getSeoGithub(runner)).grant).toMatchObject({
      repository,
      shared: true,
      available: false,
    });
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
