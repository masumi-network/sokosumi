/**
 * Real-Postgres proof of the Alexa review queue: Cuso's unmade drafts, more
 * of them than any scan reads, never hide a scheduled or waiting post dated
 * after them, and a post Alexa approved or one already past leaves the queue.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/cmo-admin-review.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@sokosumi/database";
import { afterEach, describe, expect, it } from "vitest";

import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import { listAdminCmoReviewQueue } from "@/services/cmo-admin-review.service";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const DAY = 86_400_000;
const seeded: {
  userId: string;
  organizationId: string;
  workspaceId: string;
}[] = [];

async function seedCusoProject() {
  const suffix = randomUUID().slice(0, 8);
  const userId = `cmo-review-user-${suffix}`;
  const organizationId = `cmo-review-org-${suffix}`;
  await prisma.user.create({
    data: {
      id: userId,
      name: "CMO Review",
      email: `${userId}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  await prisma.organization.create({
    data: {
      id: organizationId,
      name: "CMO Review Org",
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
    data: { workspaceId: workspace.id, name: "Acme Labs" },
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
  return { workspaceId: workspace.id, projectId: project.id, botId: bot.id };
}

describe.skipIf(!enabled)("listAdminCmoReviewQueue on Postgres", () => {
  afterEach(async () => {
    for (const { userId, organizationId, workspaceId } of seeded.splice(0)) {
      await prisma.socialPost.deleteMany({ where: { workspaceId } });
      await prisma.sokoBot.deleteMany({ where: { workspaceId } });
      await prisma.project.deleteMany({ where: { workspaceId } });
      await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      await prisma.organization.deleteMany({ where: { id: organizationId } });
      await prisma.user.deleteMany({ where: { id: userId } });
    }
  });

  it("lists every scheduled and waiting post ahead of more unmade drafts than the scan reads", async () => {
    const { workspaceId, projectId, botId } = await seedCusoProject();
    const now = new Date();
    const at = (days: number) => new Date(now.getTime() + days * DAY);
    const base = {
      workspaceId,
      projectId,
      creatorSokoBotId: botId,
      provider: "linkedin",
    };

    await prisma.socialPost.createMany({
      data: Array.from({ length: 2100 }, (_, index) => ({
        ...base,
        status: "DRAFT" as const,
        text: `Brief ${index}`,
        scheduledAt: at(1),
        planning: jsonInput({
          id: `draft-${index}`,
          title: `Draft ${index}`,
          brief: `Brief ${index}`,
          format: "post",
        }),
      })),
    });
    const ready = async (
      status: "SCHEDULED" | "NEEDS_APPROVAL",
      days: number,
      planning: Record<string, unknown> = {},
    ) =>
      (
        await prisma.socialPost.create({
          data: {
            ...base,
            status,
            text: `Written post in ${days} days.`,
            scheduledAt: at(days),
            planning: jsonInput({
              title: "Ready",
              format: "post",
              ...planning,
            }),
          },
          select: { id: true },
        })
      ).id;
    const scheduled = await ready("SCHEDULED", 10);
    const waiting = await ready("NEEDS_APPROVAL", 12);
    const unplanned = (
      await prisma.socialPost.create({
        data: {
          ...base,
          status: "SCHEDULED",
          text: "Written without a plan.",
          scheduledAt: at(14),
        },
        select: { id: true },
      })
    ).id;
    // Every empty shape of the review stays in the queue.
    const post = async (days: number, planning: Prisma.InputJsonValue) =>
      (
        await prisma.socialPost.create({
          data: {
            ...base,
            status: "SCHEDULED",
            text: "Written.",
            scheduledAt: at(days),
            planning,
          },
          select: { id: true },
        })
      ).id;
    const emptyReviews = [
      await post(15, Prisma.JsonNull as never),
      await post(16, { humanReview: null }),
      await post(17, { humanReview: { status: null } }),
    ];
    await ready("SCHEDULED", 11, {
      humanReview: {
        status: "approved",
        reviewerName: "Alexa",
        reviewedAt: now.toISOString(),
        note: null,
      },
    });
    await ready("SCHEDULED", -1);

    const first = await listAdminCmoReviewQueue({ projectId, limit: 2 }, now);
    expect(first.items.map((item) => item.id)).toEqual([scheduled, waiting]);
    expect(first.projects).toContainEqual(
      expect.objectContaining({ projectId, pendingCount: 6 }),
    );
    expect(first.nextCursor).toBe(waiting);

    const second = await listAdminCmoReviewQueue(
      { projectId, limit: 2, cursor: first.nextCursor ?? undefined },
      now,
    );
    expect(second.items.map((item) => item.id)).toEqual([
      unplanned,
      emptyReviews[0],
    ]);
    const third = await listAdminCmoReviewQueue(
      { projectId, limit: 2, cursor: second.nextCursor ?? undefined },
      now,
    );
    expect(third.items.map((item) => item.id)).toEqual(emptyReviews.slice(1));
    expect(third.nextCursor).toBeNull();
  }, 30_000);
});
