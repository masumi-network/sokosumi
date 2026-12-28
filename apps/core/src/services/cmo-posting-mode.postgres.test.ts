/**
 * Real-Postgres proof of posting by hand: the owner's choice on the Project,
 * a post he marks as posted (with its link) and takes back, the posts Cuso
 * sends refused, and one morning email a day.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/cmo-posting-mode.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import type { SocialPostStatus } from "@sokosumi/database";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ kick: vi.fn(), send: vi.fn() }));
vi.mock("@/services/cmo-production.service", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  kickCmoProduction: mocks.kick,
}));
vi.mock("@/clients/email.client", () => ({ sendEmail: mocks.send }));

import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import { emailCmoPostsForToday } from "@/services/cmo-post-today-email.service";
import {
  CMO_ALREADY_POSTED_QUESTION,
  cmoPostingMode,
  cmoPostsByHandPaused,
  endCmoPostsByHand,
  setCmoPostingMode,
  setCmoPostPosted,
} from "@/services/cmo-posting-mode.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const seeded: {
  userIds: string[];
  organizationId: string;
  workspaceId: string;
}[] = [];

async function seedCusoProject() {
  const suffix = randomUUID().slice(0, 8);
  const userId = `by-hand-owner-${suffix}`;
  const memberId = `by-hand-member-${suffix}`;
  const organizationId = `by-hand-org-${suffix}`;
  for (const id of [userId, memberId]) {
    await prisma.user.create({
      data: {
        id,
        name: "By Hand",
        email: `${id}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
  }
  await prisma.organization.create({
    data: {
      id: organizationId,
      name: "By Hand Org",
      slug: organizationId,
      members: {
        create: [
          { userId, role: "owner" },
          { userId: memberId, role: "member" },
        ],
      },
    },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId },
    select: { id: true },
  });
  seeded.push({
    userIds: [userId, memberId],
    organizationId,
    workspaceId: workspace.id,
  });
  const project = await prisma.project.create({
    data: {
      workspaceId: workspace.id,
      name: "CMO.xyz · acme.com",
      websiteUrl: "https://acme.com",
    },
    select: { id: true },
  });
  const bot = await prisma.sokoBot.create({
    data: {
      workspaceId: workspace.id,
      projectId: project.id,
      userId: null,
      createdByUserId: userId,
      versionId: "cmo-v22",
      name: "Cuso",
      sharedRoomId: null,
      ingestTimezone: "UTC",
    },
    select: { id: true },
  });
  const post = (status: SocialPostStatus, scheduledAt: Date) =>
    prisma.socialPost.create({
      data: {
        workspaceId: workspace.id,
        projectId: project.id,
        creatorSokoBotId: bot.id,
        provider: "instagram",
        status,
        text: "Behind the bar at 6.",
        timezone: "UTC",
        scheduledAt,
        planning: jsonInput({
          id: `entry-${randomUUID().slice(0, 6)}`,
          title: "Behind the bar",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
  const connect = () =>
    prisma.projectSocialConnection.create({
      data: {
        projectId: project.id,
        provider: "instagram",
        externalAccountId: `ig-${suffix}`,
        composioConnectedAccountId: `ca-${suffix}`,
        connectorUserId: userId,
        status: "active",
        activeExternalAccountKey: `instagram:ig-${suffix}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
  return {
    userId,
    memberId,
    workspaceId: workspace.id,
    projectId: project.id,
    botId: bot.id,
    post,
    connect,
  };
}

describe.skipIf(!enabled)("posting by hand on Postgres", () => {
  afterEach(async () => {
    mocks.kick.mockReset();
    mocks.send.mockReset();
    for (const { userIds, organizationId, workspaceId } of seeded.splice(0)) {
      await prisma.socialPost.deleteMany({ where: { workspaceId } });
      await prisma.sokoBot.deleteMany({ where: { workspaceId } });
      await prisma.project.deleteMany({ where: { workspaceId } });
      await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      await prisma.member.deleteMany({ where: { organizationId } });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
  });

  it("keeps the owner's choice, its first day, and hands it back", async () => {
    const { userId, memberId, projectId } = await seedCusoProject();
    const since = async () =>
      (
        await prisma.project.findUniqueOrThrow({
          where: { id: projectId },
          select: { cmoPostsByHandSince: true },
        })
      ).cmoPostsByHandSince;

    await expect(
      setCmoPostingMode({ userId: memberId, projectId, mode: "self" }),
    ).rejects.toThrow("Only an owner or admin");
    await setCmoPostingMode({ userId, projectId, mode: "self" });
    const first = await since();
    expect(first).toBeInstanceOf(Date);
    expect(mocks.kick).toHaveBeenCalledTimes(1);
    await setCmoPostingMode({ userId, projectId, mode: "self" });
    expect(await since()).toEqual(first);
    await setCmoPostingMode({ userId, projectId, mode: "cuso" });
    expect(await since()).toBeNull();
  });

  it("marks a post posted with its link, then takes it back", async () => {
    const { userId, projectId, post } = await seedCusoProject();
    const { id: postId } = await post("DRAFT", new Date());
    const read = () =>
      prisma.socialPost.findUniqueOrThrow({
        where: { id: postId },
        select: {
          status: true,
          publishedAt: true,
          publishedUrl: true,
          planning: true,
          revision: true,
        },
      });

    await expect(
      setCmoPostPosted({
        userId,
        projectId,
        postId,
        posted: true,
        url: "https://x.com/acme/status/1",
      }),
    ).rejects.toThrow("Paste the link of the post itself");
    expect((await read()).status).toBe("DRAFT");

    await setCmoPostPosted({ userId, projectId, postId, posted: true });
    let row = await read();
    expect(row).toMatchObject({ status: "PUBLISHED", publishedUrl: null });
    expect(row.publishedAt).toBeInstanceOf(Date);
    expect(row.planning).toMatchObject({ postedBy: "owner" });

    await setCmoPostPosted({
      userId,
      projectId,
      postId,
      posted: true,
      url: "https://www.instagram.com/p/abc/",
    });
    expect((await read()).publishedUrl).toBe(
      "https://www.instagram.com/p/abc/",
    );

    await setCmoPostPosted({ userId, projectId, postId, posted: false });
    row = await read();
    expect(row).toMatchObject({
      status: "DRAFT",
      publishedAt: null,
      publishedUrl: null,
    });
    expect(row.planning).not.toHaveProperty("postedBy");
    expect(row.planning).toMatchObject({ title: "Behind the bar" });
  });

  it("refuses a post Cuso sends", async () => {
    const { userId, projectId, post } = await seedCusoProject();
    const { id: postId } = await post(
      "SCHEDULED",
      new Date(Date.now() + 3_600_000),
    );
    await expect(
      setCmoPostPosted({ userId, projectId, postId, posted: true }),
    ).rejects.toThrow("Cuso posts this one");
    await expect(
      setCmoPostPosted({ userId, projectId, postId, posted: false }),
    ).rejects.toThrow("not marked as posted");
  });

  it("puts a post back where it waited on undo", async () => {
    const { userId, projectId, post } = await seedCusoProject();
    const { id: postId } = await post("NEEDS_APPROVAL", new Date());
    await setCmoPostPosted({ userId, projectId, postId, posted: true });
    await setCmoPostPosted({ userId, projectId, postId, posted: false });
    const row = await prisma.socialPost.findUniqueOrThrow({
      where: { id: postId },
      select: { status: true, planning: true },
    });
    expect(row.status).toBe("NEEDS_APPROVAL");
    expect(row.planning).not.toHaveProperty("postedFrom");
  });

  it("emails today's posts once a day, in the morning, with a way out", async () => {
    const { userId, projectId, workspaceId, botId, post } =
      await seedCusoProject();
    const now = new Date();
    now.setUTCHours(9, 0, 0, 0);
    const cuso = {
      projectId,
      workspaceId,
      sokoBotId: botId,
      businessName: "acme.com",
      postsByHandSince: new Date(now.getTime() - 86_400_000),
    };
    await prisma.project.update({
      where: { id: projectId },
      data: { cmoPostsByHandSince: cuso.postsByHandSince },
    });

    expect(await emailCmoPostsForToday(cuso, now)).toBe(false);
    await post("DRAFT", new Date(now.getTime() + 2 * 3_600_000));
    const late = new Date(now);
    late.setUTCHours(10, 0, 0, 0);
    expect(await emailCmoPostsForToday(cuso, late)).toBe(false);
    await prisma.user.update({
      where: { id: userId },
      data: { cmoRecoveryEmailsOptIn: false },
    });
    expect(await emailCmoPostsForToday(cuso, now)).toBe(false);
    await prisma.user.update({
      where: { id: userId },
      data: { cmoRecoveryEmailsOptIn: true },
    });
    expect(mocks.send).not.toHaveBeenCalled();

    expect(await emailCmoPostsForToday(cuso, now)).toBe(true);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    const sent = mocks.send.mock.calls[0]?.[0];
    expect(sent).toMatchObject({
      tag: "cmo-post-today",
      subject: "acme.com: 1 post to share today",
      headers: { "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    });
    expect(sent.headers["List-Unsubscribe"]).toMatch(
      /^<.*\/v1\/public\/cmo-recovery-emails\/unsubscribe\?token=/,
    );
    expect(sent.html).toContain("about=posts");
    expect(await emailCmoPostsForToday(cuso, now)).toBe(false);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it("keeps the choice when a sign-in expires, either way", async () => {
    const { projectId, connect } = await seedCusoProject();
    const { id } = await connect();
    await prisma.projectSocialConnection.update({
      where: { id },
      data: { status: "reauthorization_required" },
    });
    const since = async () =>
      (
        await prisma.project.findUniqueOrThrow({
          where: { id: projectId },
          select: { cmoPostsByHandSince: true },
        })
      ).cmoPostsByHandSince;
    expect(cmoPostingMode(await since())).toBe("cuso");

    const chosen = new Date();
    await prisma.project.update({
      where: { id: projectId },
      data: { cmoPostsByHandSince: chosen },
    });
    await prisma.projectSocialConnection.update({
      where: { id },
      data: { status: "reauthorization_required" },
    });
    expect(cmoPostingMode(await since())).toBe("self");
  });

  it("refuses posting by hand while an account is connected", async () => {
    const { userId, projectId, connect } = await seedCusoProject();
    await connect();
    await expect(
      setCmoPostingMode({ userId, projectId, mode: "self" }),
    ).rejects.toThrow("An account is connected");
  });

  it("on connect, asks about today's unmarked posts, misses earlier days, and schedules later days as usual", async () => {
    const { projectId, post } = await seedCusoProject();
    const now = new Date();
    now.setUTCHours(12, 0, 0, 0);
    await prisma.project.update({
      where: { id: projectId },
      data: { cmoPostsByHandSince: new Date(now.getTime() - 86_400_000) },
    });
    const earlier = await post("DRAFT", new Date(now.getTime() - 3_600_000));
    const later = await post("DRAFT", new Date(now.getTime() + 3_600_000));
    const tomorrow = await post("DRAFT", new Date(now.getTime() + 86_400_000));
    const yesterday = await post("DRAFT", new Date(now.getTime() - 86_400_000));

    await prisma.$transaction((tx) => endCmoPostsByHand(tx, projectId, now));

    const rows = await prisma.socialPost.findMany({
      where: { projectId },
      select: { id: true, status: true, needsAttentionReason: true },
    });
    const of = (id: string) => rows.find((row) => row.id === id);
    for (const today of [earlier, later])
      expect(of(today.id)).toMatchObject({
        status: "NEEDS_APPROVAL",
        needsAttentionReason: CMO_ALREADY_POSTED_QUESTION,
      });
    expect(of(tomorrow.id)).toMatchObject({
      status: "DRAFT",
      needsAttentionReason: null,
    });
    expect(of(yesterday.id)).toMatchObject({
      status: "MISSED",
      needsAttentionReason: null,
    });
    const project = await prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { cmoPostsByHandSince: true },
    });
    expect(project.cmoPostsByHandSince).toBeNull();

    await prisma.$transaction((tx) => endCmoPostsByHand(tx, projectId, now));
    expect(
      await prisma.socialPost.count({
        where: { projectId, status: "NEEDS_APPROVAL" },
      }),
    ).toBe(2);
  });

  it("pauses new posts after a quiet week, and resumes", async () => {
    const { userId, projectId, post } = await seedCusoProject();
    const now = new Date();
    const weekAgo = new Date(now.getTime() - 8 * 86_400_000);
    const since = async () =>
      (
        await prisma.project.findUniqueOrThrow({
          where: { id: projectId },
          select: { cmoPostsByHandSince: true },
        })
      ).cmoPostsByHandSince;
    await prisma.project.update({
      where: { id: projectId },
      data: { cmoPostsByHandSince: weekAgo },
    });

    expect(
      await cmoPostsByHandPaused(
        projectId,
        new Date(now.getTime() - 86_400_000),
        now,
      ),
    ).toBe(false);
    expect(await cmoPostsByHandPaused(projectId, weekAgo, now)).toBe(true);

    await setCmoPostingMode({ userId, projectId, mode: "self" });
    const resumed = await since();
    expect(resumed?.getTime()).toBeGreaterThan(weekAgo.getTime());
    expect(await cmoPostsByHandPaused(projectId, resumed, new Date())).toBe(
      false,
    );
    expect(mocks.kick).toHaveBeenCalledTimes(1);

    await prisma.project.update({
      where: { id: projectId },
      data: { cmoPostsByHandSince: weekAgo },
    });
    const { id: postId } = await post("DRAFT", new Date());
    await setCmoPostPosted({ userId, projectId, postId, posted: true });
    expect(await cmoPostsByHandPaused(projectId, weekAgo, new Date())).toBe(
      false,
    );
    await setCmoPostingMode({ userId, projectId, mode: "self" });
    expect(await since()).toEqual(weekAgo);
  });
});
