/**
 * Real-Postgres proof of `cmo-review respace`: a crowded approved post moves
 * its time only (status, approval and scheduler stay), the move is kept as a
 * Project event with the admin, and posts held for review or written by a
 * person never move.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/cmo-post-respacing.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";

import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import { respaceCmoUpcomingPosts } from "@/services/cmo-post-respacing.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const seeded: {
  userId: string;
  organizationId: string;
  workspaceId: string;
}[] = [];

async function seedCusoProject() {
  const suffix = randomUUID().slice(0, 8);
  const userId = `respace-user-${suffix}`;
  const organizationId = `respace-org-${suffix}`;
  await prisma.user.create({
    data: {
      id: userId,
      name: "Respace",
      email: `${userId}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  await prisma.organization.create({
    data: {
      id: organizationId,
      name: "Respace Org",
      slug: organizationId,
      members: { create: { userId, role: "owner" } },
    },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId },
    select: { id: true },
  });
  seeded.push({ userId, organizationId, workspaceId: workspace.id });
  const project = await prisma.project.create({
    data: { workspaceId: workspace.id, name: "CMO.xyz · acme.com" },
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
    },
    select: { id: true },
  });
  return {
    userId,
    workspaceId: workspace.id,
    projectId: project.id,
    botId: bot.id,
  };
}

describe.skipIf(!enabled)("respaceCmoUpcomingPosts on Postgres", () => {
  afterEach(async () => {
    for (const { userId, organizationId, workspaceId } of seeded.splice(0)) {
      await prisma.socialPost.deleteMany({ where: { workspaceId } });
      await prisma.projectEvent.deleteMany({
        where: { project: { workspaceId } },
      });
      await prisma.sokoBot.deleteMany({ where: { workspaceId } });
      await prisma.project.deleteMany({ where: { workspaceId } });
      await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.user.deleteMany({ where: { id: userId } });
    }
  });

  it("moves a crowded approved post's time only and records the admin's move", async () => {
    const { userId, workspaceId, projectId, botId } = await seedCusoProject();
    const day = new Date(Date.now() + 2 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const approved = {
      status: "approved",
      reviewedAt: new Date().toISOString(),
      reviewerName: "Alexa",
      note: null,
    };
    const post = async (
      time: string,
      planning: Record<string, unknown> | null,
      status: "SCHEDULED" | "NEEDS_APPROVAL" = "SCHEDULED",
      provider = "x",
    ) =>
      prisma.socialPost.create({
        data: {
          workspaceId,
          projectId,
          creatorSokoBotId: botId,
          scheduledByUserId: userId,
          provider,
          status,
          text: `Post at ${time}.`,
          timezone: "UTC",
          scheduledAt: new Date(`${day}T${time}:00.000Z`),
          ...(planning ? { planning: jsonInput(planning) } : {}),
        },
        select: { id: true, revision: true },
      });
    const held = await post(
      "09:04",
      { id: "m-1", humanReview: { ...approved, status: "regenerating" } },
      "NEEDS_APPROVAL",
    );
    const owners = await post("09:20", null, "SCHEDULED", "linkedin");
    const crowded = await post("09:34", { id: "m-2", humanReview: approved });

    const plan = await respaceCmoUpcomingPosts({
      projectId,
      apply: false,
      actorUserId: userId,
    });
    expect(plan.moves.map((move) => move.id)).toEqual([crowded.id]);
    expect(await prisma.projectEvent.count({ where: { projectId } })).toBe(0);

    const result = await respaceCmoUpcomingPosts({
      projectId,
      apply: true,
      actorUserId: userId,
    });
    expect(result.moves).toEqual([
      expect.objectContaining({ id: crowded.id, applied: true, error: null }),
    ]);
    const moved = await prisma.socialPost.findUniqueOrThrow({
      where: { id: crowded.id },
    });
    expect(moved).toMatchObject({
      status: "SCHEDULED",
      scheduledByUserId: userId,
      revision: crowded.revision + 1,
      scheduledAt: result.moves[0]!.to,
    });
    expect(
      (moved.planning as { humanReview: { status: string } }).humanReview
        .status,
    ).toBe("approved");
    expect(
      result.moves[0]!.to.getTime() -
        new Date(`${day}T09:04:00.000Z`).getTime(),
    ).toBeGreaterThanOrEqual(3 * 3_600_000);

    for (const still of [held, owners])
      expect(
        await prisma.socialPost.findUniqueOrThrow({
          where: { id: still.id },
          select: { revision: true },
        }),
      ).toEqual({ revision: still.revision });

    const events = await prisma.projectEvent.findMany({ where: { projectId } });
    expect(events).toEqual([
      expect.objectContaining({
        kind: "POST_RESCHEDULED",
        actorUserId: userId,
        reason: result.moves[0]!.reason,
        payload: expect.objectContaining({ postId: crowded.id }),
      }),
    ]);
  });
});
