/**
 * Real-Postgres proof of posting by hand: the owner's choice on the Project,
 * a post he marks as posted (with its link) and takes back, the posts Cuso
 * sends refused, and one morning email a day.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/cmo-posting-mode.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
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
  const post = (status: "DRAFT" | "SCHEDULED", scheduledAt: Date) =>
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
  return {
    userId,
    memberId,
    workspaceId: workspace.id,
    projectId: project.id,
    botId: bot.id,
    post,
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

  it("emails today's posts once a day, and not once an account is connected", async () => {
    const { projectId, workspaceId, botId, post } = await seedCusoProject();
    const now = new Date();
    now.setUTCHours(9, 0, 0, 0);
    await post("DRAFT", new Date(now.getTime() + 2 * 3_600_000));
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

    expect(await emailCmoPostsForToday(cuso, new Set(["x"]), now)).toBe(false);
    expect(await emailCmoPostsForToday(cuso, new Set(), now)).toBe(true);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send.mock.calls[0]?.[0]).toMatchObject({
      tag: "cmo-post-today",
      subject: "acme.com: 1 post to share today",
    });
    expect(await emailCmoPostsForToday(cuso, new Set(), now)).toBe(false);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });
});
