/**
 * Real-Postgres proof for draft `scheduledAt` updates through
 * `SokoBotRuntimeService.executeTool` (`update_social_post` and
 * `update_social_posts`):
 * - Moving an unconnected X draft forward refuses before any write if any
 *   direct or transitive dependent quote is outside DRAFT / NEEDS_APPROVAL.
 * - Tainted turns still reject with SokoBotTaintedActionError.
 * - Moving a draft with only DRAFT / NEEDS_APPROVAL dependent quotes succeeds
 *   in place and reports every moved dependent quote's ID and new timestamp in
 *   the bulk `update_social_posts` result.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter @sokosumi/core exec vitest run \
 *       src/services/soko-bot-runtime/social-draft-reschedule.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), SOKO_BOT_ENABLED: true }),
    getBetterAuthPublicBaseUrl: () => null,
  };
});

// Scheduling on X asks the provider for the account's tier; keep the stored one.
vi.mock("@/services/x-subscription-tier.service", () => ({
  resolveXSubscriptionType: async (connection: {
    subscriptionType: string | null;
  }) => connection.subscriptionType,
}));

import prisma from "@/lib/db/prisma";
import {
  SokoBotTaintedActionError,
  WEB_TAINT_EVENT,
} from "@/lib/soko-bot/turn-loop";
import {
  createSocialPost,
  scheduleSocialPost,
  updateSocialPost,
} from "@/services/social-posts.service";
import {
  SokoBotRuntimeService,
  SokoBotRuntimeValidationError,
} from "@/services/soko-bot-runtime.service";
import { withFixtureSchemas } from "@/test/split-layout";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const seeded: { userId: string; workspaceId: string; botId: string }[] = [];

async function seed() {
  const suffix = randomUUID().slice(0, 8);
  const userId = `draft-move-user-${suffix}`;
  const sessionId = `draft-move-session-${suffix}`;
  const now = Date.now();

  await prisma.user.create({
    data: {
      id: userId,
      name: "Draft Move Owner",
      email: `draft-move-${suffix}@example.test`,
      emailVerified: true,
      createdAt: new Date(now),
      updatedAt: new Date(now),
    },
  });

  const { workspaceId, projectId, botId, turnId, connectionId } =
    await withFixtureSchemas(async (tx) => {
      const workspace = await tx.workspace.create({
        data: { userId },
        select: { id: true },
      });
      const project = await tx.project.create({
        data: { workspaceId: workspace.id, name: "Draft Move Project" },
        select: { id: true },
      });
      const bot = await tx.sokoBot.create({
        data: {
          userId,
          workspaceId: workspace.id,
        },
        select: { id: true },
      });
      const turn = await tx.sokoBotTurn.create({
        data: {
          sokoBotId: bot.id,
          workspaceId: workspace.id,
          requestedByUserId: userId,
          source: "CHAT",
          status: "RUNNING",
          versionId: "cmo-v25",
          network: "mainnet",
          eveSessionId: sessionId,
          clientTurnId: `draft-move:${suffix}`,
          userMessage: "Move the draft one day later",
          capabilityNames: [
            "get_social_post",
            "update_social_post",
            "update_social_posts",
          ],
          deadlineAt: new Date(now + 600_000),
          leaseExpiresAt: new Date(now + 600_000),
          contextSnapshot: {
            create: {
              generatedAt: new Date(now),
              schemaVersion: 1,
              hash: `draft-move-hash-${suffix}`,
              packet: { trigger: { askedBy: { kind: "OWNER" } } },
              byteSize: 2,
              tokenEstimate: 1,
              counts: {},
              omissions: [],
            },
          },
        },
        select: { id: true },
      });
      const connection = await tx.projectSocialConnection.create({
        data: {
          projectId: project.id,
          provider: "x",
          externalAccountId: `x-${suffix}`,
          externalHandle: "acme",
          composioConnectedAccountId: `ca-${suffix}`,
          status: "active",
          activeExternalAccountKey: `x:x-${suffix}`,
          connectorUserId: "sokosumi:user:owner",
          connectedAt: new Date(now),
        },
        select: { id: true },
      });
      return {
        workspaceId: workspace.id,
        projectId: project.id,
        botId: bot.id,
        turnId: turn.id,
        connectionId: connection.id,
      };
    });

  seeded.push({ userId, workspaceId, botId });

  return {
    userId,
    workspaceId,
    projectId,
    botId,
    turnId,
    sessionId,
    connectionId,
    scope: {
      projectId,
      workspaceId,
      userId,
      organizationId: null,
    },
  };
}

afterEach(async () => {
  while (seeded.length > 0) {
    const row = seeded.pop()!;
    await withFixtureSchemas(async (tx) => {
      await tx.socialPost.updateMany({
        where: { workspaceId: row.workspaceId },
        data: { quotedPostId: null },
      });
      await tx.socialPost.deleteMany({
        where: { workspaceId: row.workspaceId },
      });
      await tx.sokoBotRuntimeEvent.deleteMany({
        where: { turn: { sokoBotId: row.botId } },
      });
      await tx.sokoBotTurn.deleteMany({ where: { sokoBotId: row.botId } });
      await tx.sokoBot.deleteMany({ where: { id: row.botId } });
      await tx.projectSocialConnection.deleteMany({
        where: { project: { workspaceId: row.workspaceId } },
      });
      await tx.project.deleteMany({ where: { workspaceId: row.workspaceId } });
      await tx.workspace.deleteMany({ where: { id: row.workspaceId } });
      await tx.user.deleteMany({ where: { id: row.userId } });
    });
  }
});

async function createPlannedUnconnectedDraft(
  scope: Awaited<ReturnType<typeof seed>>["scope"],
  input: { text: string; scheduledAt: Date; quotedPostId?: string },
) {
  const created = await createSocialPost({
    ...scope,
    text: input.text,
    ...(input.quotedPostId ? { quotedPostId: input.quotedPostId } : {}),
  });
  expect(created.socialConnection).toBeNull();
  return updateSocialPost({
    ...scope,
    postId: created.id,
    revision: created.revision,
    scheduledAt: input.scheduledAt,
    timezone: "UTC",
  });
}

describe.skipIf(!enabled)(
  "draft scheduledAt updates with dependent X quotes (PG16)",
  () => {
    it("refuses moving an unconnected X draft when a dependent quote is SCHEDULED in single and bulk tools", async () => {
      const fx = await seed();
      const day1 = new Date(Date.now() + 2 * 86_400_000);
      const day1Plus1h = new Date(day1.getTime() + 3_600_000);
      const day2 = new Date(day1.getTime() + 86_400_000);

      // Unconnected X draft with a planned time, quoted by a SCHEDULED post 1h later.
      const draft = await createPlannedUnconnectedDraft(fx.scope, {
        text: "Launch draft on X",
        scheduledAt: day1,
      });
      expect(draft.status).toBe("DRAFT");
      expect(draft.socialConnection).toBeNull();

      const scheduledQuote = await createSocialPost({
        ...fx.scope,
        socialConnectionId: fx.connectionId,
        quotedPostId: draft.id,
        text: "Quoting the launch draft",
      });
      const queued = await scheduleSocialPost({
        ...fx.scope,
        postId: scheduledQuote.id,
        revision: scheduledQuote.revision,
        scheduledAt: day1Plus1h,
        timezone: "UTC",
      });
      expect(queued.status).toBe("SCHEDULED");

      const independentDraft = await createPlannedUnconnectedDraft(fx.scope, {
        text: "Independent X draft",
        scheduledAt: day1,
      });

      const runtime = new SokoBotRuntimeService();

      // Single update_social_post refuses before mutating either post.
      await expect(
        runtime.executeTool({
          sessionId: fx.sessionId,
          turnId: fx.turnId,
          capability: "update_social_post",
          toolCallId: `single-refuse-${randomUUID()}`,
          input: {
            projectId: fx.projectId,
            postId: draft.id,
            revision: draft.revision,
            scheduledAt: day2.toISOString(),
          },
        }),
      ).rejects.toBeInstanceOf(SokoBotRuntimeValidationError);

      const [draftAfterSingle, quoteAfterSingle] = await Promise.all([
        prisma.socialPost.findUniqueOrThrow({ where: { id: draft.id } }),
        prisma.socialPost.findUniqueOrThrow({ where: { id: queued.id } }),
      ]);
      expect(draftAfterSingle.scheduledAt?.toISOString()).toBe(
        day1.toISOString(),
      );
      expect(draftAfterSingle.revision).toBe(draft.revision);
      expect(draftAfterSingle.status).toBe("DRAFT");
      expect(quoteAfterSingle.scheduledAt?.toISOString()).toBe(
        day1Plus1h.toISOString(),
      );
      expect(quoteAfterSingle.revision).toBe(queued.revision);
      expect(quoteAfterSingle.status).toBe("SCHEDULED");

      // Bulk update_social_posts refuses the quoted draft while saving the independent draft.
      const bulk = await runtime.executeTool({
        sessionId: fx.sessionId,
        turnId: fx.turnId,
        capability: "update_social_posts",
        toolCallId: `bulk-refuse-${randomUUID()}`,
        input: {
          projectId: fx.projectId,
          posts: [
            {
              postId: draft.id,
              revision: draft.revision,
              scheduledAt: day2.toISOString(),
            },
            {
              postId: independentDraft.id,
              revision: independentDraft.revision,
              scheduledAt: day2.toISOString(),
            },
          ],
        },
      });

      expect(bulk).toEqual({
        saved: [
          {
            postId: independentDraft.id,
            revision: independentDraft.revision + 1,
            status: "DRAFT",
          },
        ],
        refused: [
          {
            postId: draft.id,
            problem: expect.stringContaining(queued.id),
          },
        ],
      });

      const [draftAfterBulk, quoteAfterBulk, independentAfterBulk] =
        await Promise.all([
          prisma.socialPost.findUniqueOrThrow({ where: { id: draft.id } }),
          prisma.socialPost.findUniqueOrThrow({ where: { id: queued.id } }),
          prisma.socialPost.findUniqueOrThrow({
            where: { id: independentDraft.id },
          }),
        ]);
      expect(draftAfterBulk.scheduledAt?.toISOString()).toBe(
        day1.toISOString(),
      );
      expect(draftAfterBulk.revision).toBe(draft.revision);
      expect(quoteAfterBulk.scheduledAt?.toISOString()).toBe(
        day1Plus1h.toISOString(),
      );
      expect(quoteAfterBulk.revision).toBe(queued.revision);
      expect(independentAfterBulk.scheduledAt?.toISOString()).toBe(
        day2.toISOString(),
      );
      expect(independentAfterBulk.status).toBe("DRAFT");
    });

    it("refuses before mutating intermediate drafts when a transitive quote is SCHEDULED and preserves taint errors", async () => {
      const fx = await seed();
      const day1 = new Date(Date.now() + 2 * 86_400_000);
      const day1Plus1h = new Date(day1.getTime() + 3_600_000);
      const day1Plus2h = new Date(day1.getTime() + 7_200_000);
      const day2 = new Date(day1.getTime() + 86_400_000);

      const rootDraft = await createPlannedUnconnectedDraft(fx.scope, {
        text: "Root X draft",
        scheduledAt: day1,
      });
      const middleDraft = await createPlannedUnconnectedDraft(fx.scope, {
        quotedPostId: rootDraft.id,
        text: "Middle draft quote",
        scheduledAt: day1Plus1h,
      });
      const leafQuote = await createSocialPost({
        ...fx.scope,
        socialConnectionId: fx.connectionId,
        quotedPostId: middleDraft.id,
        text: "Scheduled leaf quote",
      });
      const scheduledLeaf = await scheduleSocialPost({
        ...fx.scope,
        postId: leafQuote.id,
        revision: leafQuote.revision,
        scheduledAt: day1Plus2h,
        timezone: "UTC",
      });

      const runtime = new SokoBotRuntimeService();

      // Untainted refusal: zero rows mutated across root, middle draft, and leaf.
      await expect(
        runtime.executeTool({
          sessionId: fx.sessionId,
          turnId: fx.turnId,
          capability: "update_social_post",
          toolCallId: `chain-refuse-${randomUUID()}`,
          input: {
            projectId: fx.projectId,
            postId: rootDraft.id,
            revision: rootDraft.revision,
            scheduledAt: day2.toISOString(),
          },
        }),
      ).rejects.toThrow(scheduledLeaf.id);

      // Tainted turn rejects with SokoBotTaintedActionError instead of generic validation error.
      await prisma.sokoBotRuntimeEvent.create({
        data: {
          turnId: fx.turnId,
          sessionId: fx.sessionId,
          startIndex: 1,
          eventId: randomUUID(),
          type: WEB_TAINT_EVENT,
          data: { source: "web_search" },
          occurredAt: new Date(),
        },
      });
      await expect(
        runtime.executeTool({
          sessionId: fx.sessionId,
          turnId: fx.turnId,
          capability: "update_social_post",
          toolCallId: `tainted-chain-refuse-${randomUUID()}`,
          input: {
            projectId: fx.projectId,
            postId: rootDraft.id,
            revision: rootDraft.revision,
            scheduledAt: day2.toISOString(),
          },
        }),
      ).rejects.toBeInstanceOf(SokoBotTaintedActionError);

      const [rootAfter, middleAfter, leafAfter] = await Promise.all([
        prisma.socialPost.findUniqueOrThrow({ where: { id: rootDraft.id } }),
        prisma.socialPost.findUniqueOrThrow({ where: { id: middleDraft.id } }),
        prisma.socialPost.findUniqueOrThrow({
          where: { id: scheduledLeaf.id },
        }),
      ]);
      expect(rootAfter.scheduledAt?.toISOString()).toBe(day1.toISOString());
      expect(rootAfter.revision).toBe(rootDraft.revision);
      expect(middleAfter.scheduledAt?.toISOString()).toBe(
        day1Plus1h.toISOString(),
      );
      expect(middleAfter.revision).toBe(middleDraft.revision);
      expect(leafAfter.scheduledAt?.toISOString()).toBe(
        day1Plus2h.toISOString(),
      );
      expect(leafAfter.revision).toBe(scheduledLeaf.revision);
    });

    it("moves dependent DRAFT and NEEDS_APPROVAL quotes and reports their IDs and new times in update_social_posts", async () => {
      const fx = await seed();
      const day1 = new Date(Date.now() + 2 * 86_400_000);
      const day1Plus1h = new Date(day1.getTime() + 3_600_000);
      const day1Plus2h = new Date(day1.getTime() + 7_200_000);
      const day2 = new Date(day1.getTime() + 86_400_000);
      const day2Plus1h = new Date(day2.getTime() + 3_600_000);
      const day2Plus2h = new Date(day2.getTime() + 7_200_000);
      const day10 = new Date(day1.getTime() + 9 * 86_400_000);

      const rootDraft = await createPlannedUnconnectedDraft(fx.scope, {
        text: "Root X draft",
        scheduledAt: day1,
      });
      const directDraftQuote = await createPlannedUnconnectedDraft(fx.scope, {
        quotedPostId: rootDraft.id,
        text: "Direct draft quote",
        scheduledAt: day1Plus1h,
      });
      const chainedApprovalQuoteRaw = await createPlannedUnconnectedDraft(
        fx.scope,
        {
          quotedPostId: directDraftQuote.id,
          text: "Chained approval quote",
          scheduledAt: day1Plus2h,
        },
      );
      const chainedApprovalQuote = await updateSocialPost({
        ...fx.scope,
        agent: true,
        postId: chainedApprovalQuoteRaw.id,
        revision: chainedApprovalQuoteRaw.revision,
        text: "Chained approval quote revised",
      });
      expect(chainedApprovalQuote.status).toBe("NEEDS_APPROVAL");

      // A much later SCHEDULED quote does not need to move and must remain untouched.
      const laterScheduledRaw = await createSocialPost({
        ...fx.scope,
        socialConnectionId: fx.connectionId,
        quotedPostId: rootDraft.id,
        text: "Later scheduled quote",
      });
      const laterScheduled = await scheduleSocialPost({
        ...fx.scope,
        postId: laterScheduledRaw.id,
        revision: laterScheduledRaw.revision,
        scheduledAt: day10,
        timezone: "UTC",
      });

      const bulk = await new SokoBotRuntimeService().executeTool({
        sessionId: fx.sessionId,
        turnId: fx.turnId,
        capability: "update_social_posts",
        toolCallId: `bulk-draft-quotes-${randomUUID()}`,
        input: {
          projectId: fx.projectId,
          posts: [
            {
              postId: rootDraft.id,
              revision: rootDraft.revision,
              scheduledAt: day2.toISOString(),
            },
          ],
        },
      });

      expect(bulk).toEqual({
        saved: [
          {
            postId: rootDraft.id,
            revision: rootDraft.revision + 1,
            status: "DRAFT",
            movedQuotes: [
              {
                postId: directDraftQuote.id,
                scheduledAt: day2Plus1h.toISOString(),
              },
              {
                postId: chainedApprovalQuote.id,
                scheduledAt: day2Plus2h.toISOString(),
              },
            ],
          },
        ],
        refused: [],
      });

      const [rootAfter, directAfter, chainedAfter, laterAfter] =
        await Promise.all([
          prisma.socialPost.findUniqueOrThrow({ where: { id: rootDraft.id } }),
          prisma.socialPost.findUniqueOrThrow({
            where: { id: directDraftQuote.id },
          }),
          prisma.socialPost.findUniqueOrThrow({
            where: { id: chainedApprovalQuote.id },
          }),
          prisma.socialPost.findUniqueOrThrow({
            where: { id: laterScheduled.id },
          }),
        ]);
      expect(rootAfter.scheduledAt?.toISOString()).toBe(day2.toISOString());
      expect(rootAfter.status).toBe("DRAFT");
      expect(directAfter.scheduledAt?.toISOString()).toBe(
        day2Plus1h.toISOString(),
      );
      expect(directAfter.status).toBe("DRAFT");
      expect(directAfter.revision).toBe(directDraftQuote.revision + 1);
      expect(chainedAfter.scheduledAt?.toISOString()).toBe(
        day2Plus2h.toISOString(),
      );
      expect(chainedAfter.status).toBe("NEEDS_APPROVAL");
      expect(chainedAfter.revision).toBe(chainedApprovalQuote.revision + 1);
      expect(laterAfter.scheduledAt?.toISOString()).toBe(day10.toISOString());
      expect(laterAfter.status).toBe("SCHEDULED");
      expect(laterAfter.revision).toBe(laterScheduled.revision);
    });
  },
);
