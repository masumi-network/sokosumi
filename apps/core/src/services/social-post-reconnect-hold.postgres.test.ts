/**
 * Real-Postgres proof that a due post on a signed-out account waits for the
 * reconnect: the publisher never claims it, it stays scheduled with no
 * attempt spent, and it gets the owner's reason.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/social-post-reconnect-hold.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

const publishMock = vi.hoisted(() => vi.fn());
vi.mock("@/clients/social-post-providers", async (original) => ({
  ...(await original<typeof import("@/clients/social-post-providers")>()),
  publishSocialPostToProvider: publishMock,
}));

import prisma from "@/lib/db/prisma";
import {
  markHeldSocialPosts,
  publishDueSocialPosts,
} from "@/services/social-post-publisher.service";
import { withFixtureSchemas } from "@/test/split-layout";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const seeded: { userId: string; organizationId: string }[] = [];

async function seedDuePost(connectionStatus: string) {
  const suffix = randomUUID().slice(0, 8);
  const userId = `hold-user-${suffix}`;
  const organizationId = `hold-org-${suffix}`;
  await prisma.user.create({
    data: {
      id: userId,
      name: "Hold",
      email: `hold-${suffix}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  seeded.push({ userId, organizationId });
  const { workspaceId, projectId } = await withFixtureSchemas(async (tx) => {
    await tx.organization.create({
      data: {
        id: organizationId,
        name: "Hold Org",
        slug: organizationId,
        members: { create: { userId, role: "owner" } },
      },
    });
    const workspace = await tx.workspace.create({
      data: { organizationId },
      select: { id: true },
    });
    const project = await tx.project.create({
      data: { workspaceId: workspace.id, name: "Reconnect hold" },
      select: { id: true },
    });
    return { workspaceId: workspace.id, projectId: project.id };
  });
  const connection = await prisma.projectSocialConnection.create({
    data: {
      projectId,
      provider: "youtube",
      externalAccountId: `UC-${suffix}`,
      externalHandle: "@acme",
      composioConnectedAccountId: `ca-${suffix}`,
      status: connectionStatus,
      activeExternalAccountKey:
        connectionStatus === "disconnected" ? null : `youtube:UC-${suffix}`,
      connectorUserId: "sokosumi:user:owner",
      connectedAt: new Date(),
    },
    select: { id: true },
  });
  return prisma.socialPost.create({
    data: {
      projectId,
      workspaceId,
      socialConnectionId: connection.id,
      provider: "youtube",
      text: "A due Short",
      status: "SCHEDULED",
      scheduledAt: new Date(Date.now() - 60_000),
      creatorUserId: userId,
    },
    select: { id: true },
  });
}

afterEach(async () => {
  if (!enabled) return;
  for (const row of seeded.splice(0)) {
    const workspaces = await prisma.workspace.findMany({
      where: { organizationId: row.organizationId },
      select: { id: true },
    });
    const ids = workspaces.map((workspace) => workspace.id);
    await prisma.socialPostPublishAttempt.deleteMany({
      where: { socialPost: { workspaceId: { in: ids } } },
    });
    await prisma.socialPost.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.projectSocialConnection.deleteMany({
      where: { project: { workspaceId: { in: ids } } },
    });
    await withFixtureSchemas(async (tx) => {
      await tx.project.deleteMany({ where: { workspaceId: { in: ids } } });
      await tx.workspace.deleteMany({ where: { id: { in: ids } } });
      await tx.organization.deleteMany({ where: { id: row.organizationId } });
    });
    await prisma.user.deleteMany({ where: { id: row.userId } });
  }
});

describe.runIf(enabled)("a due post on a signed-out account", () => {
  it.each(["reauthorization_required", "disconnected"])(
    "waits for the reconnect when the connection is %s",
    async (status) => {
      const post = await seedDuePost(status);

      await publishDueSocialPosts({
        shouldContinue: () => true,
        abortSignal: new AbortController().signal,
        deadlineMs: Date.now() + 60_000,
      });
      await markHeldSocialPosts([]);

      expect(publishMock).not.toHaveBeenCalled();
      expect(
        await prisma.socialPost.findUnique({
          where: { id: post.id },
          select: { status: true, attemptCount: true, lastError: true },
        }),
      ).toEqual({
        status: "SCHEDULED",
        attemptCount: 0,
        lastError: "Social connection needs reconnecting",
      });
      expect(
        await prisma.socialPostPublishAttempt.count({
          where: { socialPostId: post.id },
        }),
      ).toBe(0);
    },
  );
});
