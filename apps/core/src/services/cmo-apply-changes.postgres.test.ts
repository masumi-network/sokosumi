/**
 * Real-Postgres proof of an owner's chat change reaching the running month
 * (cmo-v28-apply, design v5): Core moves, rewrites, cancels and adds the
 * upcoming posts through the apply log and approves the new version; posts
 * the change does not touch, and posts already out, stay as they were. A
 * teammate's change applies nothing.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/cmo-apply-changes.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@sokosumi/database";
import {
  type CmoCalendarEntry,
  marketingStrategyPlanSchema,
} from "@sokosumi/soko-bot";
import { afterEach, describe, expect, it, vi } from "vitest";

// Scheduling on X asks the provider for the account's tier; keep the stored one.
vi.mock("@/services/x-subscription-tier.service", () => ({
  resolveXSubscriptionType: async (connection: {
    subscriptionType: string | null;
  }) => connection.subscriptionType,
}));

import {
  placeholderText,
  planningMetaOf,
  postWritten,
} from "@/helpers/cmo-post-plan";
import { jsonInput } from "@/helpers/prisma-json";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  persistedToolResult,
  TOOL_RESULT_MAX_BYTES,
} from "@/lib/soko-bot/persisted-value";
import { RuntimeEventLog, runtimeEvent } from "@/lib/soko-bot/turn-loop";
import { BACKGROUND_RUN_CLIENT_TURN_PREFIX } from "@/lib/soko-bot/turn-model";
import {
  applyCmoChange,
  loadTurnSourceExcerpts,
  ownerChatApproves,
  ownerChatAuthorizesCandidate,
  recoverStaleCmoApplies,
  summarizeCandidateChanges,
} from "@/services/cmo-apply-changes.service";
import {
  beginCmoChangeApply,
  CMO_APPLY_STALE_MS,
  cmoApplyLogOf,
  recordCmoApplyOp,
  runCmoApplyUndoStep,
  setCmoApplyState,
} from "@/services/cmo-change-apply.service";
import { CmoConflictError, findCusoForBot } from "@/services/cmo-cuso.service";
import {
  cmoWriterPieces,
  readCmoProduction,
} from "@/services/cmo-production.service";
import { saveCmoStrategy } from "@/services/cmo-strategy.service";
import {
  answerMarketingStrategyQuestion,
  approveMarketingStrategy,
  cmoStrategyStepTurnId,
  listMarketingStrategyPosts,
  planMarketingStrategyPosts,
} from "@/services/marketing-strategy.service";
import {
  cancelSocialPost,
  createPlannedSocialPost,
  planSocialPost,
  scheduleSocialPost,
  updateSocialPost,
} from "@/services/social-posts.service";
import { readChat } from "@/services/soko-bot-runtime/chat-rooms";
import {
  CMO_PRODUCTION_SNAPSHOT_EVENT,
  saveCmoRecord,
} from "@/services/soko-bot-runtime/cmo";
import {
  CMO_CALENDAR_RESPONSE_CAP_BYTES,
  CMO_READ_CAP_BYTES,
} from "@/services/soko-bot-runtime/cmo-calendar-pagination";
import { executeCmoRead } from "@/services/soko-bot-runtime/cmo-reads";
import {
  buildCmoStrategyChangeBrief,
  cmoChangeCalendar,
  cmoStrategyStepAnswer,
  listOutsidePlanUpcomingPosts,
  replayWriteStrategyResult,
} from "@/services/soko-bot-runtime/cmo-strategy-step";
import { executeTool } from "@/services/soko-bot-runtime/execution";
import { executeSocialTool } from "@/services/soko-bot-runtime/social";
import { withFixtureSchemas } from "@/test/split-layout";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const seeded: { userIds: string[]; organizationId: string }[] = [];

function day(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

function entry(
  id: string,
  offset: number,
  channel: string,
  brief = "Plans from $29 a month.",
): CmoCalendarEntry {
  return {
    id,
    date: day(offset),
    time: "09:00",
    channel,
    format: "post",
    status: "idea",
    title: `Piece ${id}`,
    brief,
  } as CmoCalendarEntry;
}

function plan(calendar: CmoCalendarEntry[]) {
  return marketingStrategyPlanSchema.parse({
    month: day(0).slice(0, 7),
    summary: "The month",
    goals: ["More trials"],
    pillars: [{ name: "How it works", share: 100, why: "The product" }],
    mix: [{ approach: "educational", share: 100, why: "Teach" }],
    channels: [
      { channel: "x", cadence: "3 a week" },
      { channel: "linkedin", cadence: "1 a week" },
    ],
    contentLanguage: "English",
    calendar,
  });
}

const BASE = [
  entry("move", 2, "x"),
  entry("price", 3, "x"),
  entry("drop", 4, "linkedin"),
  entry("keep", 7, "x", "Why teams switch."),
];
const CHANGED = [
  { ...entry("move", 5, "x") },
  entry("price", 3, "x", "Plans from $39 a month."),
  entry("keep", 7, "x", "Why teams switch."),
  entry("add", 6, "x"),
];

async function seed() {
  const suffix = randomUUID().slice(0, 8);
  const ownerId = `apply-owner-${suffix}`;
  const adminId = `apply-admin-${suffix}`;
  const teammateId = `apply-mate-${suffix}`;
  const organizationId = `apply-org-${suffix}`;
  for (const id of [ownerId, adminId, teammateId])
    await prisma.user.create({
      data: {
        id,
        name: id,
        email: `${id}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
  seeded.push({ userIds: [ownerId, adminId, teammateId], organizationId });
  return withFixtureSchemas(async (tx) => {
    await tx.organization.create({
      data: {
        id: organizationId,
        name: "Apply Org",
        slug: organizationId,
        members: {
          create: [
            { userId: ownerId, role: "owner" },
            { userId: adminId, role: "admin" },
            { userId: teammateId, role: "member" },
          ],
        },
      },
    });
    const workspace = await tx.workspace.create({
      data: { organizationId },
      select: { id: true },
    });
    const project = await tx.project.create({
      data: { workspaceId: workspace.id, name: "Apply test" },
      select: { id: true },
    });
    const xConnection = await tx.projectSocialConnection.create({
      data: {
        projectId: project.id,
        provider: "x",
        externalAccountId: `x-${suffix}`,
        externalHandle: `acme_${suffix}`,
        composioConnectedAccountId: `ca-x-${suffix}`,
        status: "active",
        activeExternalAccountKey: `x:x-${suffix}`,
        connectorUserId: `sokosumi:user:${ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const base = await tx.marketingStrategy.create({
      data: {
        projectId: project.id,
        plan: jsonInput(plan(BASE)),
        approvedAt: new Date(),
        approvedByUserId: ownerId,
      },
      select: { id: true, updatedAt: true },
    });
    const candidate = await tx.marketingStrategy.create({
      data: { projectId: project.id, plan: jsonInput(plan(CHANGED)) },
      select: { id: true },
    });
    const post = (
      item: CmoCalendarEntry,
      status: "DRAFT" | "PUBLISHED" = "DRAFT",
    ) =>
      tx.socialPost.create({
        data: {
          projectId: project.id,
          workspaceId: workspace.id,
          provider: item.channel,
          text: `Words of ${item.id}: ${item.brief}`,
          status,
          scheduledAt: new Date(`${item.date}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: ownerId,
          marketingStrategyId: base.id,
          planning: {
            id: item.id,
            title: item.title,
            format: "post",
            brief: item.brief,
          },
        },
        select: { id: true, revision: true },
      });
    const [move, price, drop, keep] = await Promise.all(
      BASE.map((item) => post(item)),
    );
    const out = await post(entry("out", 1, "x"), "PUBLISHED");
    return {
      ownerId,
      adminId,
      teammateId,
      organizationId,
      workspaceId: workspace.id,
      projectId: project.id,
      xConnectionId: xConnection.id,
      baseId: base.id,
      baseUpdatedAt: base.updatedAt.toISOString(),
      candidateId: candidate.id,
      posts: { move, price, drop, keep, out },
    };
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
    await withFixtureSchemas(async (tx) => {
      await tx.sokoBotTurn.deleteMany({ where: { workspaceId: { in: ids } } });
      await tx.socialPost.deleteMany({
        where: { workspaceId: { in: ids }, quotedPostId: { not: null } },
      });
      await tx.socialPost.deleteMany({ where: { workspaceId: { in: ids } } });
      await tx.sokoBot.deleteMany({ where: { workspaceId: { in: ids } } });
      await tx.projectSocialConnection.deleteMany({
        where: { project: { workspaceId: { in: ids } } },
      });
      await tx.marketingStrategy.deleteMany({
        where: { project: { workspaceId: { in: ids } } },
      });
      await tx.project.deleteMany({ where: { workspaceId: { in: ids } } });
      await tx.workspace.deleteMany({ where: { id: { in: ids } } });
      await tx.organization.deleteMany({ where: { id: row.organizationId } });
    });
    await prisma.user.deleteMany({ where: { id: { in: row.userIds } } });
  }
});

const read = (id: string) =>
  prisma.socialPost.findUniqueOrThrow({
    where: { id },
    select: {
      status: true,
      scheduledAt: true,
      text: true,
      media: true,
      planning: true,
      scheduledByUserId: true,
      scheduledByCoworkerId: true,
      nextAttemptAt: true,
      lastError: true,
      needsAttentionReason: true,
      revision: true,
      marketingStrategyId: true,
    },
  });

describe.runIf(enabled)("an owner's chat change on the running month", () => {
  it("moves, rewrites, cancels and adds the upcoming posts, then approves the change", async () => {
    const world = await seed();
    const keepBefore = await read(world.posts.keep.id);
    const outBefore = await read(world.posts.out.id);

    const outcome = await applyCmoChange({
      candidateId: world.candidateId,
      userId: world.ownerId,
    });

    expect(outcome).toMatchObject({ applied: true, refused: [] });
    expect(outcome.applied && outcome.receipts).toHaveLength(4);
    const moved = await read(world.posts.move.id);
    expect(moved.scheduledAt?.toISOString()).toBe(`${day(5)}T09:00:00.000Z`);
    const priced = await read(world.posts.price.id);
    expect(priced.status).toBe("DRAFT");
    expect(priced.text).not.toContain("$29");
    expect(priced.planning).toMatchObject({ brief: "Plans from $39 a month." });
    expect((await read(world.posts.drop.id)).status).toBe("CANCELED");
    const added = await prisma.socialPost.findMany({
      where: {
        projectId: world.projectId,
        planning: { path: ["id"], equals: "add" },
      },
      select: { status: true, scheduledAt: true, marketingStrategyId: true },
    });
    expect(added).toEqual([
      {
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T09:00:00Z`),
        marketingStrategyId: world.candidateId,
      },
    ]);
    // Untouched posts are as they were; the month's posts follow the new version.
    const keepAfter = await read(world.posts.keep.id);
    expect({ ...keepAfter, marketingStrategyId: null }).toEqual({
      ...keepBefore,
      marketingStrategyId: null,
    });
    expect(keepAfter.marketingStrategyId).toBe(world.candidateId);
    expect(await read(world.posts.out.id)).toEqual(outBefore);
    const versions = await prisma.marketingStrategy.findMany({
      where: { projectId: world.projectId },
      select: { id: true, approvedAt: true, plan: true },
    });
    const approved = versions.filter((version) => version.approvedAt);
    expect(approved.map((version) => version.id)).toEqual([world.candidateId]);
    const log = cmoApplyLogOf(approved[0]?.plan);
    expect(log?.state).toBe("applied");
    expect(log?.ops.map((op) => [op.kind, op.state])).toEqual([
      ["move", "done"],
      ["update", "done"],
      ["cancel", "done"],
      ["create", "done"],
    ]);
    expect(
      await prisma.socialPost.count({
        where: { projectId: world.projectId, status: "PUBLISHED" },
      }),
    ).toBe(1);
  });

  it("applies nothing for a teammate's change: it keeps waiting for approval", async () => {
    const world = await seed();
    const before = await read(world.posts.move.id);
    expect(
      await applyCmoChange({
        candidateId: world.candidateId,
        userId: world.teammateId,
      }),
    ).toEqual({ applied: false, reason: "only an owner or admin approves" });
    expect(await read(world.posts.move.id)).toEqual(before);
    const candidate = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.candidateId },
      select: { approvedAt: true, plan: true },
    });
    expect(candidate.approvedAt).toBeNull();
    expect(cmoApplyLogOf(candidate.plan)).toBeNull();
  });

  it("compensates the replacement draft when a swap's cancel is refused with 409 (U1)", async () => {
    const world = await seed();
    // Swap "drop" from linkedin -> x; simulate the original post publishing
    // between create and cancel so cancelSocialPost throws 409 conflict.
    const swapCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            ...BASE.filter((item) => item.id !== "drop"),
            entry("drop", 4, "x"),
          ]),
        ),
      },
      select: { id: true },
    });
    const socialPosts = await import("@/services/social-posts.service");
    const realCreate = socialPosts.createPlannedSocialPost;
    const spy = vi
      .spyOn(socialPosts, "createPlannedSocialPost")
      .mockImplementationOnce(async (input) => {
        const made = await realCreate(input);
        // Simulate a concurrent edit on the original post between create and cancel -> 409 conflict.
        await prisma.socialPost.update({
          where: { id: world.posts.drop.id },
          data: { status: "PUBLISHED", revision: { increment: 1 } },
        });
        return made;
      });
    try {
      const outcome = await applyCmoChange({
        candidateId: swapCandidate.id,
        userId: world.ownerId,
      });
      expect(outcome.applied).toBe(true);
      if (outcome.applied) {
        expect(outcome.refused).toHaveLength(1);
      }
      // Zero live replacement drafts left behind on X for entry "drop".
      const liveReplacements = await prisma.socialPost.findMany({
        where: {
          projectId: world.projectId,
          provider: "x",
          status: { not: "CANCELED" },
          planning: { path: ["id"], equals: "drop" },
        },
      });
      expect(liveReplacements).toEqual([]);
      const canceledReplacements = await prisma.socialPost.findMany({
        where: {
          projectId: world.projectId,
          provider: "x",
          status: "CANCELED",
          planning: { path: ["id"], equals: "drop" },
        },
      });
      expect(canceledReplacements).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("recovers a crashed swap/create intent via applyCreateOpId and preserves an owner-edited draft (U1/U2)", async () => {
    const world = await seed();
    const staleAt = new Date(Date.now() - CMO_APPLY_STALE_MS - 60_000);
    await beginCmoChangeApply({
      candidateId: world.candidateId,
      baseVersionId: world.baseId,
      baseUpdatedAt: world.baseUpdatedAt,
      actorUserId: world.ownerId,
      now: staleAt,
    });
    const opUneditedId = randomUUID();
    const opEditedId = randomUUID();
    const unedited = await createPlannedSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      marketingStrategyId: world.candidateId,
      provider: "x",
      socialConnectionId: world.xConnectionId,
      plannedAt: new Date(`${day(6)}T09:00:00Z`),
      timezone: "UTC",
      planning: { id: "add-1", title: "Orphan draft", format: "post" },
      applyOpId: opUneditedId,
    });
    const edited = await createPlannedSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      marketingStrategyId: world.candidateId,
      provider: "x",
      socialConnectionId: world.xConnectionId,
      plannedAt: new Date(`${day(7)}T09:00:00Z`),
      timezone: "UTC",
      planning: { id: "add-2", title: "Owner edited", format: "post" },
      applyOpId: opEditedId,
    });
    // Owner edits the second created draft before recovery runs.
    await prisma.socialPost.update({
      where: { id: edited.id },
      data: { text: "Owner customized this draft", revision: { increment: 1 } },
    });
    // Both ops crashed as "intent" with no after.postId recorded.
    await recordCmoApplyOp(
      world.candidateId,
      {
        opId: opUneditedId,
        entryId: "add-1",
        kind: "swap",
        postId: world.posts.drop.id,
        prior: {
          status: "DRAFT",
          scheduledAt: `${day(4)}T09:00:00.000Z`,
          text: "Words of drop: Plans from $29 a month.",
          planning: JSON.stringify({ id: "drop", title: "Piece drop" }),
          socialConnectionId: null,
          revision: 0,
        },
        state: "intent",
      },
      staleAt,
    );
    await recordCmoApplyOp(
      world.candidateId,
      {
        opId: opEditedId,
        entryId: "add-2",
        kind: "create",
        postId: null,
        prior: null,
        state: "intent",
      },
      staleAt,
    );

    const recovered = await recoverStaleCmoApplies(new Date());
    expect(recovered).toBeGreaterThanOrEqual(1);
    expect((await read(unedited.id)).status).toBe("CANCELED");
    // Owner's edit on the created draft is preserved (never canceled).
    const editedAfter = await read(edited.id);
    expect(editedAfter.status).toBe("DRAFT");
    expect(editedAfter.text).toBe("Owner customized this draft");
  });

  it("rolls back talking-video rewrite + videoOf copy respeak restoring full media and scheduling fields (U2/U4)", async () => {
    const world = await seed();
    const videoMedia = [
      {
        pathname: "drive/users/apply/talk.mp4",
        fileUrl: "https://example.test/talk.mp4",
        name: "talk.mp4",
        size: 2048,
        mimeType: "video/mp4",
        kind: "video",
      },
    ];
    const nextAttempt = new Date(Date.now() + 3_600_000);
    const talkingBase: CmoCalendarEntry = {
      ...entry("talk-1", 3, "instagram", "Original brief"),
      format: "reel",
      script: "Try our free tier today",
      presenter: "Ada",
      voice: "warm",
    };
    const talkingChanged: CmoCalendarEntry = {
      ...talkingBase,
      script: "Try our brand new Pro tier today",
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([talkingBase])) },
    });
    const baseRow = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { updatedAt: true },
    });
    const mainVideo = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "instagram",
        text: "Spoken caption v1",
        status: "SCHEDULED",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        scheduledByUserId: world.ownerId,
        nextAttemptAt: nextAttempt,
        socialConnectionId: world.xConnectionId,
        marketingStrategyId: world.baseId,
        media: jsonInput(videoMedia),
        planning: jsonInput({
          id: "talk-1",
          title: "Piece talk-1",
          format: "reel",
          script: "Try our free tier today",
          presenter: "Ada",
          voice: "warm",
        }),
      },
      select: { id: true },
    });
    const copyVideo = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "x",
        text: "Spoken X copy v1",
        status: "SCHEDULED",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        scheduledByUserId: world.ownerId,
        nextAttemptAt: nextAttempt,
        socialConnectionId: world.xConnectionId,
        marketingStrategyId: world.baseId,
        media: jsonInput(videoMedia),
        planning: jsonInput({
          id: "talk-1@x",
          videoOf: "talk-1",
          title: "Piece talk-1",
          format: "video",
          script: "Try our free tier today",
          presenter: "Ada",
          voice: "warm",
        }),
      },
      select: { id: true },
    });
    // Add a second entry whose create will fail (no valid date/time? Force commit base_changed
    // by bumping base.updatedAt right after planSocialPost runs so apply triggers rollBack!).
    const videoCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([talkingChanged])),
      },
      select: { id: true },
    });
    const mainBefore = await read(mainVideo.id);
    const copyBefore = await read(copyVideo.id);
    const socialPosts = await import("@/services/social-posts.service");
    const realPlan = socialPosts.planSocialPost;
    const spy = vi
      .spyOn(socialPosts, "planSocialPost")
      .mockImplementationOnce(async (input) => {
        const res = await realPlan(input);
        // Cause commitCmoChangeApply to return "base_changed" -> forces full rollBack!
        await prisma.marketingStrategy.update({
          where: { id: world.baseId },
          data: { updatedAt: new Date(Date.now() + 60_000) },
        });
        return res;
      });
    try {
      const outcome = await applyCmoChange({
        candidateId: videoCandidate.id,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: baseRow.updatedAt.toISOString(),
        },
      });
      expect(outcome.applied).toBe(false);
    } finally {
      spy.mockRestore();
    }
    const mainAfter = await read(mainVideo.id);
    const copyAfter = await read(copyVideo.id);
    expect(mainAfter.status).toBe("SCHEDULED");
    expect(mainAfter.text).toBe(mainBefore.text);
    expect(mainAfter.media).toEqual(videoMedia);
    expect(mainAfter.scheduledByUserId).toBe(world.ownerId);
    expect(mainAfter.nextAttemptAt?.toISOString()).toBe(
      nextAttempt.toISOString(),
    );
    expect(mainAfter.planning).toEqual(mainBefore.planning);

    expect(copyAfter.status).toBe("SCHEDULED");
    expect(copyAfter.media).toEqual(videoMedia);
    expect(copyAfter.scheduledByUserId).toBe(world.ownerId);
    expect(copyAfter.nextAttemptAt?.toISOString()).toBe(
      nextAttempt.toISOString(),
    );
    expect(copyAfter.planning).toEqual(copyBefore.planning);
  });

  it("undoes sequential move + rewrite on the same post cleanly in reverse rollback (U3)", async () => {
    const world = await seed();
    const originalAt = new Date(`${day(2)}T09:00:00Z`);
    const nextAttempt = new Date(Date.now() + 7_200_000);
    await prisma.socialPost.update({
      where: { id: world.posts.move.id },
      data: {
        status: "SCHEDULED",
        socialConnectionId: world.xConnectionId,
        scheduledByUserId: world.ownerId,
        nextAttemptAt: nextAttempt,
      },
    });
    const moveAndRewriteCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            entry("move", 6, "x", "Plans from $49 a month."),
            ...BASE.filter((item) => item.id !== "move"),
          ]),
        ),
      },
      select: { id: true },
    });
    const before = await read(world.posts.move.id);
    const socialPosts = await import("@/services/social-posts.service");
    const realPlan = socialPosts.planSocialPost;
    const spy = vi
      .spyOn(socialPosts, "planSocialPost")
      .mockImplementationOnce(async (input) => {
        const res = await realPlan(input);
        // Trigger rollback after BOTH move (op1) and rewrite (op2) succeeded!
        await prisma.marketingStrategy.update({
          where: { id: world.baseId },
          data: { updatedAt: new Date(Date.now() + 60_000) },
        });
        return res;
      });
    try {
      const outcome = await applyCmoChange({
        candidateId: moveAndRewriteCandidate.id,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: world.baseUpdatedAt,
        },
      });
      expect(outcome.applied).toBe(false);
    } finally {
      spy.mockRestore();
    }
    const after = await read(world.posts.move.id);
    expect(after.status).toBe("SCHEDULED");
    expect(after.scheduledAt?.toISOString()).toBe(originalAt.toISOString());
    expect(after.text).toBe(before.text);
    expect(after.planning).toEqual(before.planning);
    expect(after.scheduledByUserId).toBe(world.ownerId);
    expect(after.nextAttemptAt?.toISOString()).toBe(nextAttempt.toISOString());
  });

  it("preserves a later owner edit on an unsettled intent crash and clears null planning via DbNull (U2/U4)", async () => {
    const world = await seed();
    const staleAt = new Date(Date.now() - CMO_APPLY_STALE_MS - 60_000);
    // Give `price` planning: null initially, run planSocialPost to populate planning, then test rollback!
    await prisma.socialPost.update({
      where: { id: world.posts.price.id },
      data: { planning: Prisma.DbNull },
    });
    const nullPlanOpId = randomUUID();
    const planned = await planSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      postId: world.posts.price.id,
      revision: world.posts.price.revision,
      planning: {
        id: "price",
        title: "Piece price",
        format: "post",
        brief: "Plans from $39 a month.",
      },
      applyOpId: nullPlanOpId,
      rewrite: true,
    });
    expect(planned.planning).not.toBeNull();

    // Owner edits `move` directly (no applyOpId, different text) while an intent op is open on `move`.
    await prisma.socialPost.update({
      where: { id: world.posts.move.id },
      data: {
        text: "Owner hand-edited text",
        revision: { increment: 1 },
      },
    });
    await beginCmoChangeApply({
      candidateId: world.candidateId,
      baseVersionId: world.baseId,
      baseUpdatedAt: world.baseUpdatedAt,
      actorUserId: world.ownerId,
      now: staleAt,
    });
    await recordCmoApplyOp(
      world.candidateId,
      {
        opId: randomUUID(),
        entryId: "move",
        kind: "update",
        postId: world.posts.move.id,
        prior: {
          status: "DRAFT",
          scheduledAt: `${day(2)}T09:00:00.000Z`,
          text: "Words of move: Plans from $29 a month.",
          planning: JSON.stringify({ id: "move", title: "Piece move" }),
          socialConnectionId: null,
          revision: 0,
        },
        state: "intent",
      },
      staleAt,
    );
    await recordCmoApplyOp(
      world.candidateId,
      {
        opId: nullPlanOpId,
        entryId: "price",
        kind: "update",
        postId: world.posts.price.id,
        prior: {
          status: "DRAFT",
          scheduledAt: `${day(3)}T09:00:00.000Z`,
          text: "Words of price: Plans from $29 a month.",
          planning: null,
          socialConnectionId: null,
          revision: 0,
        },
        state: "done",
        after: { revision: planned.revision, postId: null },
      },
      staleAt,
    );

    await recoverStaleCmoApplies(new Date());
    // Owner edit on `move` is untouched!
    expect((await read(world.posts.move.id)).text).toBe(
      "Owner hand-edited text",
    );
    // `price` planning was cleared back to DB NULL (not left as mutated JSON)!
    expect((await read(world.posts.price.id)).planning).toBeNull();
  });

  it("recovers a stale apply even when base.approvedByUserId is null so the Project never wedges (U5)", async () => {
    const world = await seed();
    const staleAt = new Date(Date.now() - CMO_APPLY_STALE_MS - 60_000);
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { approvedByUserId: null },
    });
    const baseRow = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { updatedAt: true },
    });
    await beginCmoChangeApply({
      candidateId: world.candidateId,
      baseVersionId: world.baseId,
      baseUpdatedAt: baseRow.updatedAt.toISOString(),
      now: staleAt,
    });
    await setCmoApplyState(world.candidateId, "undoing", staleAt);

    const recovered = await recoverStaleCmoApplies(new Date());
    expect(recovered).toBeGreaterThanOrEqual(1);
    const stuck = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.candidateId },
      select: { plan: true },
    });
    expect(cmoApplyLogOf(stuck.plan)?.state).toBe("undone");

    // Subsequent change on the same Project is unblocked!
    const nextCandidate = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(plan(CHANGED)) },
      select: { id: true },
    });
    const outcome = await applyCmoChange({
      candidateId: nextCandidate.id,
      userId: world.ownerId,
    });
    expect(outcome.applied).toBe(true);
  });

  it("rejects background child turns, chained turns, strategy turns, and teammates in ownerChatApproves (G1)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const mkTurn = (data: {
      source?: "CHAT" | "SCHEDULE" | "EVENT";
      clientTurnId: string;
      requestedByUserId: string | null;
      askedByUserId?: string | null;
      parentTurnId?: string | null;
      chainDepth?: number;
    }) =>
      prisma.sokoBotTurn.create({
        data: {
          sokoBotId: bot.id,
          workspaceId: world.workspaceId,
          source: data.source ?? "CHAT",
          status: "RUNNING",
          clientTurnId: data.clientTurnId,
          userMessage: "Move Friday posts to Monday",
          requestedByUserId: data.requestedByUserId,
          askedByUserId: data.askedByUserId ?? null,
          parentTurnId: data.parentTurnId ?? null,
          chainDepth: data.chainDepth ?? 0,
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
        },
        select: { id: true },
      });

    const ownerChat = await mkTurn({
      clientTurnId: `chat:${randomUUID()}`,
      requestedByUserId: world.ownerId,
      askedByUserId: world.ownerId,
    });
    const adminChat = await mkTurn({
      clientTurnId: `chat:${randomUUID()}`,
      requestedByUserId: world.adminId,
      askedByUserId: world.adminId,
    });
    const bgChild = await mkTurn({
      clientTurnId: `${BACKGROUND_RUN_CLIENT_TURN_PREFIX}${ownerChat.id}:abc`,
      requestedByUserId: world.ownerId,
      askedByUserId: world.ownerId,
      parentTurnId: ownerChat.id,
      chainDepth: 0,
    });
    const chained = await mkTurn({
      clientTurnId: `chat:${randomUUID()}`,
      requestedByUserId: world.ownerId,
      chainDepth: 1,
    });
    const teammateChat = await mkTurn({
      clientTurnId: `chat:${randomUUID()}`,
      requestedByUserId: world.teammateId,
      askedByUserId: world.teammateId,
    });
    const mismatchedAsker = await mkTurn({
      clientTurnId: `chat:${randomUUID()}`,
      requestedByUserId: world.ownerId,
      askedByUserId: world.teammateId,
    });
    const stepTurn = await mkTurn({
      clientTurnId: cmoStrategyStepTurnId(bot.id, "patch", 1),
      requestedByUserId: world.ownerId,
    });

    expect(
      await ownerChatApproves({
        id: ownerChat.id,
        actingUserId: world.ownerId,
      }),
    ).toBe(true);
    expect(
      await ownerChatApproves({
        id: adminChat.id,
        actingUserId: world.adminId,
      }),
    ).toBe(true);
    expect(
      await ownerChatApproves({ id: bgChild.id, actingUserId: world.ownerId }),
    ).toBe(false);
    expect(
      await ownerChatApproves({ id: chained.id, actingUserId: world.ownerId }),
    ).toBe(false);
    expect(
      await ownerChatApproves({
        id: teammateChat.id,
        actingUserId: world.teammateId,
      }),
    ).toBe(false);
    expect(
      await ownerChatApproves({
        id: mismatchedAsker.id,
        actingUserId: world.ownerId,
      }),
    ).toBe(false);
    expect(
      await ownerChatApproves({ id: stepTurn.id, actingUserId: world.ownerId }),
    ).toBe(false);
  });

  it("refuses to apply and marks left when another version was approved since generation began (O1)", async () => {
    const world = await seed();
    const moveBefore = await read(world.posts.move.id);
    // Concurrent approval lands while generation ran:
    await prisma.$transaction(async (tx) => {
      await tx.marketingStrategy.update({
        where: { id: world.baseId },
        data: { approvedAt: null, approvedByUserId: null },
      });
      await tx.marketingStrategy.create({
        data: {
          projectId: world.projectId,
          plan: jsonInput(plan([...BASE, entry("other-owner-new", 8, "x")])),
          approvedAt: new Date(),
          approvedByUserId: world.adminId,
        },
      });
    });

    const outcome = await applyCmoChange({
      candidateId: world.candidateId,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
    });
    expect(outcome).toEqual({
      applied: false,
      reason: "the month changed since the change was written",
    });
    expect(await read(world.posts.move.id)).toEqual(moveBefore);
    const candidate = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.candidateId },
      select: { approvedAt: true, plan: true },
    });
    expect(candidate.approvedAt).toBeNull();
    expect(cmoApplyLogOf(candidate.plan)?.state).toBe("left");
  });

  it("builds an owner's pinned patch off the approved version so a teammate's pending proposal never goes live (O2)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    // Teammate leaves an unapproved proposal changing "price" (post A) to $99!
    await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        authorUserId: world.teammateId,
        plan: jsonInput(
          plan([
            entry("move", 2, "x"),
            entry("price", 3, "x", "Teammate unapproved $99 price"),
            entry("drop", 4, "linkedin"),
            entry("keep", 7, "x", "Why teams switch."),
          ]),
        ),
      },
    });
    const priceBefore = await read(world.posts.price.id);
    // Owner saves a patch moving ONLY "move" (post B), pinned to the approved base!
    const ownerCandidate = await saveCmoStrategy(
      { sokoBotId: bot.id },
      {
        calendar: [entry("move", 5, "x")],
      },
      {
        part: "patch",
        baseVersionId: world.baseId,
      },
    );
    const outcome = await applyCmoChange({
      candidateId: ownerCandidate.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
    });
    expect(outcome.applied).toBe(true);
    if (outcome.applied) {
      expect(outcome.receipts).toHaveLength(1);
    }
    // Post B ("move") moved to day 5; Post A ("price") stayed 100% untouched!
    expect((await read(world.posts.move.id)).scheduledAt?.toISOString()).toBe(
      `${day(5)}T09:00:00.000Z`,
    );
    const priceAfter = await read(world.posts.price.id);
    expect({ ...priceAfter, marketingStrategyId: null }).toEqual({
      ...priceBefore,
      marketingStrategyId: null,
    });
  });

  it("resumes a mid-rollback crash on sequential ops using durable op.undone revisions (U3)", async () => {
    const world = await seed();
    const staleAt = new Date(Date.now() - CMO_APPLY_STALE_MS - 60_000);
    const originalAt = new Date(`${day(2)}T09:00:00Z`);
    const movedAt = new Date(`${day(5)}T09:00:00Z`);
    const origPlanning = {
      id: "move",
      title: "Piece move",
      format: "post",
      brief: "Plans from $29 a month.",
    };
    // Post state after op1 (move: rev 0 -> 1), op2 (update: rev 1 -> 2), and
    // op2 already undone before crash (rev 2 -> 3, back to movedAt + original text):
    await prisma.socialPost.update({
      where: { id: world.posts.move.id },
      data: {
        scheduledAt: movedAt,
        text: "Words of move: Plans from $29 a month.",
        planning: jsonInput(origPlanning),
        revision: 3,
      },
    });
    await beginCmoChangeApply({
      candidateId: world.candidateId,
      baseVersionId: world.baseId,
      baseUpdatedAt: world.baseUpdatedAt,
      actorUserId: world.ownerId,
      now: staleAt,
    });
    await recordCmoApplyOp(
      world.candidateId,
      {
        opId: randomUUID(),
        entryId: "move",
        kind: "move",
        postId: world.posts.move.id,
        prior: {
          status: "DRAFT",
          scheduledAt: originalAt.toISOString(),
          timezone: "UTC",
          text: "Words of move: Plans from $29 a month.",
          media: "[]",
          planning: JSON.stringify(origPlanning),
          socialConnectionId: null,
          scheduledByUserId: null,
          scheduledByCoworkerId: null,
          nextAttemptAt: null,
          revision: 0,
        },
        targetScheduledAt: movedAt.toISOString(),
        state: "done",
        after: { revision: 1, postId: null },
      },
      staleAt,
    );
    await recordCmoApplyOp(
      world.candidateId,
      {
        opId: randomUUID(),
        entryId: "move",
        kind: "update",
        postId: world.posts.move.id,
        prior: {
          status: "DRAFT",
          scheduledAt: movedAt.toISOString(),
          timezone: "UTC",
          text: "Words of move: Plans from $29 a month.",
          media: "[]",
          planning: JSON.stringify(origPlanning),
          socialConnectionId: null,
          scheduledByUserId: null,
          scheduledByCoworkerId: null,
          nextAttemptAt: null,
          revision: 1,
        },
        state: "done",
        after: { revision: 2, postId: null },
        undone: { revision: 3 },
      },
      staleAt,
    );
    await setCmoApplyState(world.candidateId, "undoing", staleAt);

    const recovered = await recoverStaleCmoApplies(new Date());
    expect(recovered).toBeGreaterThanOrEqual(1);
    const after = await read(world.posts.move.id);
    expect(after.scheduledAt?.toISOString()).toBe(originalAt.toISOString());
    expect(after.revision).toBe(4);
    const cand = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.candidateId },
      select: { plan: true },
    });
    expect(cmoApplyLogOf(cand.plan)?.state).toBe("undone");
  });

  it("refuses a swap to a disconnected network before creating or canceling anything (F1)", async () => {
    const world = await seed();
    const moveBefore = await read(world.posts.move.id);
    // Project has an active X connection only; Facebook is NOT connected.
    const swapCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            { ...entry("move", 2, "facebook"), format: "post" },
            ...BASE.filter((item) => item.id !== "move"),
          ]),
        ),
      },
      select: { id: true },
    });

    const outcome = await applyCmoChange({
      candidateId: swapCandidate.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
    });
    expect(outcome.applied).toBe(true);
    if (outcome.applied) {
      expect(outcome.receipts).toEqual([]);
      expect(outcome.refused).toHaveLength(1);
      expect(outcome.refused[0]).toMatch(/facebook|active account/i);
    }
    // Original X post is completely preserved (never canceled); zero Facebook drafts created!
    const moveAfter = await read(world.posts.move.id);
    expect(moveAfter.status).toBe(moveBefore.status);
    expect(moveAfter.text).toBe(moveBefore.text);
    const fbDrafts = await prisma.socialPost.findMany({
      where: { projectId: world.projectId, provider: "facebook" },
    });
    expect(fbDrafts).toHaveLength(0);
  });

  it("carries move's exact revision into chained rewrite and refuses when an owner edits in between (F2)", async () => {
    const world = await seed();
    const moveAndRewriteCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            entry("move", 6, "x", "Plans from $49 a month."),
            ...BASE.filter((item) => item.id !== "move"),
          ]),
        ),
      },
      select: { id: true },
    });
    const socialPosts = await import("@/services/social-posts.service");
    const realUpdate = socialPosts.updateSocialPost;
    const spy = vi
      .spyOn(socialPosts, "updateSocialPost")
      .mockImplementationOnce(async (input) => {
        const moved = await realUpdate(input);
        // Owner edits caption right between op1 (move -> rev 1) and op2 (update)!
        await prisma.socialPost.update({
          where: { id: world.posts.move.id },
          data: {
            text: "Owner's manual caption edit",
            revision: { increment: 1 },
          },
        });
        return moved;
      });
    try {
      const outcome = await applyCmoChange({
        candidateId: moveAndRewriteCandidate.id,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: world.baseUpdatedAt,
        },
      });
      expect(outcome.applied).toBe(true);
      if (outcome.applied) {
        expect(outcome.receipts).toHaveLength(1);
        expect(outcome.receipts[0]).toContain("Moved");
        expect(outcome.refused).toHaveLength(1);
        expect(outcome.refused[0]).toContain("Rewrote");
      }
    } finally {
      spy.mockRestore();
    }
    // Owner's intervening caption edit at rev 2 is 100% preserved!
    const after = await read(world.posts.move.id);
    expect(after.text).toBe("Owner's manual caption edit");
    expect(after.revision).toBe(2);
  });

  it("refuses talking-video rewrite when an owner edited a linked videoOf copy in between (F2)", async () => {
    const world = await seed();
    const videoMedia = [
      {
        pathname: "drive/users/apply/talk-f2.mp4",
        fileUrl: "https://example.test/talk-f2.mp4",
        name: "talk-f2.mp4",
        size: 1024,
        mimeType: "video/mp4",
        kind: "video",
      },
    ];
    const talkingBase: CmoCalendarEntry = {
      ...entry("talk-f2", 3, "instagram", "Original brief"),
      format: "reel",
      script: "Try our original talking script today",
      presenter: "Ada",
      voice: "warm",
    };
    const talkingChanged: CmoCalendarEntry = {
      ...talkingBase,
      date: day(6),
      script: "Try our updated talking script today",
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([talkingBase])) },
    });
    const baseRow = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { updatedAt: true },
    });
    const mainVideo = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "instagram",
        text: "Main caption v1",
        status: "DRAFT",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        marketingStrategyId: world.baseId,
        media: jsonInput(videoMedia),
        planning: jsonInput({
          id: "talk-f2",
          title: "Piece talk-f2",
          format: "reel",
          script: "Try our original talking script today",
          presenter: "Ada",
          voice: "warm",
        }),
      },
      select: { id: true },
    });
    const copyVideo = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "x",
        text: "Copy caption v1",
        status: "DRAFT",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        marketingStrategyId: world.baseId,
        media: jsonInput(videoMedia),
        planning: jsonInput({
          id: "talk-f2@x",
          videoOf: "talk-f2",
          title: "Piece talk-f2",
          format: "video",
          script: "Try our original talking script today",
          presenter: "Ada",
          voice: "warm",
        }),
      },
      select: { id: true },
    });
    const videoCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([talkingChanged])),
      },
      select: { id: true },
    });
    const socialPosts = await import("@/services/social-posts.service");
    const realUpdate = socialPosts.updateSocialPost;
    let moveCalls = 0;
    const spy = vi
      .spyOn(socialPosts, "updateSocialPost")
      .mockImplementation(async (input) => {
        const res = await realUpdate(input);
        moveCalls += 1;
        // After the copy's move completes (2nd move call), owner edits the copy!
        if (moveCalls === 2) {
          await prisma.socialPost.update({
            where: { id: copyVideo.id },
            data: {
              text: "Owner edited X video copy",
              revision: { increment: 1 },
            },
          });
        }
        return res;
      });
    try {
      const outcome = await applyCmoChange({
        candidateId: videoCandidate.id,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: baseRow.updatedAt.toISOString(),
        },
      });
      expect(outcome.applied).toBe(true);
      if (outcome.applied) {
        expect(outcome.refused).toHaveLength(1);
        expect(outcome.refused[0]).toContain("Rewrote");
      }
    } finally {
      spy.mockRestore();
    }
    // Copy's owner edit + media stay intact, and main post was NOT rewritten!
    const copyAfter = await read(copyVideo.id);
    expect(copyAfter.text).toBe("Owner edited X video copy");
    expect(copyAfter.media).toEqual(videoMedia);
    expect((await read(mainVideo.id)).text).toBe("Main caption v1");
  });

  it("keeps undo receipt and post restore atomic so an interrupted undo never leaves the post on the new date, and uses durable applyOpId for intent recovery (F3)", async () => {
    const world = await seed();
    const staleAt = new Date(Date.now() - CMO_APPLY_STALE_MS - 60_000);
    const originalAt = new Date(`${day(2)}T09:00:00Z`);
    const movedAt = new Date(`${day(5)}T09:00:00Z`);
    const origPlanning = {
      id: "move",
      title: "Piece move",
      format: "post",
      brief: "Plans from $29 a month.",
    };
    const moveOpId = randomUUID();
    const updateOpId = randomUUID();
    // Run real move + rewrite ops so DB has rev 0 -> 1 -> 2 with durable applyOpId.
    const moved = await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: world.posts.move.id,
      scheduledAt: movedAt,
      revision: 0,
      applyOpId: moveOpId,
    });
    const rewritten = await planSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      postId: world.posts.move.id,
      revision: moved.revision,
      planning: {
        id: "move",
        title: "Piece move",
        format: "post",
        brief: "Plans from $49 a month.",
      },
      applyOpId: updateOpId,
      rewrite: true,
    });
    await beginCmoChangeApply({
      candidateId: world.candidateId,
      baseVersionId: world.baseId,
      baseUpdatedAt: world.baseUpdatedAt,
      actorUserId: world.ownerId,
      now: staleAt,
    });
    await recordCmoApplyOp(
      world.candidateId,
      {
        opId: moveOpId,
        entryId: "move",
        kind: "move",
        postId: world.posts.move.id,
        prior: {
          status: "DRAFT",
          scheduledAt: originalAt.toISOString(),
          timezone: "UTC",
          text: "Words of move: Plans from $29 a month.",
          media: "[]",
          planning: JSON.stringify(origPlanning),
          socialConnectionId: null,
          scheduledByUserId: null,
          scheduledByCoworkerId: null,
          nextAttemptAt: null,
          revision: 0,
        },
        targetScheduledAt: movedAt.toISOString(),
        state: "done",
        after: { revision: moved.revision, postId: null },
      },
      staleAt,
    );
    await recordCmoApplyOp(
      world.candidateId,
      {
        opId: updateOpId,
        entryId: "move",
        kind: "update",
        postId: world.posts.move.id,
        prior: {
          status: "DRAFT",
          scheduledAt: movedAt.toISOString(),
          timezone: "UTC",
          text: "Words of move: Plans from $29 a month.",
          media: "[]",
          planning: JSON.stringify({ ...origPlanning, applyOpId: moveOpId }),
          socialConnectionId: null,
          scheduledByUserId: null,
          scheduledByCoworkerId: null,
          nextAttemptAt: null,
          revision: moved.revision,
        },
        state: "done",
        after: { revision: rewritten.revision, postId: null },
      },
      staleAt,
    );
    await setCmoApplyState(world.candidateId, "undoing", staleAt);

    // Simulate a crash inside the undo transaction AFTER the post restore wrote
    // but BEFORE the transaction commits its op.undone receipt: PostgreSQL rolls
    // back BOTH the post update and the receipt atomically!
    await expect(
      runCmoApplyUndoStep(
        world.candidateId,
        updateOpId,
        async (tx) => {
          await tx.socialPost.update({
            where: { id: world.posts.move.id },
            data: {
              text: "Words of move: Plans from $29 a month.",
              revision: { increment: 1 },
            },
          });
          throw new Error("simulated crash before undo receipt commit");
        },
        staleAt,
      ),
    ).rejects.toThrow("simulated crash");

    // Post is STILL at rev 2 (caption restore rolled back with the aborted tx).
    expect((await read(world.posts.move.id)).revision).toBe(2);

    // Recovery now undoes BOTH update (2 -> 3) AND move (3 -> 4) back to originalAt!
    const recovered = await recoverStaleCmoApplies(new Date());
    expect(recovered).toBeGreaterThanOrEqual(1);
    const after = await read(world.posts.move.id);
    expect(after.scheduledAt?.toISOString()).toBe(originalAt.toISOString());
    expect(after.text).toBe("Words of move: Plans from $29 a month.");
    expect(after.revision).toBe(4);
    const cand = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.candidateId },
      select: { plan: true },
    });
    expect(cmoApplyLogOf(cand.plan)?.state).toBe("undone");

    // Durable applyOpId attribution on unsettled "intent" move crashes:
    // an owner's independent move to the exact same date (no opId) is NOT undone!
    const world2 = await seed();
    const ownerMovedAt = new Date(`${day(5)}T09:00:00Z`);
    await prisma.socialPost.update({
      where: { id: world2.posts.move.id },
      data: { scheduledAt: ownerMovedAt, revision: { increment: 1 } },
    });
    await beginCmoChangeApply({
      candidateId: world2.candidateId,
      baseVersionId: world2.baseId,
      baseUpdatedAt: world2.baseUpdatedAt,
      actorUserId: world2.ownerId,
      now: staleAt,
    });
    await recordCmoApplyOp(
      world2.candidateId,
      {
        opId: randomUUID(),
        entryId: "move",
        kind: "move",
        postId: world2.posts.move.id,
        prior: {
          status: "DRAFT",
          scheduledAt: originalAt.toISOString(),
          timezone: "UTC",
          text: "Words of move: Plans from $29 a month.",
          planning: JSON.stringify(origPlanning),
          socialConnectionId: null,
          revision: 0,
        },
        targetScheduledAt: ownerMovedAt.toISOString(),
        state: "intent",
      },
      staleAt,
    );
    await recoverStaleCmoApplies(new Date());
    expect((await read(world2.posts.move.id)).scheduledAt?.toISOString()).toBe(
      ownerMovedAt.toISOString(),
    );
  });

  it("keeps a wider candidate pending when post-generation verification rejects an extra unrequested cancellation (F4)", async () => {
    const world = await seed();
    const dropBefore = await read(world.posts.drop.id);
    const moveBefore = await read(world.posts.move.id);
    const seenSummaries: unknown[] = [];

    const outcome = await applyCmoChange({
      candidateId: world.candidateId,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
      ownerAuthorization: {
        ownerMessage: "Move only the X move post to day 5.",
        verify: async ({ candidateSummary }) => {
          seenSummaries.push(candidateSummary);
          const hasExtraCancel = candidateSummary.postOps.some((line) =>
            line.includes("Canceled"),
          );
          return {
            approved: !hasExtraCancel,
            costUsd: 0.00001,
            ...(hasExtraCancel
              ? {
                  reason:
                    "the saved candidate includes changes beyond what the owner asked; it waits for their approval",
                }
              : {}),
          };
        },
      },
    });
    expect(outcome).toMatchObject({
      applied: false,
      costUsd: 0.00001,
      reason: expect.stringContaining("beyond what the owner asked"),
    });
    expect(seenSummaries).toHaveLength(1);
    // Zero posts touched, zero applyLog written, candidate stays pending!
    expect(await read(world.posts.drop.id)).toEqual(dropBefore);
    expect(await read(world.posts.move.id)).toEqual(moveBefore);
    const cand = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.candidateId },
      select: { approvedAt: true, plan: true },
    });
    expect(cand.approvedAt).toBeNull();
    expect(cmoApplyLogOf(cand.plan)).toBeNull();
  });

  it("clears historical applyLog on subsequent patches so a second distinct change applies cleanly (F5)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    // First owner change: move -> day 5 (approves candidate1 with applyLog.state = "applied").
    const cand1 = await saveCmoStrategy(
      { sokoBotId: bot.id },
      { calendar: [entry("move", 5, "x")] },
      { part: "patch", baseVersionId: world.baseId },
    );
    const first = await applyCmoChange({
      candidateId: cand1.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
    });
    expect(first.applied).toBe(true);
    const approved1 = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: cand1.id },
      select: { id: true, updatedAt: true, plan: true },
    });
    expect(cmoApplyLogOf(approved1.plan)?.state).toBe("applied");

    // Retrying the same already-applied candidate still fails cleanly!
    const retry = await applyCmoChange({
      candidateId: cand1.id,
      userId: world.ownerId,
    });
    expect(retry.applied).toBe(false);

    // Second distinct owner change patched off approved1: must clear historical applyLog!
    const cand2 = await saveCmoStrategy(
      { sokoBotId: bot.id },
      { calendar: [entry("move", 8, "x")] },
      { part: "patch", baseVersionId: approved1.id },
    );
    const cand2Row = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: cand2.id },
      select: { plan: true },
    });
    expect(cmoApplyLogOf(cand2Row.plan)).toBeNull();

    const second = await applyCmoChange({
      candidateId: cand2.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: approved1.id,
        updatedAt: approved1.updatedAt.toISOString(),
      },
    });
    expect(second.applied).toBe(true);
    expect((await read(world.posts.move.id)).scheduledAt?.toISOString()).toBe(
      `${day(8)}T09:00:00.000Z`,
    );
    const approved2 = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: cand2.id },
      select: { approvedAt: true, plan: true },
    });
    expect(approved2.approvedAt).not.toBeNull();
    expect(cmoApplyLogOf(approved2.plan)?.baseVersionId).toBe(approved1.id);
  });

  it("rolls back and refuses to approve if the owner answers 'no' on the pending candidate mid-apply (F6)", async () => {
    const world = await seed();
    const moveBefore = await read(world.posts.move.id);
    const candidateWithQuestion = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          marketingStrategyPlanSchema.parse({
            ...plan([
              entry("move", 5, "x"),
              ...BASE.filter((item) => item.id !== "move"),
            ]),
            questions: [
              {
                id: "q-keep-date",
                question: "Should we move the X post to day 5?",
                statement: "The X post moves to day 5.",
              },
            ],
          }),
        ),
      },
      select: { id: true },
    });
    const socialPosts = await import("@/services/social-posts.service");
    const realUpdate = socialPosts.updateSocialPost;
    const spy = vi
      .spyOn(socialPosts, "updateSocialPost")
      .mockImplementationOnce(async (input) => {
        const res = await realUpdate(input);
        // Owner rejects the pending candidate right after the move op runs!
        await answerMarketingStrategyQuestion({
          projectId: world.projectId,
          strategyId: candidateWithQuestion.id,
          questionId: "q-keep-date",
          answer: "no",
          note: "Keep the original date.",
        });
        return res;
      });
    try {
      const outcome = await applyCmoChange({
        candidateId: candidateWithQuestion.id,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: world.baseUpdatedAt,
        },
      });
      expect(outcome.applied).toBe(false);
      if (!outcome.applied) {
        expect(outcome.reason).toMatch(/candidate_rejected|candidate_changed/);
      }
    } finally {
      spy.mockRestore();
    }
    // Move op was rolled back and candidate stayed unapproved!
    const moveAfter = await read(world.posts.move.id);
    expect(moveAfter.scheduledAt?.toISOString()).toBe(
      moveBefore.scheduledAt?.toISOString(),
    );
    const cand = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: candidateWithQuestion.id },
      select: { approvedAt: true, plan: true },
    });
    expect(cand.approvedAt).toBeNull();
    expect(cmoApplyLogOf(cand.plan)?.state).toBe("undone");
  });

  it("rejects apply if an owner edits a main post or linked video copy during async verification (C2)", async () => {
    // Part 1: main post edited during ownerAuthorization.verify.
    const world = await seed();
    const outcome = await applyCmoChange({
      candidateId: world.candidateId,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
      ownerAuthorization: {
        ownerMessage: "Apply all changes to move, price, drop, and add.",
        verify: async () => {
          // Owner edits `price` while async Jev verification is in flight!
          await prisma.socialPost.update({
            where: { id: world.posts.price.id },
            data: {
              text: "Owner's fresh copy written during verify",
              revision: { increment: 1 },
            },
          });
          return { approved: true, costUsd: 0.00001 };
        },
      },
    });
    expect(outcome).toMatchObject({
      applied: false,
      reason: expect.stringContaining("changed while verifying"),
    });
    const priceAfter = await read(world.posts.price.id);
    expect(priceAfter.text).toBe("Owner's fresh copy written during verify");
    expect(priceAfter.revision).toBe(1);

    // Part 2: linked talking-video copy edited during ownerAuthorization.verify.
    const world2 = await seed();
    const talkingBase: CmoCalendarEntry = {
      ...entry("talk-v", 3, "linkedin"),
      format: "video",
      script: "Try our free tier today with zero setup.",
      presenter: "Ada",
      voice: "warm",
    };
    const talkingNext: CmoCalendarEntry = {
      ...talkingBase,
      script: "Try our $19 plan today with zero setup.",
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world2.baseId },
      data: { plan: jsonInput(plan([talkingBase])) },
      select: { updatedAt: true },
    });
    const videoMedia = [
      {
        fileUrl: "https://example.test/clip-c2.mp4",
        kind: "video",
        mimeType: "video/mp4",
        name: "clip-c2.mp4",
        pathname: "drive/users/apply/clip-c2.mp4",
        size: 1024,
      },
    ];
    await prisma.socialPost.create({
      data: {
        projectId: world2.projectId,
        workspaceId: world2.workspaceId,
        provider: "linkedin",
        text: "Spoken main v1",
        status: "DRAFT",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world2.ownerId,
        marketingStrategyId: world2.baseId,
        media: jsonInput(videoMedia),
        planning: jsonInput({
          id: "talk-v",
          title: "Piece talk-v",
          format: "video",
          script: talkingBase.script,
          presenter: "Ada",
          voice: "warm",
        }),
      },
    });
    const videoCopy = await prisma.socialPost.create({
      data: {
        projectId: world2.projectId,
        workspaceId: world2.workspaceId,
        provider: "x",
        text: "Spoken copy v1",
        status: "FAILED",
        lastError: "X rate limit",
        needsAttentionReason: "X rate limit",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world2.ownerId,
        marketingStrategyId: world2.baseId,
        media: jsonInput(videoMedia),
        planning: jsonInput({
          id: "talk-v@x",
          videoOf: "talk-v",
          title: "Piece talk-v",
          format: "video",
          script: talkingBase.script,
          presenter: "Ada",
          voice: "warm",
        }),
      },
      select: { id: true },
    });
    const cand2 = await prisma.marketingStrategy.create({
      data: {
        projectId: world2.projectId,
        plan: jsonInput(plan([talkingNext])),
      },
      select: { id: true },
    });
    const outcome2 = await applyCmoChange({
      candidateId: cand2.id,
      userId: world2.ownerId,
      expectedBase: {
        versionId: world2.baseId,
        updatedAt: baseRow.updatedAt.toISOString(),
      },
      ownerAuthorization: {
        ownerMessage: "Update the talking video script to mention $19.",
        verify: async () => {
          // Owner touches the FAILED video copy during verification!
          await prisma.socialPost.update({
            where: { id: videoCopy.id },
            data: { text: "Owner edited copy", revision: { increment: 1 } },
          });
          return { approved: true, costUsd: 0.00001 };
        },
      },
    });
    expect(outcome2).toMatchObject({
      applied: false,
      reason: expect.stringContaining("changed while verifying"),
    });
    const copyAfter = await read(videoCopy.id);
    expect(copyAfter.text).toBe("Owner edited copy");
    expect(copyAfter.media).toEqual(videoMedia);
    expect(copyAfter.status).toBe("FAILED");
  });

  it("refuses unattributed already-canceled posts in apply mode so rollback never un-cancels an owner's cancel (C3)", async () => {
    const world = await seed();
    const socialPosts = await import("@/services/social-posts.service");
    const realCancel = socialPosts.cancelSocialPost;
    const realPlan = socialPosts.planSocialPost;
    const cancelSpy = vi
      .spyOn(socialPosts, "cancelSocialPost")
      .mockImplementationOnce(async (input, tx) => {
        // Owner independently cancels `drop` (no applyOpId) right before apply calls cancel!
        await cancelSocialPost({
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          userId: world.ownerId,
          postId: world.posts.drop.id,
          revision: 0,
        });
        return realCancel(input, tx);
      });
    const planSpy = vi
      .spyOn(socialPosts, "planSocialPost")
      .mockImplementationOnce(async (input) => {
        const res = await realPlan(input);
        // Trigger a commit rollback so every attributed op gets undone.
        await prisma.marketingStrategy.update({
          where: { id: world.baseId },
          data: { updatedAt: new Date(Date.now() + 60_000) },
        });
        return res;
      });
    try {
      const outcome = await applyCmoChange({
        candidateId: world.candidateId,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: world.baseUpdatedAt,
        },
      });
      expect(outcome.applied).toBe(false);
    } finally {
      cancelSpy.mockRestore();
      planSpy.mockRestore();
    }
    // The owner's independent cancellation MUST remain CANCELED, never restored!
    const dropAfter = await read(world.posts.drop.id);
    expect(dropAfter.status).toBe("CANCELED");
    const cand = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.candidateId },
      select: { plan: true },
    });
    const dropOp = cmoApplyLogOf(cand.plan)?.ops.find(
      (op) => op.postId === world.posts.drop.id,
    );
    expect(dropOp?.state).toBe("refused");
  });

  it("refuses in-place saveCmoStrategy overwrite while the candidate's apply log is active (C4)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    await beginCmoChangeApply({
      candidateId: world.candidateId,
      baseVersionId: world.baseId,
      baseUpdatedAt: world.baseUpdatedAt,
      actorUserId: world.ownerId,
    });
    await recordCmoApplyOp(world.candidateId, {
      opId: randomUUID(),
      entryId: "move",
      kind: "move",
      postId: world.posts.move.id,
      prior: {
        status: "DRAFT",
        scheduledAt: new Date(`${day(2)}T09:00:00Z`).toISOString(),
        timezone: "UTC",
        text: "Words of move: Plans from $29 a month.",
        planning: null,
        socialConnectionId: null,
        revision: 0,
      },
      state: "done",
      after: { revision: 1, postId: null },
    });

    await expect(
      saveCmoStrategy(
        { sokoBotId: bot.id },
        { calendar: [entry("move", 8, "x")] },
        {
          part: "patch",
          candidateId: world.candidateId,
          baseVersionId: world.baseId,
        },
      ),
    ).rejects.toBeInstanceOf(CmoConflictError);

    // Active applyLog with its recorded op is still completely intact!
    const intact = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.candidateId },
      select: { plan: true },
    });
    expect(cmoApplyLogOf(intact.plan)?.state).toBe("applying");
    expect(cmoApplyLogOf(intact.plan)?.ops).toHaveLength(1);

    // Same protection while state === "undoing".
    await setCmoApplyState(world.candidateId, "undoing");
    await expect(
      saveCmoStrategy(
        { sokoBotId: bot.id },
        { calendar: [entry("move", 9, "x")] },
        {
          part: "patch",
          candidateId: world.candidateId,
          baseVersionId: world.baseId,
        },
      ),
    ).rejects.toBeInstanceOf(CmoConflictError);

    // Once terminal ("undone"), saveCmoStrategy creates a fresh candidate row
    // instead of wiping the historical candidate row's log.
    await setCmoApplyState(world.candidateId, "undone");
    const freshCand = await saveCmoStrategy(
      { sokoBotId: bot.id },
      { calendar: [entry("move", 9, "x")] },
      {
        part: "patch",
        candidateId: world.candidateId,
        baseVersionId: world.baseId,
      },
    );
    expect(freshCand.id).not.toBe(world.candidateId);
    const freshRow = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: freshCand.id },
      select: { plan: true },
    });
    expect(cmoApplyLogOf(freshRow.plan)).toBeNull();
  });

  it("logs, revision-binds, and restores FAILED talking-video copies on rollback and intent crash (C5a)", async () => {
    const world = await seed();
    const talkingBase: CmoCalendarEntry = {
      ...entry("talk-f", 3, "linkedin"),
      format: "video",
      script: "Try our free tier today with zero setup.",
      presenter: "Ada",
      voice: "warm",
    };
    const talkingChanged: CmoCalendarEntry = {
      ...talkingBase,
      script: "Try our paid plan today with zero setup.",
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([talkingBase])) },
      select: { updatedAt: true },
    });
    const videoMedia = [
      {
        fileUrl: "https://example.test/failed-copy.mp4",
        kind: "video",
        mimeType: "video/mp4",
        name: "failed-copy.mp4",
        pathname: "drive/users/apply/failed-copy.mp4",
        size: 2048,
      },
    ];
    const mainVideo = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "linkedin",
        text: "Spoken main v1",
        status: "DRAFT",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        marketingStrategyId: world.baseId,
        media: jsonInput(videoMedia),
        planning: jsonInput({
          id: "talk-f",
          title: "Piece talk-f",
          format: "video",
          script: talkingBase.script,
          presenter: "Ada",
          voice: "warm",
        }),
      },
      select: { id: true },
    });
    const failedCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "x",
        text: "Spoken failed copy v1",
        status: "FAILED",
        lastError: "Provider 503 during publish",
        needsAttentionReason: "Provider 503 during publish",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        marketingStrategyId: world.baseId,
        media: jsonInput(videoMedia),
        planning: jsonInput({
          id: "talk-f@x",
          videoOf: "talk-f",
          title: "Piece talk-f",
          format: "video",
          script: talkingBase.script,
          presenter: "Ada",
          voice: "warm",
        }),
      },
      select: { id: true },
    });
    const videoCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([talkingChanged])),
      },
      select: { id: true },
    });
    const copyBefore = await read(failedCopy.id);
    const socialPosts = await import("@/services/social-posts.service");
    const realPlan = socialPosts.planSocialPost;
    // Part 1: Full rollback restores FAILED copy's status, media, lastError, needsAttentionReason.
    const spy = vi
      .spyOn(socialPosts, "planSocialPost")
      .mockImplementationOnce(async (input) => {
        const res = await realPlan(input);
        await prisma.marketingStrategy.update({
          where: { id: world.baseId },
          data: { updatedAt: new Date(Date.now() + 60_000) },
        });
        return res;
      });
    try {
      const outcome = await applyCmoChange({
        candidateId: videoCandidate.id,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: baseRow.updatedAt.toISOString(),
        },
      });
      expect(outcome.applied).toBe(false);
    } finally {
      spy.mockRestore();
    }
    const copyAfter = await read(failedCopy.id);
    expect(copyAfter.status).toBe("FAILED");
    expect(copyAfter.media).toEqual(videoMedia);
    expect(copyAfter.lastError).toBe("Provider 503 during publish");
    expect(copyAfter.needsAttentionReason).toBe("Provider 503 during publish");
    expect(copyAfter.planning).toEqual(copyBefore.planning);

    // Part 2: Crash after planSocialPost writes FAILED copy BEFORE recording "done" receipt:
    // recoverStaleCmoApplies restores the FAILED copy from op.copyPriors!
    const staleAt = new Date(Date.now() - CMO_APPLY_STALE_MS - 60_000);
    const intentOpId = randomUUID();
    const mainNow = await read(mainVideo.id);
    const copyNow = await read(failedCopy.id);
    const crashCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([talkingChanged])),
      },
      select: { id: true },
    });
    const latestBase = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { updatedAt: true },
    });
    await beginCmoChangeApply({
      candidateId: crashCandidate.id,
      baseVersionId: world.baseId,
      baseUpdatedAt: latestBase.updatedAt.toISOString(),
      actorUserId: world.ownerId,
      now: staleAt,
    });
    await recordCmoApplyOp(
      crashCandidate.id,
      {
        opId: intentOpId,
        entryId: "talk-f",
        kind: "update",
        postId: mainVideo.id,
        prior: {
          status: mainNow.status,
          scheduledAt: mainNow.scheduledAt?.toISOString() ?? null,
          timezone: "UTC",
          text: mainNow.text,
          media: JSON.stringify(mainNow.media ?? []),
          planning: JSON.stringify(mainNow.planning),
          socialConnectionId: null,
          scheduledByUserId: mainNow.scheduledByUserId,
          scheduledByCoworkerId: mainNow.scheduledByCoworkerId,
          nextAttemptAt: mainNow.nextAttemptAt?.toISOString() ?? null,
          revision: mainNow.revision,
        },
        copyPriors: [
          {
            postId: failedCopy.id,
            status: copyNow.status,
            media: JSON.stringify(copyNow.media ?? []),
            planning: JSON.stringify(copyNow.planning),
            scheduledByUserId: copyNow.scheduledByUserId,
            scheduledByCoworkerId: copyNow.scheduledByCoworkerId,
            nextAttemptAt: copyNow.nextAttemptAt?.toISOString() ?? null,
            lastError: copyNow.lastError,
            needsAttentionReason: copyNow.needsAttentionReason,
            revision: copyNow.revision,
          },
        ],
        state: "intent",
      },
      staleAt,
    );
    // Simulate planSocialPost committing and process dying before recordCmoApplyOp("done"):
    await planSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      postId: mainVideo.id,
      revision: mainNow.revision,
      planning: {
        id: "talk-f",
        title: "Piece talk-f",
        format: "video",
        script: talkingChanged.script,
        presenter: "Ada",
        voice: "warm",
      },
      applyOpId: intentOpId,
      rewrite: true,
      expectedCopyRevisions: { [failedCopy.id]: copyNow.revision },
    });
    expect((await read(failedCopy.id)).status).toBe("DRAFT");
    expect((await read(failedCopy.id)).media).toEqual([]);

    const recovered = await recoverStaleCmoApplies(new Date());
    expect(recovered).toBeGreaterThanOrEqual(1);
    const recoveredCopy = await read(failedCopy.id);
    expect(recoveredCopy.status).toBe("FAILED");
    expect(recoveredCopy.media).toEqual(videoMedia);
    expect(recoveredCopy.lastError).toBe("Provider 503 during publish");
    expect(recoveredCopy.needsAttentionReason).toBe(
      "Provider 503 during publish",
    );
  });

  it("logs, revision-binds, and restores dependent quoting posts cascade-moved with a move op (C5b)", async () => {
    const world = await seed();
    const quoteOrigAt = new Date(`${day(2)}T11:00:00Z`);
    const quoteRetryAt = new Date(`${day(2)}T11:05:00Z`);
    const quote = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "x",
        text: "Quoting the main X post",
        status: "SCHEDULED",
        scheduledAt: quoteOrigAt,
        nextAttemptAt: quoteRetryAt,
        timezone: "UTC",
        creatorUserId: world.ownerId,
        scheduledByUserId: world.ownerId,
        socialConnectionId: world.xConnectionId,
        quotedPostId: world.posts.move.id,
      },
      select: { id: true },
    });
    const moveOrigAt = (await read(world.posts.move.id)).scheduledAt;
    const socialPosts = await import("@/services/social-posts.service");
    const realUpdate = socialPosts.updateSocialPost;
    let sawQuoteShifted: string | undefined;
    const spy = vi
      .spyOn(socialPosts, "updateSocialPost")
      .mockImplementationOnce(async (input, tx) => {
        const res = await realUpdate(input, tx);
        // Verify cascade actually shifted the quote to day(5) 11:00!
        sawQuoteShifted = (await read(quote.id)).scheduledAt?.toISOString();
        // Force rollback after move completes.
        await prisma.marketingStrategy.update({
          where: { id: world.baseId },
          data: { updatedAt: new Date(Date.now() + 60_000) },
        });
        return res;
      });
    try {
      const outcome = await applyCmoChange({
        candidateId: world.candidateId,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: world.baseUpdatedAt,
        },
      });
      expect(outcome.applied).toBe(false);
    } finally {
      spy.mockRestore();
    }
    expect(sawQuoteShifted).toBe(`${day(5)}T11:00:00.000Z`);
    // Rollback restored BOTH the main post AND the dependent quoting post!
    expect((await read(world.posts.move.id)).scheduledAt?.toISOString()).toBe(
      moveOrigAt?.toISOString(),
    );
    const quoteAfter = await read(quote.id);
    expect(quoteAfter.scheduledAt?.toISOString()).toBe(
      quoteOrigAt.toISOString(),
    );
    expect(quoteAfter.nextAttemptAt?.toISOString()).toBe(
      quoteRetryAt.toISOString(),
    );

    // Part 2: Concurrent owner edit on the dependent quote between intent and
    // Social's moveSocialPostQuotes causes 409 refusal (quote stays unmutated!).
    const freshBase = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { updatedAt: true },
    });
    const freshCand = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            entry("move", 5, "x"),
            ...BASE.filter((item) => item.id !== "move"),
          ]),
        ),
      },
      select: { id: true },
    });
    const bumpSpy = vi
      .spyOn(socialPosts, "updateSocialPost")
      .mockImplementationOnce(async (input, tx) => {
        await prisma.socialPost.update({
          where: { id: quote.id },
          data: {
            text: "Owner edited quote right before move",
            revision: { increment: 1 },
          },
        });
        return realUpdate(input, tx);
      });
    try {
      const outcome2 = await applyCmoChange({
        candidateId: freshCand.id,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: freshBase.updatedAt.toISOString(),
        },
      });
      expect(outcome2.applied).toBe(true);
      if (outcome2.applied) {
        expect(outcome2.refused).toEqual([
          expect.stringContaining("Dependent quoting post changed"),
        ]);
      }
    } finally {
      bumpSpy.mockRestore();
    }
    const quoteFinal = await read(quote.id);
    expect(quoteFinal.text).toBe("Owner edited quote right before move");
    expect(quoteFinal.scheduledAt?.toISOString()).toBe(
      quoteOrigAt.toISOString(),
    );
  });

  it("restores original scheduledByUserId and nextAttemptAt when rolling back a canceled SCHEDULED post (C6)", async () => {
    const world = await seed();
    const retryAt = new Date(`${day(4)}T09:15:00Z`);
    // Make `drop` an X SCHEDULED post scheduled by `ownerId` with a retry time,
    // then run apply + rollback as `adminId` (a DIFFERENT user).
    await prisma.socialPost.update({
      where: { id: world.posts.drop.id },
      data: {
        provider: "x",
        status: "SCHEDULED",
        socialConnectionId: world.xConnectionId,
        scheduledByUserId: world.ownerId,
        nextAttemptAt: retryAt,
      },
    });
    const socialPosts = await import("@/services/social-posts.service");
    const realCancel = socialPosts.cancelSocialPost;
    const spy = vi
      .spyOn(socialPosts, "cancelSocialPost")
      .mockImplementationOnce(async (input, tx) => {
        const res = await realCancel(input, tx);
        // Trigger rollback right after `drop` is canceled!
        await prisma.marketingStrategy.update({
          where: { id: world.baseId },
          data: { updatedAt: new Date(Date.now() + 60_000) },
        });
        return res;
      });
    try {
      const outcome = await applyCmoChange({
        candidateId: world.candidateId,
        userId: world.adminId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: world.baseUpdatedAt,
        },
      });
      expect(outcome.applied).toBe(false);
    } finally {
      spy.mockRestore();
    }
    const dropAfter = await read(world.posts.drop.id);
    expect(dropAfter.status).toBe("SCHEDULED");
    expect(dropAfter.scheduledByUserId).toBe(world.ownerId);
    expect(dropAfter.scheduledByUserId).not.toBe(world.adminId);
    expect(dropAfter.nextAttemptAt?.toISOString()).toBe(retryAt.toISOString());
  });

  it("aborts with base_changed and rolls back if answerMarketingStrategyQuestion mutates base mid-apply (C7)", async () => {
    const world = await seed();
    const baseWithQuestion = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput(
          marketingStrategyPlanSchema.parse({
            ...plan(BASE),
            questions: [
              {
                id: "q-base-tone",
                question: "Keep casual tone?",
                statement: "The brand keeps a casual tone.",
              },
            ],
          }),
        ),
      },
      select: { updatedAt: true },
    });
    const moveBefore = await read(world.posts.move.id);
    const socialPosts = await import("@/services/social-posts.service");
    const realUpdate = socialPosts.updateSocialPost;
    const spy = vi
      .spyOn(socialPosts, "updateSocialPost")
      .mockImplementationOnce(async (input, tx) => {
        const res = await realUpdate(input, tx);
        // Concurrent owner answer mutates `base` (takes only base's row lock!).
        await answerMarketingStrategyQuestion({
          projectId: world.projectId,
          strategyId: world.baseId,
          questionId: "q-base-tone",
          answer: "yes",
        });
        return res;
      });
    try {
      const outcome = await applyCmoChange({
        candidateId: world.candidateId,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: baseWithQuestion.updatedAt.toISOString(),
        },
      });
      expect(outcome).toMatchObject({
        applied: false,
        reason: expect.stringContaining("base_changed"),
      });
    } finally {
      spy.mockRestore();
    }
    // Move op rolled back, base stayed approved, candidate stayed unapproved!
    expect((await read(world.posts.move.id)).scheduledAt?.toISOString()).toBe(
      moveBefore.scheduledAt?.toISOString(),
    );
    const [baseAfter, candAfter] = await Promise.all([
      prisma.marketingStrategy.findUniqueOrThrow({
        where: { id: world.baseId },
        select: { approvedAt: true },
      }),
      prisma.marketingStrategy.findUniqueOrThrow({
        where: { id: world.candidateId },
        select: { approvedAt: true, plan: true },
      }),
    ]);
    expect(baseAfter.approvedAt).not.toBeNull();
    expect(candAfter.approvedAt).toBeNull();
    expect(cmoApplyLogOf(candAfter.plan)?.state).toBe("undone");
  });

  it("verifies, logs, and restores scheduled and draft dependent quotes when cancel rollback runs (C8a)", async () => {
    const world = await seed();
    // Make `drop` an X post so dependent quoting posts are flagged/failed on cancel.
    await prisma.socialPost.update({
      where: { id: world.posts.drop.id },
      data: { provider: "x", socialConnectionId: world.xConnectionId },
    });
    const qRetryAt = new Date(`${day(4)}T11:30:00Z`);
    const qSched = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "x",
        text: "Scheduled quote of drop",
        status: "SCHEDULED",
        scheduledAt: new Date(`${day(4)}T11:00:00Z`),
        nextAttemptAt: qRetryAt,
        timezone: "UTC",
        creatorUserId: world.ownerId,
        scheduledByUserId: world.ownerId,
        socialConnectionId: world.xConnectionId,
        quotedPostId: world.posts.drop.id,
      },
      select: { id: true },
    });
    const qDraft = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "x",
        text: "Draft quote of drop",
        status: "DRAFT",
        scheduledAt: new Date(`${day(4)}T12:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        quotedPostId: world.posts.drop.id,
      },
      select: { id: true },
    });
    const seenPostOps: string[] = [];
    let sawSchedFailed: string | undefined;
    let sawSchedRetryCleared: Date | null | undefined;
    const socialPosts = await import("@/services/social-posts.service");
    const realCancel = socialPosts.cancelSocialPost;
    const spy = vi
      .spyOn(socialPosts, "cancelSocialPost")
      .mockImplementationOnce(async (input, tx) => {
        const res = await realCancel(input, tx);
        const mid = await read(qSched.id);
        sawSchedFailed = mid.status;
        sawSchedRetryCleared = mid.nextAttemptAt;
        // Force commit rollback right after cancel succeeds!
        await prisma.marketingStrategy.update({
          where: { id: world.baseId },
          data: { updatedAt: new Date(Date.now() + 60_000) },
        });
        return res;
      });
    try {
      const outcome = await applyCmoChange({
        candidateId: world.candidateId,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: world.baseUpdatedAt,
        },
        ownerAuthorization: {
          ownerMessage: "Apply the requested plan updates including drop.",
          verify: async ({ candidateSummary }) => {
            seenPostOps.push(...candidateSummary.postOps);
            return { approved: true, costUsd: 0.00001 };
          },
        },
      });
      expect(outcome.applied).toBe(false);
    } finally {
      spy.mockRestore();
    }
    // Verifier saw BOTH dependent quotes on the cancel op!
    expect(seenPostOps).toContainEqual(
      expect.stringContaining(
        `also flags/fails dependent quotes: ${qSched.id} (SCHEDULED), ${qDraft.id} (DRAFT)`,
      ),
    );
    // Cancel did mark qSched FAILED with null retry during apply.
    expect(sawSchedFailed).toBe("FAILED");
    expect(sawSchedRetryCleared).toBeNull();
    // Rollback restored drop AND restored qSched to SCHEDULED + exact retry time + cleared warnings!
    expect((await read(world.posts.drop.id)).status).toBe("DRAFT");
    const schedAfter = await read(qSched.id);
    expect(schedAfter.status).toBe("SCHEDULED");
    expect(schedAfter.nextAttemptAt?.toISOString()).toBe(
      qRetryAt.toISOString(),
    );
    expect(schedAfter.lastError).toBeNull();
    expect(schedAfter.needsAttentionReason).toBeNull();
    const draftAfter = await read(qDraft.id);
    expect(draftAfter.status).toBe("DRAFT");
    expect(draftAfter.lastError).toBeNull();
    expect(draftAfter.needsAttentionReason).toBeNull();
  });

  it("refuses rewriting a linked video copy or moving a dependent quote added after verification (C8b)", async () => {
    const world = await seed();
    const talkingBase: CmoCalendarEntry = {
      ...entry("talk-b", 3, "linkedin"),
      format: "video",
      script: "Try our free tier today with zero setup.",
      presenter: "Ada",
      voice: "warm",
    };
    const talkingNext: CmoCalendarEntry = {
      ...talkingBase,
      script: "Try our paid plan today with zero setup.",
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput(plan([entry("move", 2, "x"), talkingBase])),
      },
      select: { updatedAt: true },
    });
    const videoMedia = [
      {
        fileUrl: "https://example.test/c8b.mp4",
        kind: "video",
        mimeType: "video/mp4",
        name: "c8b.mp4",
        pathname: "drive/users/apply/c8b.mp4",
        size: 1024,
      },
    ];
    await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "linkedin",
        text: "Spoken main v1",
        status: "DRAFT",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        marketingStrategyId: world.baseId,
        media: jsonInput(videoMedia),
        planning: jsonInput({
          id: "talk-b",
          title: "Piece talk-b",
          format: "video",
          script: talkingBase.script,
          presenter: "Ada",
          voice: "warm",
        }),
      },
    });
    const verifiedCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "x",
        text: "Verified copy v1",
        status: "DRAFT",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        marketingStrategyId: world.baseId,
        media: jsonInput(videoMedia),
        planning: jsonInput({
          id: "talk-b@x",
          videoOf: "talk-b",
          title: "Piece talk-b",
          format: "video",
          script: talkingBase.script,
          presenter: "Ada",
          voice: "warm",
        }),
      },
      select: { id: true },
    });
    const cand = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([entry("move", 5, "x"), talkingNext])),
      },
      select: { id: true },
    });

    let lateAddedCopyId: string | undefined;
    const socialPosts = await import("@/services/social-posts.service");
    const realUpdate = socialPosts.updateSocialPost;
    const spy = vi
      .spyOn(socialPosts, "updateSocialPost")
      .mockImplementationOnce(async (input, tx) => {
        const res = await realUpdate(input, tx);
        // After verification AND after Op 1 (move) runs, an owner adds a brand-new
        // videoOf copy that the verifier NEVER saw!
        const created = await prisma.socialPost.create({
          data: {
            projectId: world.projectId,
            workspaceId: world.workspaceId,
            provider: "tiktok",
            text: "Brand-new copy added after verify",
            status: "DRAFT",
            scheduledAt: new Date(`${day(3)}T09:00:00Z`),
            timezone: "UTC",
            creatorUserId: world.ownerId,
            marketingStrategyId: world.baseId,
            media: jsonInput(videoMedia),
            planning: jsonInput({
              id: "talk-b@tiktok",
              videoOf: "talk-b",
              title: "Piece talk-b",
              format: "video",
              script: talkingBase.script,
              presenter: "Ada",
              voice: "warm",
            }),
          },
          select: { id: true },
        });
        lateAddedCopyId = created.id;
        return res;
      });
    try {
      const outcome = await applyCmoChange({
        candidateId: cand.id,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: baseRow.updatedAt.toISOString(),
        },
        ownerAuthorization: {
          ownerMessage:
            "Move the X post to day 5 and update the talking video.",
          verify: async () => ({ approved: true, costUsd: 0.00001 }),
        },
      });
      expect(outcome.applied).toBe(true);
      if (outcome.applied) {
        // Op 2 (update talking video) was REFUSED with 409 because lateAddedCopy was never verified!
        expect(outcome.refused).toHaveLength(1);
      }
    } finally {
      spy.mockRestore();
    }
    expect(lateAddedCopyId).toBeDefined();
    // Both the verified copy AND the late-added unverified copy kept their media untouched!
    expect((await read(verifiedCopy.id)).media).toEqual(videoMedia);
    expect((await read(lateAddedCopyId!)).media).toEqual(videoMedia);
  });

  it("refuses canceling a post with 51 scheduled quotes before touching Social, and rolls back 50 quotes cleanly (C9a)", async () => {
    // Part 1: 51 scheduled quotes (> 50 cap) -> refused before any Social write, log stays readable.
    const world51 = await seed();
    await prisma.socialPost.update({
      where: { id: world51.posts.drop.id },
      data: { provider: "x", socialConnectionId: world51.xConnectionId },
    });
    const quotes51 = await Promise.all(
      Array.from({ length: 51 }, (_, index) =>
        prisma.socialPost.create({
          data: {
            projectId: world51.projectId,
            workspaceId: world51.workspaceId,
            provider: "x",
            text: `Quote ${index + 1} of drop51`,
            status: "SCHEDULED",
            scheduledAt: new Date(
              `${day(5)}T10:${String(index).padStart(2, "0")}:00Z`,
            ),
            nextAttemptAt: new Date(
              `${day(5)}T10:${String(index).padStart(2, "0")}:00Z`,
            ),
            timezone: "UTC",
            creatorUserId: world51.ownerId,
            scheduledByUserId: world51.ownerId,
            socialConnectionId: world51.xConnectionId,
            quotedPostId: world51.posts.drop.id,
          },
          select: { id: true },
        }),
      ),
    );
    const outcome51 = await applyCmoChange({
      candidateId: world51.candidateId,
      userId: world51.ownerId,
      expectedBase: {
        versionId: world51.baseId,
        updatedAt: world51.baseUpdatedAt,
      },
      ownerAuthorization: {
        ownerMessage: "Apply the requested plan updates including drop.",
        verify: async () => ({ approved: true, costUsd: 0.00001 }),
      },
    });
    expect(outcome51.applied).toBe(true);
    if (outcome51.applied) {
      expect(outcome51.refused).toContainEqual(
        expect.stringContaining("too many dependent quotes (51, max 50)"),
      );
    }
    // Source post was NOT canceled and all 51 quotes stayed SCHEDULED!
    expect((await read(world51.posts.drop.id)).status).toBe("DRAFT");
    const failed51 = await prisma.socialPost.count({
      where: {
        id: { in: quotes51.map((q) => q.id) },
        status: { not: "SCHEDULED" },
      },
    });
    expect(failed51).toBe(0);
    const cand51 = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world51.candidateId },
      select: { plan: true },
    });
    const log51 = cmoApplyLogOf(cand51.plan);
    expect(log51?.state).toBe("applied");
    expect(log51?.ops.find((op) => op.entryId === "drop")?.state).toBe(
      "refused",
    );

    // Part 2: exactly 50 scheduled quotes (at the cap) -> cancels, logs validly, and rollback restores all 50!
    const world50 = await seed();
    await prisma.socialPost.update({
      where: { id: world50.posts.drop.id },
      data: { provider: "x", socialConnectionId: world50.xConnectionId },
    });
    const quotes50 = await Promise.all(
      Array.from({ length: 50 }, (_, index) =>
        prisma.socialPost.create({
          data: {
            projectId: world50.projectId,
            workspaceId: world50.workspaceId,
            provider: "x",
            text: `Quote ${index + 1} of drop50`,
            status: "SCHEDULED",
            scheduledAt: new Date(
              `${day(5)}T11:${String(index).padStart(2, "0")}:00Z`,
            ),
            nextAttemptAt: new Date(
              `${day(5)}T11:${String(index).padStart(2, "0")}:00Z`,
            ),
            timezone: "UTC",
            creatorUserId: world50.ownerId,
            scheduledByUserId: world50.ownerId,
            socialConnectionId: world50.xConnectionId,
            quotedPostId: world50.posts.drop.id,
          },
          select: { id: true },
        }),
      ),
    );
    const socialPosts = await import("@/services/social-posts.service");
    const realCancel = socialPosts.cancelSocialPost;
    let sawAll50Failed = false;
    const spy = vi
      .spyOn(socialPosts, "cancelSocialPost")
      .mockImplementationOnce(async (input, tx) => {
        const res = await realCancel(input, tx);
        const failedMid = await prisma.socialPost.count({
          where: {
            id: { in: quotes50.map((q) => q.id) },
            status: "FAILED",
          },
        });
        sawAll50Failed = failedMid === 50;
        // Force rollback after cancel succeeds.
        await prisma.marketingStrategy.update({
          where: { id: world50.baseId },
          data: { updatedAt: new Date(Date.now() + 60_000) },
        });
        return res;
      });
    try {
      const outcome50 = await applyCmoChange({
        candidateId: world50.candidateId,
        userId: world50.ownerId,
        expectedBase: {
          versionId: world50.baseId,
          updatedAt: world50.baseUpdatedAt,
        },
        ownerAuthorization: {
          ownerMessage: "Apply the requested plan updates including drop.",
          verify: async () => ({ approved: true, costUsd: 0.00001 }),
        },
      });
      expect(outcome50.applied).toBe(false);
    } finally {
      spy.mockRestore();
    }
    expect(sawAll50Failed).toBe(true);
    expect((await read(world50.posts.drop.id)).status).toBe("DRAFT");
    const notRestored50 = await prisma.socialPost.count({
      where: {
        id: { in: quotes50.map((q) => q.id) },
        status: { not: "SCHEDULED" },
      },
    });
    expect(notRestored50).toBe(0);
    const cand50 = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world50.candidateId },
      select: { plan: true },
    });
    expect(cmoApplyLogOf(cand50.plan)?.state).toBe("undone");
  });

  it("preserves a newly attached quote during both rollback undo and swap compensation (C9b)", async () => {
    const socialPosts = await import("@/services/social-posts.service");
    const realCreate = socialPosts.createPlannedSocialPost;

    // Part 1: rollback undo after another writer attaches a scheduled quote to a newly created X draft.
    const worldUndo = await seed();
    const addXEntry = entry("add-x", 6, "x");
    const candUndo = await prisma.marketingStrategy.create({
      data: {
        projectId: worldUndo.projectId,
        plan: jsonInput(plan([...BASE, addXEntry])),
      },
      select: { id: true },
    });
    let createdDraftId: string | undefined;
    let attachedQuoteId: string | undefined;
    const undoSpy = vi
      .spyOn(socialPosts, "createPlannedSocialPost")
      .mockImplementationOnce(async (input) => {
        const created = await realCreate(input);
        createdDraftId = created.id;
        // Another writer attaches a scheduled quote (source revision stays unchanged!).
        const quote = await prisma.socialPost.create({
          data: {
            projectId: worldUndo.projectId,
            workspaceId: worldUndo.workspaceId,
            provider: "x",
            text: "Quote added after create",
            status: "SCHEDULED",
            scheduledAt: new Date(`${day(7)}T10:00:00Z`),
            nextAttemptAt: new Date(`${day(7)}T10:00:00Z`),
            timezone: "UTC",
            creatorUserId: worldUndo.ownerId,
            scheduledByUserId: worldUndo.ownerId,
            socialConnectionId: worldUndo.xConnectionId,
            quotedPostId: created.id,
          },
          select: { id: true },
        });
        attachedQuoteId = quote.id;
        // Trigger base conflict so apply rolls back.
        await prisma.marketingStrategy.update({
          where: { id: worldUndo.baseId },
          data: { updatedAt: new Date(Date.now() + 60_000) },
        });
        return created;
      });
    try {
      const res = await applyCmoChange({
        candidateId: candUndo.id,
        userId: worldUndo.ownerId,
        expectedBase: {
          versionId: worldUndo.baseId,
          updatedAt: worldUndo.baseUpdatedAt,
        },
      });
      expect(res.applied).toBe(false);
    } finally {
      undoSpy.mockRestore();
    }
    expect(createdDraftId).toBeDefined();
    expect(attachedQuoteId).toBeDefined();
    // Both the newly created draft AND the newly attached quote stay preserved (never CANCELED / FAILED)!
    expect((await read(createdDraftId!)).status).toBe("DRAFT");
    expect((await read(attachedQuoteId!)).status).toBe("SCHEDULED");
    const candUndoAfter = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: candUndo.id },
      select: { plan: true },
    });
    expect(cmoApplyLogOf(candUndoAfter.plan)?.state).toBe("undone");

    // Part 2: swap compensation when cancel of original post conflicts after a quote attaches to replacement.
    const worldSwap = await seed();
    const swapped = BASE.map((item) =>
      item.id === "drop" ? { ...item, channel: "x", date: day(6) } : item,
    );
    const candSwap = await prisma.marketingStrategy.create({
      data: {
        projectId: worldSwap.projectId,
        plan: jsonInput(plan(swapped)),
      },
      select: { id: true },
    });
    let swapReplacementId: string | undefined;
    let swapQuoteId: string | undefined;
    const swapSpy = vi
      .spyOn(socialPosts, "createPlannedSocialPost")
      .mockImplementationOnce(async (input) => {
        const created = await realCreate(input);
        swapReplacementId = created.id;
        // Attach a quote to the replacement draft AND bump original post revision to trigger 409 compensation.
        const quote = await prisma.socialPost.create({
          data: {
            projectId: worldSwap.projectId,
            workspaceId: worldSwap.workspaceId,
            provider: "x",
            text: "Quote on swap replacement",
            status: "SCHEDULED",
            scheduledAt: new Date(`${day(7)}T10:00:00Z`),
            nextAttemptAt: new Date(`${day(7)}T10:00:00Z`),
            timezone: "UTC",
            creatorUserId: worldSwap.ownerId,
            scheduledByUserId: worldSwap.ownerId,
            socialConnectionId: worldSwap.xConnectionId,
            quotedPostId: created.id,
          },
          select: { id: true },
        });
        swapQuoteId = quote.id;
        await prisma.socialPost.update({
          where: { id: worldSwap.posts.drop.id },
          data: { text: "Concurrent edit", revision: { increment: 1 } },
        });
        return created;
      });
    try {
      const res = await applyCmoChange({
        candidateId: candSwap.id,
        userId: worldSwap.ownerId,
        expectedBase: {
          versionId: worldSwap.baseId,
          updatedAt: worldSwap.baseUpdatedAt,
        },
      });
      expect(res.applied).toBe(false);
    } finally {
      swapSpy.mockRestore();
    }
    expect(swapReplacementId).toBeDefined();
    expect(swapQuoteId).toBeDefined();
    // Compensation refused to cancel the quoted replacement; quote stays SCHEDULED, original stays DRAFT!
    expect((await read(swapReplacementId!)).status).toBe("DRAFT");
    expect((await read(swapQuoteId!)).status).toBe("SCHEDULED");
    expect((await read(worldSwap.posts.drop.id)).status).toBe("DRAFT");
  });

  it("stops apply for re-verification when a verified post publishes during ownerAuthorization (C9c)", async () => {
    const world = await seed();
    let verifiedCount = 0;
    const outcome = await applyCmoChange({
      candidateId: world.candidateId,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
      ownerAuthorization: {
        ownerMessage: "Apply all four calendar changes.",
        verify: async ({ candidateSummary }) => {
          verifiedCount = candidateSummary.postOps.length;
          // Selected post publishes while verification is in flight.
          await prisma.socialPost.update({
            where: { id: world.posts.drop.id },
            data: { status: "PUBLISHED", publishedAt: new Date() },
          });
          return { approved: true, costUsd: 0.00001 };
        },
      },
    });
    expect(verifiedCount).toBe(4);
    expect(outcome).toMatchObject({
      applied: false,
      reason: "upcoming posts changed while verifying the owner's request",
    });
    // Base stayed approved, candidate stayed unapproved, and NONE of the other posts moved/rewrote!
    const [baseAfter, candAfter, moveAfter, priceAfter] = await Promise.all([
      prisma.marketingStrategy.findUniqueOrThrow({
        where: { id: world.baseId },
        select: { approvedAt: true },
      }),
      prisma.marketingStrategy.findUniqueOrThrow({
        where: { id: world.candidateId },
        select: { approvedAt: true, plan: true },
      }),
      read(world.posts.move.id),
      read(world.posts.price.id),
    ]);
    expect(baseAfter.approvedAt).not.toBeNull();
    expect(candAfter.approvedAt).toBeNull();
    expect(cmoApplyLogOf(candAfter.plan)?.state).toBe("undone");
    expect(moveAfter.scheduledAt?.toISOString()).toBe(
      `${day(2)}T09:00:00.000Z`,
    );
    expect(priceAfter.text).toContain("Words of price");
  });

  it("persists approved entry.draft wording on created and swapped Social drafts and enforces account-specific weighted X limits (C9d/C10a)", async () => {
    const world = await seed();
    const han140 = "测".repeat(140); // 280 weighted units on X -> fits Basic X
    const han141 = "测".repeat(141); // 282 weighted units on X -> exceeds Basic X (280)
    const swapXDraft = "Approved X replacement copy for the pricing swap.";

    // Part 1: Basic X account rejects 141 Han chars (282 weighted > 280) on both create and swap
    // without creating unschedulable drafts or canceling the swapped LinkedIn post.
    const overLimitPlan = plan([
      ...BASE.map((item) =>
        item.id === "drop"
          ? { ...item, channel: "x", date: day(6), draft: han141 }
          : item,
      ),
      {
        ...entry("add-han-141", 7, "x"),
        brief: "Short brief",
        draft: han141,
      },
    ]);
    const overCand = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(overLimitPlan) },
      select: { id: true },
    });
    const overOutcome = await applyCmoChange({
      candidateId: overCand.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
      ownerAuthorization: {
        ownerMessage: "Swap drop to X and add the Chinese X launch post.",
        verify: async () => ({ approved: true, costUsd: 0.00001 }),
      },
    });
    expect(overOutcome.applied).toBe(true);
    if (overOutcome.applied) {
      expect(overOutcome.receipts).toEqual([]);
      expect(overOutcome.refused).toHaveLength(2);
      expect(overOutcome.refused.every((line) => line.includes("280"))).toBe(
        true,
      );
    }
    const dropStillActive = await read(world.posts.drop.id);
    expect(dropStillActive.status).not.toBe("CANCELED");
    const badDrafts = await prisma.socialPost.findMany({
      where: { marketingStrategyId: overCand.id, text: han141 },
    });
    expect(badDrafts).toHaveLength(0);

    // Part 2: Basic X accepts 140 Han chars (280 weighted) verbatim on create and valid copy on swap,
    // and Social schedules the created draft cleanly.
    const world2 = await seed();
    const fitPlan = plan([
      ...BASE.map((item) =>
        item.id === "drop"
          ? { ...item, channel: "x", date: day(6), draft: swapXDraft }
          : item,
      ),
      {
        ...entry("add-han-140", 7, "x"),
        brief: "Short brief placeholder that should not replace approved draft",
        draft: han140,
      },
    ]);
    const fitCand = await prisma.marketingStrategy.create({
      data: { projectId: world2.projectId, plan: jsonInput(fitPlan) },
      select: { id: true },
    });
    const fitOutcome = await applyCmoChange({
      candidateId: fitCand.id,
      userId: world2.ownerId,
      expectedBase: {
        versionId: world2.baseId,
        updatedAt: world2.baseUpdatedAt,
      },
      ownerAuthorization: {
        ownerMessage: "Swap drop to X and add the 140-char Chinese X draft.",
        verify: async () => ({ approved: true, costUsd: 0.00001 }),
      },
    });
    expect(fitOutcome.applied).toBe(true);
    if (fitOutcome.applied) {
      expect(fitOutcome.refused).toEqual([]);
    }
    const createdPosts = await prisma.socialPost.findMany({
      where: { marketingStrategyId: fitCand.id, status: "DRAFT" },
      select: {
        id: true,
        text: true,
        revision: true,
        scheduledAt: true,
        planning: true,
      },
    });
    const added = createdPosts.find(
      (post) => (post.planning as { id?: string } | null)?.id === "add-han-140",
    );
    const swapped = createdPosts.find(
      (post) => (post.planning as { id?: string } | null)?.id === "drop",
    );
    expect(added?.text).toBe(han140);
    expect(swapped?.text).toBe(swapXDraft);
    const scheduledBasic = await scheduleSocialPost({
      projectId: world2.projectId,
      workspaceId: world2.workspaceId,
      organizationId: world2.organizationId,
      userId: world2.ownerId,
      postId: added!.id,
      revision: added!.revision,
      scheduledAt: added!.scheduledAt!,
    });
    expect(scheduledBasic.status).toBe("SCHEDULED");

    // Part 3: Premium X account accepts 141 Han chars (282 weighted <= 25,000) verbatim and schedules cleanly.
    const world3 = await seed();
    await prisma.projectSocialConnection.updateMany({
      where: { projectId: world3.projectId, provider: "x" },
      data: { subscriptionType: "Premium" },
    });
    const premPlan = plan([
      ...BASE,
      {
        ...entry("add-prem-141", 7, "x"),
        brief: "Short brief",
        draft: han141,
      },
    ]);
    const premCand = await prisma.marketingStrategy.create({
      data: { projectId: world3.projectId, plan: jsonInput(premPlan) },
      select: { id: true },
    });
    const premOutcome = await applyCmoChange({
      candidateId: premCand.id,
      userId: world3.ownerId,
      expectedBase: {
        versionId: world3.baseId,
        updatedAt: world3.baseUpdatedAt,
      },
      ownerAuthorization: {
        ownerMessage: "Add the 141-char Chinese X post on Premium.",
        verify: async () => ({ approved: true, costUsd: 0.00001 }),
      },
    });
    expect(premOutcome.applied).toBe(true);
    if (premOutcome.applied) {
      expect(premOutcome.refused).toEqual([]);
    }
    const premDraft = await prisma.socialPost.findFirstOrThrow({
      where: {
        marketingStrategyId: premCand.id,
        status: "DRAFT",
        text: han141,
      },
      select: { id: true, revision: true, scheduledAt: true },
    });
    const scheduledPrem = await scheduleSocialPost({
      projectId: world3.projectId,
      workspaceId: world3.workspaceId,
      organizationId: world3.organizationId,
      userId: world3.ownerId,
      postId: premDraft.id,
      revision: premDraft.revision,
      scheduledAt: premDraft.scheduledAt!,
    });
    expect(scheduledPrem.status).toBe("SCHEDULED");
  });

  it("preserves explicit approved caption matching brief verbatim through production read and clears it on rewrite (C10b)", async () => {
    const world = await seed();
    const verbatim = "Launch Starter at $29/mo with zero setup fees.";
    const nextPlan = plan([
      ...BASE,
      {
        ...entry("verbatim-x", 7, "x"),
        brief: verbatim,
        draft: verbatim,
      },
    ]);
    const cand = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(nextPlan) },
      select: { id: true },
    });
    const outcome = await applyCmoChange({
      candidateId: cand.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
      ownerAuthorization: {
        ownerMessage: "Add the X launch draft with that exact wording.",
        verify: async () => ({ approved: true, costUsd: 0.00001 }),
      },
    });
    expect(outcome.applied).toBe(true);
    if (outcome.applied) {
      expect(outcome.refused).toEqual([]);
    }

    const listed = await listMarketingStrategyPosts({
      id: cand.id,
      projectId: world.projectId,
    });
    const createdEntry = listed.find((item) => item.entryId === "verbatim-x");
    expect(createdEntry?.entry.status).toBe("draft");
    expect(createdEntry?.entry.draft).toBe(verbatim);
    expect(
      cmoWriterPieces([
        {
          ...createdEntry!.entry,
          media: createdEntry!.media.map((m) => m.fileUrl),
        },
      ]),
    ).toEqual([]);

    // Rewriting the post later clears textAuthored so production re-queues it for the writer.
    const postRow = await prisma.socialPost.findFirstOrThrow({
      where: {
        marketingStrategyId: cand.id,
        planning: { path: ["id"], equals: "verbatim-x" },
      },
      select: { id: true, revision: true },
    });
    await planSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      postId: postRow.id,
      revision: postRow.revision,
      planning: {
        id: "verbatim-x",
        title: "Piece verbatim-x",
        format: "post",
        brief: "Updated Starter pricing at $39/mo.",
      },
      applyOpId: randomUUID(),
      rewrite: true,
    });
    const listedAfterRewrite = await listMarketingStrategyPosts({
      id: cand.id,
      projectId: world.projectId,
    });
    const rewrittenEntry = listedAfterRewrite.find(
      (item) => item.entryId === "verbatim-x",
    );
    expect(rewrittenEntry?.entry.status).toBe("idea");
    expect(rewrittenEntry?.entry.draft).toBeUndefined();
    expect(
      cmoWriterPieces([
        {
          ...rewrittenEntry!.entry,
          media: rewrittenEntry!.media.map((m) => m.fileUrl),
        },
      ]),
    ).toHaveLength(1);
  });

  it("treats both clipped and legacy X placeholders as unwritten, marks explicit Social text edits authored while preserving media-only edits, and uses each draft's bound X tier on approval (C11a/C11b/C11c)", async () => {
    // C11a: Both a 140-Han clipped placeholder and a legacy 141-Han placeholder for a 141-Han brief
    // read as unwritten for both media scheduling (postWritten) and production (cmoWriterPieces).
    const world = await seed();
    const han141 = "测".repeat(141);
    const han140 = placeholderText({ title: "CN brief", brief: han141 }, "x");
    expect(han140).toBe("测".repeat(140));
    const clippedPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "x",
        text: han140,
        status: "DRAFT",
        scheduledAt: new Date(`${day(5)}T09:00:00Z`),
        creatorUserId: world.ownerId,
        marketingStrategyId: world.baseId,
        planning: jsonInput({
          id: "cn-clipped",
          title: "CN brief",
          format: "post",
          brief: han141,
        }),
      },
      select: { id: true, provider: true, text: true, planning: true },
    });
    const legacyPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "x",
        text: han141,
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T09:00:00Z`),
        creatorUserId: world.ownerId,
        marketingStrategyId: world.baseId,
        planning: jsonInput({
          id: "cn-legacy",
          title: "CN brief",
          format: "post",
          brief: han141,
        }),
      },
      select: { id: true, provider: true, text: true, planning: true },
    });
    expect(postWritten(clippedPost, planningMetaOf(clippedPost.planning))).toBe(
      false,
    );
    expect(postWritten(legacyPost, planningMetaOf(legacyPost.planning))).toBe(
      false,
    );
    const listedA = await listMarketingStrategyPosts({
      id: world.baseId,
      projectId: world.projectId,
    });
    for (const entryId of ["cn-clipped", "cn-legacy"]) {
      const found = listedA.find((item) => item.entryId === entryId);
      expect(found?.entry.status).toBe("idea");
      expect(found?.entry.draft).toBeUndefined();
      expect(
        cmoWriterPieces([
          { ...found!.entry, media: found!.media.map((m) => m.fileUrl) },
        ]),
      ).toHaveLength(1);
    }

    // C11b: On an unmarked planned draft, a non-text updateSocialPost edit keeps it unwritten,
    // an explicit text edit matching brief verbatim marks textAuthored: true, and a subsequent
    // non-text edit preserves textAuthored: true.
    const briefText = "Ship Starter at $29/mo with zero setup fees.";
    const unmarked = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "x",
        text: briefText,
        status: "DRAFT",
        scheduledAt: new Date(`${day(7)}T09:00:00Z`),
        creatorUserId: world.ownerId,
        marketingStrategyId: world.baseId,
        planning: jsonInput({
          id: "edit-verbatim",
          title: "Verbatim edit",
          format: "post",
          brief: briefText,
        }),
      },
      select: { id: true, revision: true },
    });
    const afterNonText = await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: unmarked.id,
      revision: unmarked.revision,
      firstComment: "Link in reply.",
    });
    const listedBeforeText = await listMarketingStrategyPosts({
      id: world.baseId,
      projectId: world.projectId,
    });
    const beforeTextEntry = listedBeforeText.find(
      (item) => item.entryId === "edit-verbatim",
    );
    expect(beforeTextEntry?.entry.status).toBe("idea");
    expect(
      cmoWriterPieces([
        {
          ...beforeTextEntry!.entry,
          media: beforeTextEntry!.media.map((m) => m.fileUrl),
        },
      ]),
    ).toHaveLength(1);

    const afterExplicitText = await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: unmarked.id,
      revision: afterNonText.revision,
      text: briefText,
    });
    const afterFollowupNonText = await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: unmarked.id,
      revision: afterExplicitText.revision,
      firstComment: "Updated link in reply.",
    });
    expect(afterFollowupNonText.revision).toBe(afterExplicitText.revision + 1);
    const listedAfterText = await listMarketingStrategyPosts({
      id: world.baseId,
      projectId: world.projectId,
    });
    const afterTextEntry = listedAfterText.find(
      (item) => item.entryId === "edit-verbatim",
    );
    expect(afterTextEntry?.entry.status).toBe("draft");
    expect(afterTextEntry?.entry.draft).toBe(briefText);
    expect(
      cmoWriterPieces([
        {
          ...afterTextEntry!.entry,
          media: afterTextEntry!.media.map((m) => m.fileUrl),
        },
      ]),
    ).toEqual([]);

    // C11c: With an older Premium X account and a newer Basic X account, planMarketingStrategyPosts
    // applies the existing draft's own bound Basic X tier (280 weighted -> 140 Han) so scheduling succeeds.
    const world2 = await seed();
    await prisma.projectSocialConnection.updateMany({
      where: { projectId: world2.projectId, provider: "x" },
      data: { subscriptionType: "Premium" },
    });
    const basicSuffix = randomUUID().slice(0, 8);
    const basicX = await prisma.projectSocialConnection.create({
      data: {
        projectId: world2.projectId,
        provider: "x",
        status: "active",
        subscriptionType: null,
        externalAccountId: `x-basic-${basicSuffix}`,
        externalHandle: `basic_${basicSuffix}`,
        composioConnectedAccountId: `ca-basic-x-${basicSuffix}`,
        activeExternalAccountKey: `x:x-basic-${basicSuffix}`,
        connectorUserId: `sokosumi:user:${world2.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    await prisma.socialPost.update({
      where: { id: world2.posts.keep.id },
      data: {
        socialConnectionId: basicX.id,
        status: "DRAFT",
      },
    });
    await planMarketingStrategyPosts(prisma, {
      version: { id: world2.baseId, projectId: world2.projectId },
      workspaceId: world2.workspaceId,
      entries: [
        {
          ...entry("keep", 5, "x"),
          draft: han141,
        },
      ],
      creator: { userId: world2.ownerId },
    });
    const updatedKeep = await prisma.socialPost.findUniqueOrThrow({
      where: { id: world2.posts.keep.id },
      select: { id: true, text: true, revision: true, scheduledAt: true },
    });
    expect(updatedKeep.text).toBe("测".repeat(140));
    const scheduledKeep = await scheduleSocialPost({
      projectId: world2.projectId,
      workspaceId: world2.workspaceId,
      organizationId: world2.organizationId,
      userId: world2.ownerId,
      postId: updatedKeep.id,
      revision: updatedKeep.revision,
      scheduledAt: updatedKeep.scheduledAt!,
    });
    expect(scheduledKeep.status).toBe("SCHEDULED");
  });

  it("preserves unwritten status when adding or replacing briefs and keeps comment-only saves unwritten (C12a/C12b)", async () => {
    const world = await seed();

    // C12a(1): Title-only draft created by planMarketingStrategyPosts stays unwritten when
    // a brief is added on a second call, and again when that brief is replaced on a third call.
    const titleOnlyEntry: CmoCalendarEntry = {
      id: "title-then-brief",
      date: day(6),
      time: "09:00",
      channel: "linkedin",
      format: "post",
      title: "Launch announcement",
      status: "draft",
    };
    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [titleOnlyEntry],
      creator: { userId: world.ownerId },
    });
    const afterTitleOnly = await prisma.socialPost.findFirstOrThrow({
      where: {
        marketingStrategyId: world.baseId,
        planning: { path: ["id"], equals: "title-then-brief" },
      },
      select: { id: true, provider: true, text: true, planning: true },
    });
    expect(afterTitleOnly.text).toBe("Launch announcement");
    expect(
      postWritten(afterTitleOnly, planningMetaOf(afterTitleOnly.planning)),
    ).toBe(false);

    const addedBrief = "Explain the new Starter tier and zero setup fees.";
    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [{ ...titleOnlyEntry, brief: addedBrief }],
      creator: { userId: world.ownerId },
    });
    const afterBriefAdded = await prisma.socialPost.findUniqueOrThrow({
      where: { id: afterTitleOnly.id },
      select: { id: true, provider: true, text: true, planning: true },
    });
    expect(afterBriefAdded.text).toBe(addedBrief);
    expect(
      planningMetaOf(afterBriefAdded.planning)?.textAuthored,
    ).toBeUndefined();
    expect(
      postWritten(afterBriefAdded, planningMetaOf(afterBriefAdded.planning)),
    ).toBe(false);

    const replacedBrief = "Highlight annual billing savings and team seats.";
    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [{ ...titleOnlyEntry, brief: replacedBrief }],
      creator: { userId: world.ownerId },
    });
    const afterBriefReplaced = await prisma.socialPost.findUniqueOrThrow({
      where: { id: afterTitleOnly.id },
      select: {
        id: true,
        provider: true,
        text: true,
        revision: true,
        planning: true,
      },
    });
    expect(afterBriefReplaced.text).toBe(replacedBrief);
    expect(
      planningMetaOf(afterBriefReplaced.planning)?.textAuthored,
    ).toBeUndefined();
    expect(
      postWritten(
        afterBriefReplaced,
        planningMetaOf(afterBriefReplaced.planning),
      ),
    ).toBe(false);

    const listedUnwritten = await listMarketingStrategyPosts({
      id: world.baseId,
      projectId: world.projectId,
    });
    const unwrittenEntry = listedUnwritten.find(
      (item) => item.entryId === "title-then-brief",
    );
    expect(unwrittenEntry?.entry.status).toBe("idea");
    expect(unwrittenEntry?.entry.draft).toBeUndefined();
    expect(
      cmoWriterPieces([
        {
          ...unwrittenEntry!.entry,
          media: unwrittenEntry!.media.map((m) => m.fileUrl),
        },
      ]),
    ).toHaveLength(1);

    // C12a(2): Legacy title-only draft (without textAuthored in planning JSON) also stays
    // unwritten when a brief is added.
    const legacyTitleOnly = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "linkedin",
        text: "Legacy title only",
        status: "DRAFT",
        scheduledAt: new Date(`${day(7)}T09:00:00Z`),
        creatorUserId: world.ownerId,
        marketingStrategyId: world.baseId,
        planning: jsonInput({
          id: "legacy-title-only",
          title: "Legacy title only",
          format: "post",
        }),
      },
      select: { id: true },
    });
    const legacyNewBrief = "Fresh brief added to legacy title-only post.";
    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [
        {
          id: "legacy-title-only",
          date: day(7),
          time: "09:00",
          channel: "linkedin",
          format: "post",
          title: "Legacy title only",
          brief: legacyNewBrief,
          status: "draft",
        },
      ],
      creator: { userId: world.ownerId },
    });
    const afterLegacyBrief = await prisma.socialPost.findUniqueOrThrow({
      where: { id: legacyTitleOnly.id },
      select: { id: true, provider: true, text: true, planning: true },
    });
    expect(afterLegacyBrief.text).toBe(legacyNewBrief);
    expect(
      planningMetaOf(afterLegacyBrief.planning)?.textAuthored,
    ).toBeUndefined();
    expect(
      postWritten(afterLegacyBrief, planningMetaOf(afterLegacyBrief.planning)),
    ).toBe(false);

    // C12b: Comment-only updateSocialPost (omitting text, as Web composer now sends) keeps
    // a planned LinkedIn draft unwritten, while an intentional verbatim caption
    // update marks textAuthored: true and survives subsequent brief updates.
    const afterCommentOnly = await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: afterBriefReplaced.id,
      revision: afterBriefReplaced.revision,
      firstComment: "Read the full breakdown in the comments.",
    });
    const rowAfterCommentOnly = await prisma.socialPost.findUniqueOrThrow({
      where: { id: afterBriefReplaced.id },
      select: { id: true, provider: true, text: true, planning: true },
    });
    expect(
      planningMetaOf(rowAfterCommentOnly.planning)?.textAuthored,
    ).toBeUndefined();
    expect(
      postWritten(
        rowAfterCommentOnly,
        planningMetaOf(rowAfterCommentOnly.planning),
      ),
    ).toBe(false);

    await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: afterBriefReplaced.id,
      revision: afterCommentOnly.revision,
      text: replacedBrief,
      firstComment: "Read the full breakdown in the comments.",
    });
    const rowAfterVerbatimSave = await prisma.socialPost.findUniqueOrThrow({
      where: { id: afterBriefReplaced.id },
      select: { id: true, provider: true, text: true, planning: true },
    });
    expect(planningMetaOf(rowAfterVerbatimSave.planning)?.textAuthored).toBe(
      true,
    );
    expect(
      postWritten(
        rowAfterVerbatimSave,
        planningMetaOf(rowAfterVerbatimSave.planning),
      ),
    ).toBe(true);

    // Subsequent planning brief change on the now-authored draft preserves the written copy.
    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [
        { ...titleOnlyEntry, brief: "Different brief after caption authored." },
      ],
      creator: { userId: world.ownerId },
    });
    const rowAfterAuthoredBriefEdit = await prisma.socialPost.findUniqueOrThrow(
      {
        where: { id: afterBriefReplaced.id },
        select: { id: true, provider: true, text: true, planning: true },
      },
    );
    expect(rowAfterAuthoredBriefEdit.text).toBe(replacedBrief);
    expect(
      planningMetaOf(rowAfterAuthoredBriefEdit.planning)?.textAuthored,
    ).toBe(true);
    expect(
      postWritten(
        rowAfterAuthoredBriefEdit,
        planningMetaOf(rowAfterAuthoredBriefEdit.planning),
      ),
    ).toBe(true);
  });

  it("preserves concurrent owner captions, explicit linked-copy captions, and destination placeholder state on PG16 (C13)", async () => {
    const world = await seed();

    // C13a: Concurrent owner caption saved at rev 1 MUST survive a rev-0 brief refresh.
    const raceEntry = entry("c13-race", 4, "linkedin", "Initial brief v1");
    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [raceEntry],
      creator: { userId: world.ownerId },
    });
    const racePost = await prisma.socialPost.findFirstOrThrow({
      where: {
        marketingStrategyId: world.baseId,
        planning: { path: ["id"], equals: "c13-race" },
      },
      select: { id: true, revision: true },
    });
    expect(racePost.revision).toBe(0);

    // Intercept the first updateMany so an owner caption commits at rev 1 right between
    // planMarketingStrategyPosts' initial findMany (rev 0) and its conditional write.
    let injectedConcurrentEdit = false;
    const txProxy = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === "socialPost") {
          return new Proxy(target.socialPost, {
            get(spTarget, spProp, spReceiver) {
              if (spProp === "updateMany") {
                return async (
                  ...args: Parameters<typeof target.socialPost.updateMany>
                ) => {
                  if (!injectedConcurrentEdit) {
                    injectedConcurrentEdit = true;
                    await updateSocialPost({
                      projectId: world.projectId,
                      workspaceId: world.workspaceId,
                      organizationId: world.organizationId,
                      userId: world.ownerId,
                      postId: racePost.id,
                      revision: racePost.revision,
                      text: "Owner caption saved mid-refresh.",
                    });
                  }
                  return spTarget.updateMany(...args);
                };
              }
              return Reflect.get(spTarget, spProp, spReceiver);
            },
          });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    await planMarketingStrategyPosts(txProxy, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [{ ...raceEntry, brief: "Refreshed brief v2" }],
      creator: { userId: world.ownerId },
    });
    const raceAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: racePost.id },
      select: { text: true, revision: true, provider: true, planning: true },
    });
    expect(raceAfter.revision).toBe(2);
    expect(raceAfter.text).toBe("Owner caption saved mid-refresh.");
    expect(planningMetaOf(raceAfter.planning)).toMatchObject({
      brief: "Refreshed brief v2",
      textAuthored: true,
    });
    expect(postWritten(raceAfter, planningMetaOf(raceAfter.planning))).toBe(
      true,
    );

    // C13b: Saving an Instagram source video + explicit TikTok copy caption in one pieces batch
    // keeps the explicit TikTok caption instead of overwriting it with the source brief.
    const igVideo: CmoCalendarEntry = {
      ...entry("c13-vid", 5, "instagram", "Initial video brief"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Ship faster with one shared calendar.",
      alsoOn: ["tiktok"],
    };
    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [igVideo],
      creator: { userId: world.ownerId },
    });
    const ttCopy = await prisma.socialPost.findFirstOrThrow({
      where: {
        marketingStrategyId: world.baseId,
        planning: { path: ["videoOf"], equals: "c13-vid" },
      },
      select: { id: true },
    });
    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [
        { ...igVideo, brief: "Updated source brief" },
        {
          ...igVideo,
          id: ttCopy.id,
          channel: "tiktok",
          format: "video",
          alsoOn: undefined,
          draft: "Explicit TikTok caption kept intact.",
        },
      ],
      creator: { userId: world.ownerId },
    });
    const ttAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: ttCopy.id },
      select: { text: true, provider: true, planning: true },
    });
    expect(ttAfter.text).toBe("Explicit TikTok caption kept intact.");
    expect(planningMetaOf(ttAfter.planning)?.textAuthored).toBe(true);
    expect(postWritten(ttAfter, planningMetaOf(ttAfter.planning))).toBe(true);

    // C13c: Moving a Basic X placeholder draft (140 Han chars from 141-Han brief) to LinkedIn
    // without sending text keeps it unwritten and regenerates the LinkedIn placeholder.
    const liConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "linkedin",
        externalAccountId: `li-c13-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_c13",
        composioConnectedAccountId: `ca-li-c13-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `linkedin:c13:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const han141 = "汉".repeat(141);
    const xHanEntry = entry("c13-x-han", 6, "x", han141);
    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [xHanEntry],
      creator: { userId: world.ownerId },
    });
    const xHanPost = await prisma.socialPost.findFirstOrThrow({
      where: {
        marketingStrategyId: world.baseId,
        planning: { path: ["id"], equals: "c13-x-han" },
      },
      select: {
        id: true,
        text: true,
        provider: true,
        revision: true,
        planning: true,
      },
    });
    expect(xHanPost.text).toBe("汉".repeat(140));
    expect(postWritten(xHanPost, planningMetaOf(xHanPost.planning))).toBe(
      false,
    );

    const movedToLinkedIn = await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: xHanPost.id,
      revision: xHanPost.revision,
      socialConnectionId: liConn.id,
    });
    const movedRow = await prisma.socialPost.findUniqueOrThrow({
      where: { id: movedToLinkedIn.id },
      select: { provider: true, text: true, planning: true },
    });
    expect(movedRow.provider).toBe("linkedin");
    expect(movedRow.text).toBe(han141);
    expect(planningMetaOf(movedRow.planning)?.textAuthored).toBeUndefined();
    expect(postWritten(movedRow, planningMetaOf(movedRow.planning))).toBe(
      false,
    );

    // Moving an authored X draft to LinkedIn without sending text preserves its authored copy.
    const authoredX = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: world.xConnectionId,
        provider: "x",
        text: "Owner authored short X copy.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T10:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "c13-x-authored",
          title: "Authored X",
          format: "post",
          brief: han141,
          textAuthored: true,
        }),
      },
      select: { id: true, revision: true },
    });
    await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: authoredX.id,
      revision: authoredX.revision,
      socialConnectionId: liConn.id,
    });
    const movedAuthored = await prisma.socialPost.findUniqueOrThrow({
      where: { id: authoredX.id },
      select: { provider: true, text: true, planning: true },
    });
    expect(movedAuthored.provider).toBe("linkedin");
    expect(movedAuthored.text).toBe("Owner authored short X copy.");
    expect(
      postWritten(movedAuthored, planningMetaOf(movedAuthored.planning)),
    ).toBe(true);
  });

  it("protects concurrent caption edits, replacement strategies, copy removal retries, long video copy IDs, network switches, and scheduled brief refreshes (C14)", async () => {
    const world = await seed();
    const liConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "linkedin",
        externalAccountId: `li-c14-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_c14_li",
        composioConnectedAccountId: `ca-li-c14-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `linkedin:c14:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });

    // Helper: runs `onRead` right after planMarketingStrategyPosts reads existing posts.
    function dbWithPostReadHook(onRead: () => Promise<void>) {
      let fired = false;
      return new Proxy(prisma, {
        get(target, prop) {
          if (prop === "socialPost") {
            return new Proxy(target.socialPost, {
              get(spTarget, spProp) {
                if (spProp === "findMany") {
                  return async (
                    args: Parameters<typeof target.socialPost.findMany>[0],
                  ) => {
                    const rows = await spTarget.findMany(args);
                    if (!fired) {
                      fired = true;
                      await onRead();
                    }
                    return rows;
                  };
                }
                return Reflect.get(spTarget, spProp);
              },
            });
          }
          return Reflect.get(target, prop);
        },
      });
    }

    // 1. Authored caption A -> concurrent updateSocialPost saves B -> pieces save carrying A keeps B.
    const postAuthored = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: liConn.id,
        provider: "linkedin",
        text: "Caption A",
        status: "DRAFT",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "c14-authored",
          title: "Authored piece",
          format: "post",
          brief: "Brief v1",
          textAuthored: true,
        }),
      },
      select: { id: true, revision: true },
    });
    await planMarketingStrategyPosts(
      dbWithPostReadHook(async () => {
        await updateSocialPost({
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          organizationId: world.organizationId,
          userId: world.ownerId,
          postId: postAuthored.id,
          revision: postAuthored.revision,
          text: "Caption B saved concurrently.",
        });
      }),
      {
        version: { id: world.baseId, projectId: world.projectId },
        workspaceId: world.workspaceId,
        entries: [
          {
            ...entry("c14-authored", 3, "linkedin", "Brief v2"),
            draft: "Caption A",
            status: "draft",
          },
        ],
        creator: { userId: world.ownerId },
      },
    );
    const authoredAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: postAuthored.id },
      select: { text: true, revision: true, planning: true },
    });
    expect(authoredAfter.revision).toBe(2);
    expect(authoredAfter.text).toBe("Caption B saved concurrently.");
    expect(planningMetaOf(authoredAfter.planning)).toMatchObject({
      brief: "Brief v2",
      textAuthored: true,
    });

    // 3. Concurrent edit during video-copy removal retries and cancels the copy (never stays SCHEDULED).
    const talkingParent: CmoCalendarEntry = {
      ...entry("c14-talk", 4, "instagram", "Initial talking brief"),
      format: "talking_video",
      script: "Ship on time every week.",
      presenter: "maya",
      voice: "Sarah",
      alsoOn: ["linkedin"],
    };
    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [talkingParent],
      creator: { userId: world.ownerId },
    });
    const liCopy = await prisma.socialPost.findFirstOrThrow({
      where: {
        marketingStrategyId: world.baseId,
        planning: { path: ["videoOf"], equals: "c14-talk" },
      },
      select: { id: true, revision: true },
    });
    const scheduledCopy = await scheduleSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: liCopy.id,
      revision: liCopy.revision,
      socialConnectionId: liConn.id,
      scheduledAt: new Date(`${day(4)}T12:00:00Z`),
      timezone: "UTC",
    });
    expect(scheduledCopy.status).toBe("SCHEDULED");
    await planMarketingStrategyPosts(
      dbWithPostReadHook(async () => {
        await updateSocialPost({
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          organizationId: world.organizationId,
          userId: world.ownerId,
          postId: liCopy.id,
          revision: scheduledCopy.revision,
          text: "Concurrently edited scheduled copy.",
        });
      }),
      {
        version: { id: world.baseId, projectId: world.projectId },
        workspaceId: world.workspaceId,
        entries: [{ ...talkingParent, alsoOn: [] }],
        creator: { userId: world.ownerId },
      },
    );
    const copyAfterCancel = await prisma.socialPost.findUniqueOrThrow({
      where: { id: liCopy.id },
      select: { status: true, revision: true },
    });
    expect(copyAfterCancel.status).toBe("CANCELED");
    expect(copyAfterCancel.revision).toBe(scheduledCopy.revision + 2);

    // 4. Two 62-char video IDs sharing 57-char prefix both receive distinct TikTok drafts.
    const longPrefix = "v".repeat(57);
    const longIdA = `${longPrefix}alpha`;
    const longIdB = `${longPrefix}bravo`;
    const makeLongVideo = (id: string): CmoCalendarEntry => ({
      ...entry(id, 5, "instagram", `Brief ${id.slice(-5)}`),
      format: "reel",
      shortFormat: "voiceover",
      script: `Script for long video ${id.slice(-5)} with clear hook.`,
      alsoOn: ["tiktok"],
    });
    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [makeLongVideo(longIdA), makeLongVideo(longIdB)],
      creator: { userId: world.ownerId },
    });
    const longCopies = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: world.baseId,
        provider: "tiktok",
      },
      select: { id: true, planning: true },
    });
    const copyByParent = new Map(
      longCopies
        .map((row) => {
          const p = row.planning as { id?: string; videoOf?: string } | null;
          return p?.videoOf ? ([p.videoOf, p.id ?? ""] as const) : null;
        })
        .filter((pair): pair is readonly [string, string] => pair !== null),
    );
    expect(copyByParent.has(longIdA)).toBe(true);
    expect(copyByParent.has(longIdB)).toBe(true);
    expect(copyByParent.get(longIdA)).not.toBe(copyByParent.get(longIdB));
    expect(copyByParent.get(longIdA)!.length).toBeLessThanOrEqual(64);
    expect(copyByParent.get(longIdB)!.length).toBeLessThanOrEqual(64);

    // 5. Network switches preserve caption ownership on BOTH updateSocialPost and scheduleSocialPost.
    const han141 = "汉".repeat(141);
    const han140 = "汉".repeat(140);
    // 5a: Legacy authored 140-Han LinkedIn caption (against 141-Han brief, no textAuthored) moved to Basic X via updateSocialPost.
    const legacyAuthoredUpdate = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: liConn.id,
        provider: "linkedin",
        text: han140,
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "c14-legacy-upd",
          title: "Legacy authored",
          format: "post",
          brief: han141,
        }),
      },
      select: { id: true, revision: true },
    });
    await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: legacyAuthoredUpdate.id,
      revision: legacyAuthoredUpdate.revision,
      socialConnectionId: world.xConnectionId,
    });
    const legacyUpdAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: legacyAuthoredUpdate.id },
      select: { provider: true, text: true, planning: true },
    });
    expect(legacyUpdAfter.provider).toBe("x");
    expect(legacyUpdAfter.text).toBe(han140);
    expect(planningMetaOf(legacyUpdAfter.planning)?.textAuthored).toBe(true);
    expect(
      postWritten(legacyUpdAfter, planningMetaOf(legacyUpdAfter.planning)),
    ).toBe(true);

    // 5b: Legacy authored 140-Han LinkedIn caption scheduled directly onto Basic X via scheduleSocialPost.
    const legacyAuthoredSched = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: liConn.id,
        provider: "linkedin",
        text: han140,
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T10:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "c14-legacy-sched",
          title: "Legacy authored sched",
          format: "post",
          brief: han141,
        }),
      },
      select: { id: true, revision: true },
    });
    await scheduleSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: legacyAuthoredSched.id,
      revision: legacyAuthoredSched.revision,
      socialConnectionId: world.xConnectionId,
      scheduledAt: new Date(`${day(6)}T11:00:00Z`),
      timezone: "UTC",
    });
    const legacySchedAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: legacyAuthoredSched.id },
      select: { provider: true, text: true, planning: true },
    });
    expect(legacySchedAfter.provider).toBe("x");
    expect(legacySchedAfter.text).toBe(han140);
    expect(planningMetaOf(legacySchedAfter.planning)?.textAuthored).toBe(true);
    expect(
      postWritten(legacySchedAfter, planningMetaOf(legacySchedAfter.planning)),
    ).toBe(true);

    // 5c: Basic X 140-Han placeholder scheduled directly onto LinkedIn regenerates 141-Han LinkedIn placeholder and stays unwritten.
    const xPlaceholderSched = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: world.xConnectionId,
        provider: "x",
        text: han140,
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T12:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "c14-x-ph-sched",
          title: "X placeholder sched",
          format: "post",
          brief: han141,
        }),
      },
      select: { id: true, revision: true },
    });
    await scheduleSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: xPlaceholderSched.id,
      revision: xPlaceholderSched.revision,
      socialConnectionId: liConn.id,
      scheduledAt: new Date(`${day(6)}T13:00:00Z`),
      timezone: "UTC",
    });
    const xPhSchedAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: xPlaceholderSched.id },
      select: { provider: true, text: true, planning: true },
    });
    expect(xPhSchedAfter.provider).toBe("linkedin");
    expect(xPhSchedAfter.text).toBe(han141);
    expect(
      postWritten(xPhSchedAfter, planningMetaOf(xPhSchedAfter.planning)),
    ).toBe(false);

    // 5d: Untouched 141-Han LinkedIn placeholder moved to Basic X via updateSocialPost without text shortens cleanly and stays unwritten.
    const liPlaceholderMove = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: liConn.id,
        provider: "linkedin",
        text: han141,
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T14:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "c14-li-ph-move",
          title: "LI placeholder move",
          format: "post",
          brief: han141,
        }),
      },
      select: { id: true, revision: true },
    });
    await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: liPlaceholderMove.id,
      revision: liPlaceholderMove.revision,
      socialConnectionId: world.xConnectionId,
    });
    const liPhMoveAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: liPlaceholderMove.id },
      select: { provider: true, text: true, planning: true },
    });
    expect(liPhMoveAfter.provider).toBe("x");
    expect(liPhMoveAfter.text).toBe(han140);
    expect(
      postWritten(liPhMoveAfter, planningMetaOf(liPhMoveAfter.planning)),
    ).toBe(false);

    // 6. Brief refresh on a scheduled unwritten draft keeps fixed text and persists textAuthored: false.
    const schedUnwritten = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: liConn.id,
        provider: "linkedin",
        text: "Old scheduled planning brief.",
        status: "SCHEDULED",
        scheduledAt: new Date(`${day(7)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        scheduledByUserId: world.ownerId,
        planning: jsonInput({
          id: "c14-sched-unwritten",
          title: "Scheduled unwritten",
          format: "post",
          brief: "Old scheduled planning brief.",
        }),
      },
      select: { id: true },
    });
    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [
        entry("c14-sched-unwritten", 7, "linkedin", "New refreshed brief."),
      ],
      creator: { userId: world.ownerId },
    });
    const schedUnwrittenAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: schedUnwritten.id },
      select: { text: true, provider: true, planning: true },
    });
    expect(schedUnwrittenAfter.text).toBe("Old scheduled planning brief.");
    expect(planningMetaOf(schedUnwrittenAfter.planning)).toMatchObject({
      brief: "New refreshed brief.",
      textAuthored: false,
    });
    expect(
      postWritten(
        schedUnwrittenAfter,
        planningMetaOf(schedUnwrittenAfter.planning),
      ),
    ).toBe(false);
    const listed = await listMarketingStrategyPosts({
      id: world.baseId,
      projectId: world.projectId,
    });
    const listedEntry = listed.find((p) => p.entry.id === schedUnwritten.id);
    expect(listedEntry?.entry.draft).toBeUndefined();

    // 2. Old strategy planner stops without writing into its replacement after approveMarketingStrategy.
    const transferPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: liConn.id,
        provider: "linkedin",
        text: "Initial v1 brief.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(8)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "c14-transfer",
          title: "Piece c14-transfer",
          format: "post",
          brief: "Initial v1 brief.",
        }),
      },
      select: { id: true },
    });
    const v2 = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            {
              ...entry("c14-transfer", 8, "linkedin", "Replacement v2 brief."),
              draft: "Replacement v2 approved copy.",
              status: "draft",
            },
          ]),
        ),
      },
      select: { id: true },
    });
    await planMarketingStrategyPosts(
      dbWithPostReadHook(async () => {
        await approveMarketingStrategy({
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          userId: world.ownerId,
          strategyId: v2.id,
        });
      }),
      {
        version: { id: world.baseId, projectId: world.projectId },
        workspaceId: world.workspaceId,
        entries: [
          entry("c14-transfer", 8, "linkedin", "Stale v1 brief overwrite."),
        ],
        creator: { userId: world.ownerId },
      },
    );
    const transferredAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: transferPost.id },
      select: { marketingStrategyId: true, text: true, planning: true },
    });
    expect(transferredAfter.marketingStrategyId).toBe(v2.id);
    expect(transferredAfter.text).toBe("Replacement v2 approved copy.");
    expect(planningMetaOf(transferredAfter.planning)?.brief).toBe(
      "Replacement v2 brief.",
    );
  });

  it("merges first-time source-first video + copy entries and blocks stale inserts when approval is replaced (C15)", async () => {
    const world = await seed();
    const liConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "linkedin",
        externalAccountId: `li-c15-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_c15_li",
        composioConnectedAccountId: `ca-li-c15-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `linkedin:c15:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });

    // 1. Source-first pieces save with a brand-new Instagram Reel (alsoOn: ["tiktok"])
    //    followed by its explicit TikTok entry omitting videoOf creates exactly ONE linked TikTok draft.
    const sourceVideo: CmoCalendarEntry = {
      ...entry("c15-vid", 4, "instagram", "Parent reel brief"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Ship one clean calendar across every social channel.",
      alsoOn: ["tiktok"],
    };
    const explicitTikTok: CmoCalendarEntry = {
      ...entry("c15-vid@tiktok", 4, "tiktok", "Parent reel brief"),
      format: "video",
      draft: "Authored TikTok caption on first save.",
      status: "draft",
    };
    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [sourceVideo, explicitTikTok],
      creator: { userId: world.ownerId },
    });
    const tiktokDrafts = await prisma.socialPost.findMany({
      where: { marketingStrategyId: world.baseId, provider: "tiktok" },
      select: { id: true, text: true, planning: true },
    });
    expect(tiktokDrafts).toHaveLength(1);
    expect(tiktokDrafts[0]?.text).toBe(
      "Authored TikTok caption on first save.",
    );
    expect(tiktokDrafts[0]?.planning).toMatchObject({
      id: "c15-vid@tiktok",
      videoOf: "c15-vid",
      textAuthored: true,
    });

    // 2. Mixed batch [existingPost, brandNewPost] when approval is replaced between initial read and write
    //    leaves the transferred post untouched AND inserts ZERO new drafts onto superseded v1.
    const existingPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: liConn.id,
        provider: "linkedin",
        text: "Initial v1 brief.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(5)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "c15-carry",
          title: "Piece c15-carry",
          format: "post",
          brief: "Initial v1 brief.",
        }),
      },
      select: { id: true },
    });
    const v2 = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            {
              ...entry("c15-carry", 5, "linkedin", "Replacement v2 brief."),
              draft: "Replacement v2 copy.",
              status: "draft",
            },
          ]),
        ),
      },
      select: { id: true },
    });
    let approvedMidBatch = false;
    const dbReplaceAfterRead = new Proxy(prisma, {
      get(target, prop) {
        if (prop === "socialPost") {
          return new Proxy(target.socialPost, {
            get(spTarget, spProp) {
              if (spProp === "findMany") {
                return async (
                  args: Parameters<typeof target.socialPost.findMany>[0],
                ) => {
                  const rows = await spTarget.findMany(args);
                  if (!approvedMidBatch) {
                    approvedMidBatch = true;
                    await approveMarketingStrategy({
                      projectId: world.projectId,
                      workspaceId: world.workspaceId,
                      userId: world.ownerId,
                      strategyId: v2.id,
                    });
                  }
                  return rows;
                };
              }
              return Reflect.get(spTarget, spProp);
            },
          });
        }
        return Reflect.get(target, prop);
      },
    });

    await planMarketingStrategyPosts(dbReplaceAfterRead, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [
        entry("c15-carry", 5, "linkedin", "Stale v1 brief overwrite."),
        entry("c15-stale-new", 6, "linkedin", "Must not land on superseded v1"),
      ],
      creator: { userId: world.ownerId },
    });

    const carriedAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: existingPost.id },
      select: { marketingStrategyId: true, text: true, planning: true },
    });
    expect(carriedAfter.marketingStrategyId).toBe(v2.id);
    expect(carriedAfter.text).toBe("Replacement v2 copy.");
    expect(planningMetaOf(carriedAfter.planning)?.brief).toBe(
      "Replacement v2 brief.",
    );

    const staleNewOnV1 = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: world.baseId,
        planning: { path: ["id"], equals: "c15-stale-new" },
      },
    });
    expect(staleNewOnV1).toHaveLength(0);
    const activeOnV1 = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: world.baseId,
        status: { in: ["DRAFT", "NEEDS_APPROVAL", "SCHEDULED"] },
      },
    });
    expect(activeOnV1).toHaveLength(0);
  });

  it("reserves canonical copy IDs before legacy aliases and keeps accountless LinkedIn drafts on LinkedIn when saving with null connection (C16)", async () => {
    const world = await seed();

    // 1. Canonical copy ID wins over another parent's legacy alias even when the longer parent appears first.
    const shortId = "q".repeat(57);
    const longId = `${shortId}extra`;
    const longReel: CmoCalendarEntry = {
      ...entry(longId, 4, "instagram", "Long reel brief"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Long reel voiceover script with clear hook.",
      alsoOn: ["tiktok"],
    };
    const shortReel: CmoCalendarEntry = {
      ...entry(shortId, 4, "instagram", "Short reel brief"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Short reel voiceover script with clear hook.",
      alsoOn: ["tiktok"],
    };
    const explicitForShort: CmoCalendarEntry = {
      ...entry(`${shortId}@tiktok`, 4, "tiktok", "Short reel brief"),
      format: "video",
      draft: "Authored TikTok caption for the 57-char reel.",
      status: "draft",
    };

    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [longReel, shortReel, explicitForShort],
      creator: { userId: world.ownerId },
    });

    const ttDrafts = await prisma.socialPost.findMany({
      where: { marketingStrategyId: world.baseId, provider: "tiktok" },
      select: { text: true, planning: true },
    });
    expect(ttDrafts).toHaveLength(2);
    const shortCopy = ttDrafts.find(
      (row) =>
        (row.planning as { videoOf?: string } | null)?.videoOf === shortId,
    );
    const longCopy = ttDrafts.find(
      (row) =>
        (row.planning as { videoOf?: string } | null)?.videoOf === longId,
    );
    expect(shortCopy?.text).toBe(
      "Authored TikTok caption for the 57-char reel.",
    );
    expect(shortCopy?.planning).toMatchObject({
      id: `${shortId}@tiktok`,
      videoOf: shortId,
      textAuthored: true,
    });
    expect(longCopy?.text).toBe("Long reel brief");
    expect((longCopy?.planning as { id?: string } | null)?.id).not.toBe(
      `${shortId}@tiktok`,
    );
    expect(planningMetaOf(longCopy?.planning)?.textAuthored).toBeUndefined();

    // 2. Saving an accountless LinkedIn draft with unchanged socialConnectionId: null
    //    (or omitted) keeps provider "linkedin" and preserves the full 141-Han caption.
    const han141 = `${"汉".repeat(140)}尾`;
    const accountlessLi = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: null,
        provider: "linkedin",
        text: han141,
        status: "DRAFT",
        scheduledAt: new Date(`${day(5)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "c16-accountless-li",
          title: "Accountless LinkedIn",
          format: "post",
          brief: han141,
        }),
      },
      select: { id: true, revision: true },
    });

    const savedWithNull = await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: accountlessLi.id,
      revision: accountlessLi.revision,
      socialConnectionId: null,
    });
    expect(savedWithNull.provider).toBe("linkedin");
    expect(savedWithNull.text).toBe(han141);
    const afterNullRow = await prisma.socialPost.findUniqueOrThrow({
      where: { id: accountlessLi.id },
      select: { provider: true, text: true, planning: true, revision: true },
    });
    expect(afterNullRow.provider).toBe("linkedin");
    expect(afterNullRow.text).toBe(han141);
    expect(
      postWritten(afterNullRow, planningMetaOf(afterNullRow.planning)),
    ).toBe(false);

    const savedOmitted = await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: accountlessLi.id,
      revision: afterNullRow.revision,
    });
    expect(savedOmitted.provider).toBe("linkedin");
    expect(savedOmitted.text).toBe(han141);
  });

  it("resolves stored copies and incoming entries together across canonical IDs and unique legacy aliases, and prepares media without 409 on accountless LinkedIn null-connection updates (C17)", async () => {
    const world = await seed();

    // 1A: Seeded historical copy whose truncated planning ID matches a new 57-char video's
    //     canonical copy ID keeps its authored caption while the new video's copy gets the new caption.
    const shortId = "m".repeat(57);
    const longId = `${shortId}older`;
    await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "instagram",
        text: "Older parent brief",
        status: "DRAFT",
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: longId,
          title: "Older parent",
          format: "reel",
          shortFormat: "voiceover",
          script: "Older reel voiceover script with clear hook.",
          brief: "Older parent brief",
          alsoOn: ["tiktok"],
        }),
      },
    });
    const historicalCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "tiktok",
        text: "Older video authored caption.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: `${shortId}@tiktok`,
          title: "Older parent",
          format: "video",
          shortFormat: "voiceover",
          script: "Older reel voiceover script with clear hook.",
          brief: "Older parent brief",
          videoOf: longId,
          textAuthored: true,
        }),
      },
      select: { id: true },
    });

    const olderReelEntry: CmoCalendarEntry = {
      ...entry(longId, 4, "instagram", "Older parent brief"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Older reel voiceover script with clear hook.",
      alsoOn: ["tiktok"],
    };
    const newShortReelEntry: CmoCalendarEntry = {
      ...entry(shortId, 5, "instagram", "New short parent brief"),
      format: "reel",
      shortFormat: "voiceover",
      script: "New short reel voiceover script with clear hook.",
      alsoOn: ["tiktok"],
    };
    const newShortCopyEntry: CmoCalendarEntry = {
      ...entry(`${shortId}@tiktok`, 5, "tiktok", "New short parent brief"),
      format: "video",
      draft: "Authored caption strictly for the new 57-char reel.",
      status: "draft",
    };

    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [olderReelEntry, newShortReelEntry, newShortCopyEntry],
      creator: { userId: world.ownerId },
    });

    const allTikToksA = await prisma.socialPost.findMany({
      where: { marketingStrategyId: world.baseId, provider: "tiktok" },
      select: { id: true, text: true, planning: true },
    });
    expect(allTikToksA).toHaveLength(2);
    const oldAfter = allTikToksA.find((row) => row.id === historicalCopy.id);
    const newAfter = allTikToksA.find((row) => row.id !== historicalCopy.id);
    expect(oldAfter?.text).toBe("Older video authored caption.");
    expect(oldAfter?.planning).toMatchObject({
      id: `${shortId}@tiktok`,
      videoOf: longId,
      textAuthored: true,
    });
    expect(newAfter?.text).toBe(
      "Authored caption strictly for the new 57-char reel.",
    );
    expect(newAfter?.planning).toMatchObject({
      id: `${shortId}@tiktok`,
      videoOf: shortId,
      textAuthored: true,
    });

    // 1B: With a single 62-char parent and an existing hashed TikTok copy,
    //     addressing that copy by its unique legacy alias updates the existing row in place
    //     with zero duplicate drafts created.
    const solePrefix = "z".repeat(57);
    const soleLongId = `${solePrefix}only1`;
    const soleReel: CmoCalendarEntry = {
      ...entry(soleLongId, 6, "instagram", "Sole long reel brief"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Sole long reel voiceover script with clear hook.",
      alsoOn: ["tiktok"],
    };
    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [soleReel],
      creator: { userId: world.ownerId },
    });
    const soleCopyBefore = await prisma.socialPost.findFirstOrThrow({
      where: {
        marketingStrategyId: world.baseId,
        provider: "tiktok",
        planning: { path: ["videoOf"], equals: soleLongId },
      },
      select: { id: true, planning: true },
    });
    const soleHashedId = (soleCopyBefore.planning as { id: string }).id;
    expect(soleHashedId).not.toBe(`${solePrefix}@tiktok`);

    await planMarketingStrategyPosts(prisma, {
      version: { id: world.baseId, projectId: world.projectId },
      workspaceId: world.workspaceId,
      entries: [
        soleReel,
        {
          ...entry(`${solePrefix}@tiktok`, 6, "tiktok", "Sole long reel brief"),
          format: "video",
          draft: "Updated caption via unique legacy alias.",
          status: "draft",
        },
      ],
      creator: { userId: world.ownerId },
    });
    const allTikToksB = await prisma.socialPost.findMany({
      where: { marketingStrategyId: world.baseId, provider: "tiktok" },
      select: { id: true, text: true, planning: true },
    });
    // Still exactly 3 TikTok posts total (2 from 1A + 1 from 1B — zero duplicates).
    expect(allTikToksB).toHaveLength(3);
    const soleCopyAfter = allTikToksB.find(
      (row) => row.id === soleCopyBefore.id,
    );
    expect(soleCopyAfter?.text).toBe(
      "Updated caption via unique legacy alias.",
    );
    expect(soleCopyAfter?.planning).toMatchObject({
      id: soleHashedId,
      videoOf: soleLongId,
      textAuthored: true,
    });

    // 3: updateSocialPost({ socialConnectionId: null, media: [] }) on an already-accountless
    //    LinkedIn draft runs media preparation + tx update with matching provider "linkedin" (no 409).
    const han141 = `${"汉".repeat(140)}尾`;
    const accountlessLi = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: null,
        provider: "linkedin",
        text: han141,
        status: "DRAFT",
        scheduledAt: new Date(`${day(7)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "c17-accountless-li-media",
          title: "Accountless LinkedIn media empty",
          format: "post",
          brief: han141,
        }),
      },
      select: { id: true, revision: true },
    });
    const updatedAccountless = await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: accountlessLi.id,
      revision: accountlessLi.revision,
      socialConnectionId: null,
      media: [],
    });
    expect(updatedAccountless.provider).toBe("linkedin");
    expect(updatedAccountless.text).toBe(han141);
    const afterAccountless = await prisma.socialPost.findUniqueOrThrow({
      where: { id: accountlessLi.id },
      select: { provider: true, text: true, planning: true },
    });
    expect(afterAccountless.provider).toBe("linkedin");
    expect(afterAccountless.text).toBe(han141);
    expect(
      postWritten(afterAccountless, planningMetaOf(afterAccountless.planning)),
    ).toBe(false);
  });

  it("drops removed alsoOn copy entries by planning ID and updates restored copies without historical CANCELED collisions through saveCmoStrategy(pieces) (C18)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });

    const reelBase: CmoCalendarEntry = {
      ...entry("launch", 5, "instagram", "Launch reel planning brief"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Hook the viewer in two seconds and show the result clearly.",
      alsoOn: ["tiktok"],
    };

    // Step 1: create Reel + linked TikTok copy via saveCmoStrategy(part: "pieces").
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      { calendar: [reelBase] },
      { part: "pieces" },
    );
    const initialTikToks = await prisma.socialPost.findMany({
      where: { marketingStrategyId: world.baseId, provider: "tiktok" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, status: true, text: true, planning: true },
    });
    expect(initialTikToks).toHaveLength(1);
    const firstCopyId = initialTikToks[0]!.id;
    expect(initialTikToks[0]!.status).toBe("DRAFT");

    // Step 2 (Bug 1): remove TikTok from alsoOn while supplying the copy's planning ID
    // and a caption in the same saveCmoStrategy(part: "pieces") call.
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      {
        calendar: [
          { ...reelBase, alsoOn: [] },
          {
            ...entry(
              "launch@tiktok",
              5,
              "tiktok",
              "Launch reel planning brief",
            ),
            format: "video",
            draft: "Caption that must be dropped when TikTok is removed.",
            status: "draft",
          },
        ],
      },
      { part: "pieces" },
    );
    const afterRemove = await prisma.socialPost.findMany({
      where: { marketingStrategyId: world.baseId, provider: "tiktok" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, status: true, text: true, planning: true },
    });
    expect(afterRemove).toHaveLength(1);
    expect(afterRemove[0]).toMatchObject({
      id: firstCopyId,
      status: "CANCELED",
    });

    // Step 3 (Bug 2): restore TikTok so DB holds both CANCELED firstCopyId and live restoredCopyId.
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      { calendar: [reelBase] },
      { part: "pieces" },
    );
    const afterRestore = await prisma.socialPost.findMany({
      where: { marketingStrategyId: world.baseId, provider: "tiktok" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, status: true, text: true, planning: true },
    });
    expect(afterRestore).toHaveLength(2);
    const restoredCopy = afterRestore.find((row) => row.status === "DRAFT");
    expect(restoredCopy).toBeDefined();
    expect(restoredCopy?.id).not.toBe(firstCopyId);

    // Step 3a: save parent + planning-ID caption -> updates restoredCopy in place, 0 duplicates.
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      {
        calendar: [
          reelBase,
          {
            ...entry(
              "launch@tiktok",
              5,
              "tiktok",
              "Launch reel planning brief",
            ),
            format: "video",
            draft: "Authored caption with parent after restore.",
            status: "draft",
          },
        ],
      },
      { part: "pieces" },
    );
    const afterWithParent = await prisma.socialPost.findMany({
      where: { marketingStrategyId: world.baseId, provider: "tiktok" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, status: true, text: true, planning: true },
    });
    expect(afterWithParent).toHaveLength(2);
    expect(
      afterWithParent.filter((row) => row.status !== "CANCELED"),
    ).toHaveLength(1);
    expect(
      afterWithParent.find((row) => row.id === restoredCopy!.id),
    ).toMatchObject({
      id: restoredCopy!.id,
      status: "DRAFT",
      text: "Authored caption with parent after restore.",
      planning: expect.objectContaining({
        id: "launch@tiktok",
        videoOf: "launch",
        textAuthored: true,
      }),
    });

    // Step 3b: caption-only save by planning ID WITHOUT parent -> updates restoredCopy in place, 0 duplicates.
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      {
        calendar: [
          {
            ...entry(
              "launch@tiktok",
              5,
              "tiktok",
              "Launch reel planning brief",
            ),
            format: "video",
            draft: "Authored caption without parent after restore.",
            status: "draft",
          },
        ],
      },
      { part: "pieces" },
    );
    const afterWithoutParent = await prisma.socialPost.findMany({
      where: { marketingStrategyId: world.baseId, provider: "tiktok" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, status: true, text: true, planning: true },
    });
    expect(afterWithoutParent).toHaveLength(2);
    expect(
      afterWithoutParent.filter((row) => row.status !== "CANCELED"),
    ).toHaveLength(1);
    expect(
      afterWithoutParent.find((row) => row.id === restoredCopy!.id),
    ).toMatchObject({
      id: restoredCopy!.id,
      status: "DRAFT",
      text: "Authored caption without parent after restore.",
      planning: expect.objectContaining({
        id: "launch@tiktok",
        videoOf: "launch",
        textAuthored: true,
      }),
    });

    // Step 4: remove TikTok a second time (with historical CANCELED + active DRAFT both in DB)
    // alongside its planning-ID caption -> cancels restoredCopy cleanly with 0 unlinked drafts.
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      {
        calendar: [
          { ...reelBase, alsoOn: [] },
          {
            ...entry(
              "launch@tiktok",
              5,
              "tiktok",
              "Launch reel planning brief",
            ),
            format: "video",
            draft: "Caption dropped on second removal.",
            status: "draft",
          },
        ],
      },
      { part: "pieces" },
    );
    const afterSecondRemove = await prisma.socialPost.findMany({
      where: { marketingStrategyId: world.baseId, provider: "tiktok" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, status: true },
    });
    expect(afterSecondRemove).toHaveLength(2);
    expect(afterSecondRemove.every((row) => row.status === "CANCELED")).toBe(
      true,
    );
  });

  it("rejects retired CANCELED linked-copy UUIDs and never resurrects removed copies on caption-only saves through saveCmoStrategy(pieces) (C19)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });

    const reelBase: CmoCalendarEntry = {
      ...entry("launch", 5, "instagram", "Launch reel planning brief"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Hook the viewer in two seconds and show the result clearly.",
      alsoOn: ["tiktok"],
    };

    const listTikToks = () =>
      prisma.socialPost.findMany({
        where: { marketingStrategyId: world.baseId, provider: "tiktok" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, status: true, text: true, planning: true },
      });

    // Seed Reel + first TikTok copy (tt1), then remove TikTok.
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      { calendar: [reelBase] },
      { part: "pieces" },
    );
    const [tt1] = await listTikToks();
    expect(tt1?.status).toBe("DRAFT");

    await saveCmoStrategy(
      { sokoBotId: bot.id },
      { calendar: [{ ...reelBase, alsoOn: [] }] },
      { part: "pieces" },
    );
    expect((await listTikToks())[0]).toMatchObject({
      id: tt1!.id,
      status: "CANCELED",
    });

    // Probe (d): later caption-only save by planning ID without parent must NOT resurrect TikTok.
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      {
        calendar: [
          {
            ...entry(
              "launch@tiktok",
              5,
              "tiktok",
              "Launch reel planning brief",
            ),
            format: "video",
            draft: "Caption-only save must not resurrect removed TikTok copy.",
            status: "draft",
          },
        ],
      },
      { part: "pieces" },
    );
    const afterCaptionOnly = await listTikToks();
    expect(afterCaptionOnly).toHaveLength(1);
    expect(afterCaptionOnly[0]).toMatchObject({
      id: tt1!.id,
      status: "CANCELED",
    });

    // Control: explicit parent restore creates exactly 1 live TikTok draft (tt2).
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      { calendar: [reelBase] },
      { part: "pieces" },
    );
    const afterRestore = await listTikToks();
    expect(afterRestore).toHaveLength(2);
    const tt2 = afterRestore.find((row) => row.status === "DRAFT");
    expect(tt2).toBeDefined();
    expect(tt2!.id).not.toBe(tt1!.id);

    // Probe (a): caption addressed to retired tt1.id WITH parent -> still 1 live draft (tt2), 0 extra drafts.
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      {
        calendar: [
          reelBase,
          {
            ...entry(tt1!.id, 5, "tiktok", "Launch reel planning brief"),
            format: "video",
            draft: "Stale write to retired UUID with parent.",
            status: "draft",
          },
        ],
      },
      { part: "pieces" },
    );
    const afterRetiredWithParent = await listTikToks();
    expect(afterRetiredWithParent).toHaveLength(2);
    expect(
      afterRetiredWithParent.filter((row) => row.status !== "CANCELED"),
    ).toHaveLength(1);
    expect(
      afterRetiredWithParent.find((row) => row.id === tt2!.id),
    ).toMatchObject({
      id: tt2!.id,
      status: "DRAFT",
    });

    // Probe (b): caption addressed to retired tt1.id WITHOUT parent -> still 1 live draft (tt2), 0 extra drafts.
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      {
        calendar: [
          {
            ...entry(tt1!.id, 5, "tiktok", "Launch reel planning brief"),
            format: "video",
            draft: "Stale write to retired UUID without parent.",
            status: "draft",
          },
        ],
      },
      { part: "pieces" },
    );
    const afterRetiredWithoutParent = await listTikToks();
    expect(afterRetiredWithoutParent).toHaveLength(2);
    expect(
      afterRetiredWithoutParent.filter((row) => row.status !== "CANCELED"),
    ).toHaveLength(1);
    expect(
      afterRetiredWithoutParent.find((row) => row.id === tt2!.id),
    ).toMatchObject({
      id: tt2!.id,
      status: "DRAFT",
    });

    // Probe (c): second removal + caption addressed to retired tt1.id -> 0 active TikTok drafts.
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      {
        calendar: [
          { ...reelBase, alsoOn: [] },
          {
            ...entry(tt1!.id, 5, "tiktok", "Launch reel planning brief"),
            format: "video",
            draft: "Retired UUID must not defeat second removal.",
            status: "draft",
          },
        ],
      },
      { part: "pieces" },
    );
    const afterSecondRemoveWithRetiredUuid = await listTikToks();
    expect(afterSecondRemoveWithRetiredUuid).toHaveLength(2);
    expect(
      afterSecondRemoveWithRetiredUuid.every(
        (row) => row.status === "CANCELED",
      ),
    ).toBe(true);
  });

  it("lists upcoming unsent posts outside the strategy plan plus linked video copies with bounded copy, firstComment, and cap", async () => {
    const world = await seed();
    const otherWorld = await seed();
    const olderStrategy = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan(BASE)),
      },
      select: { id: true },
    });
    // 1. Linked videoOf copy of planned entry "move" with an outdated fact ONLY in its firstComment: MUST be included with videoCopyOf + Social post id.
    const linkedCopyAt = new Date(`${day(2)}T09:00:00Z`);
    const linkedCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "x",
        text: "Watch the full clip.",
        firstComment: "  Starter is $29/mo — see example.test/plans  ",
        status: "DRAFT",
        scheduledAt: linkedCopyAt,
        creatorUserId: world.ownerId,
        marketingStrategyId: world.baseId,
        planning: jsonInput({
          id: "move@x",
          videoOf: "move",
          title: "Video copy",
          format: "video",
        }),
      },
      select: { id: true },
    });
    // 2. Standalone unlinked draft (marketingStrategyId: null): MUST be included.
    const standalone = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "linkedin",
        text: "Standalone draft\nmentioning $29/mo Starter.",
        firstComment: "  See details at example.test/plans  ",
        status: "DRAFT",
        scheduledAt: null,
        creatorUserId: world.ownerId,
      },
      select: { id: true },
    });
    // 3. Unsent post from an older strategy version: MUST be included.
    const olderPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "x",
        text: "Older month carryover mentioning $29/mo.",
        status: "SCHEDULED",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        creatorUserId: world.ownerId,
        marketingStrategyId: olderStrategy.id,
        planning: jsonInput({ id: "move", title: "Old move", format: "post" }),
      },
      select: { id: true },
    });
    // 4. Strategy-linked post whose planning.id is NOT in planIds: MUST be included.
    const outsideLinked = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "x",
        text: "Extra post attached to strategy outside calendar.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        creatorUserId: world.ownerId,
        marketingStrategyId: world.baseId,
        planning: jsonInput({
          id: "orphan-entry",
          title: "Outside",
          format: "post",
        }),
      },
      select: { id: true },
    });
    // 5. Past-scheduled, canceled, and other-project posts: MUST be excluded.
    await prisma.socialPost.createMany({
      data: [
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          provider: "x",
          text: "Past standalone",
          status: "DRAFT",
          scheduledAt: new Date(Date.now() - 86_400_000),
          creatorUserId: world.ownerId,
        },
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          provider: "x",
          text: "Canceled standalone",
          status: "CANCELED",
          scheduledAt: new Date(`${day(5)}T09:00:00Z`),
          creatorUserId: world.ownerId,
        },
        {
          projectId: otherWorld.projectId,
          workspaceId: otherWorld.workspaceId,
          provider: "x",
          text: "Other project standalone",
          status: "DRAFT",
          scheduledAt: new Date(`${day(5)}T09:00:00Z`),
          creatorUserId: otherWorld.ownerId,
        },
      ],
    });

    const planIds = new Set(BASE.map((item) => item.id));
    const all = await listOutsidePlanUpcomingPosts({
      projectId: world.projectId,
      strategyId: world.baseId,
      planIds,
    });
    expect(all.more).toBe(0);
    expect(all.items.map((item) => item.id).sort()).toEqual(
      [linkedCopy.id, standalone.id, olderPost.id, outsideLinked.id].sort(),
    );
    const linkedCopyItem = all.items.find((item) => item.id === linkedCopy.id);
    expect(linkedCopyItem).toEqual({
      id: linkedCopy.id,
      provider: "x",
      status: "DRAFT",
      scheduledAt: linkedCopyAt.toISOString(),
      copy: "Watch the full clip.",
      firstComment: "Starter is $29/mo — see example.test/plans",
      videoCopyOf: "move",
    });
    const standaloneItem = all.items.find((item) => item.id === standalone.id);
    expect(standaloneItem).toEqual({
      id: standalone.id,
      provider: "linkedin",
      status: "DRAFT",
      scheduledAt: null,
      copy: "Standalone draft mentioning $29/mo Starter.",
      firstComment: "See details at example.test/plans",
    });

    // Enforce cap + accurate `more` count.
    const capped = await listOutsidePlanUpcomingPosts({
      projectId: world.projectId,
      strategyId: world.baseId,
      planIds,
      limit: 2,
    });
    expect(capped.items).toHaveLength(2);
    expect(capped.more).toBe(2);
  });

  it("surfaces a rewritten planned primary post with an outdated long firstComment and flags commentClipped on PG16", async () => {
    const world = await seed();
    const longComment = `${"Product notes and launch checklist. ".repeat(5)}Starter is still $29/mo — link in bio.`;
    expect(longComment.length).toBeGreaterThan(140);
    await prisma.socialPost.update({
      where: { id: world.posts.drop.id },
      data: { firstComment: longComment },
    });

    const nextPlan = plan(
      BASE.map((item) =>
        item.id === "drop"
          ? { ...item, brief: "Updated LinkedIn brief: Starter is now $39/mo." }
          : item,
      ),
    );
    const cand = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(nextPlan) },
      select: { id: true },
    });
    const outcome = await applyCmoChange({
      candidateId: cand.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
    });
    expect(outcome.applied).toBe(true);
    if (outcome.applied) {
      expect(outcome.receipts).toHaveLength(1);
      expect(outcome.refused).toEqual([]);
    }

    // Core rewrote the planned LinkedIn post body while preserving its existing firstComment.
    const dropRow = await prisma.socialPost.findUniqueOrThrow({
      where: { id: world.posts.drop.id },
      select: { marketingStrategyId: true, firstComment: true },
    });
    expect(dropRow.marketingStrategyId).toBe(cand.id);
    expect(dropRow.firstComment).toBe(longComment);

    // Follow-up list surfaces the planned post by Social post ID with plannedEntryId + commentClipped,
    // while continuing to exclude planned posts that have no firstComment.
    const planIds = new Set(nextPlan.calendar.map((item) => item.id));
    const surfaced = await listOutsidePlanUpcomingPosts({
      projectId: world.projectId,
      strategyId: cand.id,
      planIds,
    });
    expect(surfaced.items).toEqual([
      expect.objectContaining({
        id: world.posts.drop.id,
        provider: "linkedin",
        plannedEntryId: "drop",
        commentClipped: true,
      }),
    ]);
    expect(surfaced.items[0]?.firstComment?.endsWith("…")).toBe(true);
    expect(surfaced.items.map((item) => item.id)).not.toContain(
      world.posts.keep.id,
    );
  });

  it("reloads full write_strategy answer on completed-call retry from PG16 runtime event after 16 KB truncation", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const sessionId = randomUUID();
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        source: "CHAT",
        status: "RUNNING",
        clientTurnId: randomUUID(),
        userMessage: "Update Starter pricing across upcoming posts.",
        requestedByUserId: world.ownerId,
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    const outsidePlanPosts = Array.from({ length: 20 }, (_, index) => ({
      id: `post-zh-${index}`,
      provider: "linkedin",
      status: "SCHEDULED",
      scheduledAt: `${day(4)}T09:00:00.000Z`,
      copy: "测".repeat(240),
      firstComment: "评".repeat(140),
    }));
    const receipt = `Moved the x post "${"测".repeat(38)}…" (post ${world.posts.move.id}) from Mon, Dec 1, 09:00 AM to Thu, Dec 4, 09:00 AM`;
    const stepEnd = {
      state: "saved" as const,
      versionId: world.baseId,
      toOwner: "Updated pricing.",
      fixed: 0,
      left: [],
      apply: { applied: true as const, receipts: [receipt], refused: [] },
      outsidePlanPosts,
      outsidePlanPostsMore: 1,
      clippedEntryIds: ["plan-only-1"],
      calendarDetailsTruncated: true as const,
    };
    const log = new RuntimeEventLog(turn.id, sessionId);
    await log.append(
      runtimeEvent("cmo.strategy_step.ended", { ...stepEnd, step: 1 } as never),
    );

    const freshAnswer = cmoStrategyStepAnswer(stepEnd, false, false);
    expect(
      Buffer.byteLength(JSON.stringify(freshAnswer), "utf8"),
    ).toBeGreaterThan(16_384);

    const stored = persistedToolResult(freshAnswer, "write_strategy");
    expect(
      Buffer.byteLength(JSON.stringify(stored), "utf8"),
    ).toBeLessThanOrEqual(16_384);
    expect(stored).toMatchObject({
      truncated: true,
      written: true,
      versionId: world.baseId,
      outsidePlanPostsMore: 1,
      clippedEntryIds: ["plan-only-1"],
    });

    const replayed = (await replayWriteStrategyResult(
      turn.id,
      stored,
    )) as Record<string, unknown>;
    expect(replayed).toEqual(freshAnswer);
    expect((replayed.outsidePlanPosts as { id: string }[])[19]?.id).toBe(
      "post-zh-19",
    );
    expect(replayed.outsidePlanPostsMore).toBe(1);
    expect(replayed.clippedEntryIds).toEqual(["plan-only-1"]);
  });

  it("persists cmo.strategy_step.ended to PG jsonb cleanly when an outside post has an emoji across the 240-char excerpt boundary", async () => {
    const world = await seed();
    const emojiCaption = `${"A".repeat(238)}🚀 trailing text with old $29/mo`;
    const standalone = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "linkedin",
        socialConnectionId: null,
        text: emojiCaption,
        status: "DRAFT",
        scheduledAt: new Date(`${day(5)}T10:00:00.000Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
      },
      select: { id: true },
    });

    const nextPlan = plan(
      BASE.map((item) =>
        item.id === "drop"
          ? { ...item, brief: "Updated brief: Starter is now $39/mo." }
          : item,
      ),
    );
    const cand = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(nextPlan) },
      select: { id: true },
    });
    const outcome = await applyCmoChange({
      candidateId: cand.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
    });
    expect(outcome.applied).toBe(true);

    const surfaced = await listOutsidePlanUpcomingPosts({
      projectId: world.projectId,
      strategyId: cand.id,
      planIds: new Set(nextPlan.calendar.map((item) => item.id)),
    });
    const matched = surfaced.items.find((item) => item.id === standalone.id);
    expect(matched).toBeDefined();
    expect(matched?.copyClipped).toBe(true);
    expect(matched?.copy.isWellFormed()).toBe(true);

    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const sessionId = randomUUID();
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        source: "CHAT",
        status: "RUNNING",
        clientTurnId: randomUUID(),
        userMessage: "Update Starter pricing.",
        requestedByUserId: world.ownerId,
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });

    const stepEnd = {
      state: "saved" as const,
      versionId: cand.id,
      toOwner: "Updated pricing.",
      fixed: 0,
      left: [],
      apply: outcome,
      outsidePlanPosts: surfaced.items,
      ...(surfaced.more > 0 ? { outsidePlanPostsMore: surfaced.more } : {}),
    };
    const log = new RuntimeEventLog(turn.id, sessionId);
    await expect(
      log.append(
        runtimeEvent("cmo.strategy_step.ended", {
          ...stepEnd,
          step: 1,
        } as never),
      ),
    ).resolves.toBeUndefined();

    const storedEvents = await prisma.sokoBotRuntimeEvent.findMany({
      where: { turnId: turn.id, type: "cmo.strategy_step.ended" },
      select: { id: true, data: true },
    });
    expect(storedEvents).toHaveLength(1);
    const storedAnswer = persistedToolResult(
      {
        ...cmoStrategyStepAnswer(stepEnd, false, false),
        blob: "字".repeat(8_000),
      },
      "write_strategy",
    );
    const replayed = (await replayWriteStrategyResult(
      turn.id,
      storedAnswer,
    )) as Record<string, unknown>;
    expect(replayed.versionId).toBe(cand.id);
    expect(
      (replayed.outsidePlanPosts as { id: string; copy: string }[]).find(
        (item) => item.id === standalone.id,
      )?.copy,
    ).toBe(matched?.copy);
  });

  it("reads an exact >24 KiB multilingual carousel from a project-scoped approved versionId even after a newer pending proposal exists", async () => {
    const world = await seed();
    const hanId = `${"计划条目".repeat(13)}一二三`;
    expect(hanId.length).toBe(55);
    const largeEntry: CmoCalendarEntry = {
      ...entry(hanId, 6, "instagram"),
      title: "多语言十页轮播",
      format: "carousel",
      status: "idea",
      brief: `Approved strategy brief: Starter is $29/mo. ${"详细产品方案说明".repeat(220)}`,
      visual: `Visual direction: ${"多语言视觉设计细节".repeat(200)}`,
      draft: `Carousel caption: ${"完整多语言说明文案".repeat(300)}`,
      slides: Array.from(
        { length: 10 },
        (_, i) =>
          `第${i + 1}页 🚀 ${"详细多语言轮播文案".repeat(40)}${i === 9 ? " 批准版本旧价$29" : ""}`,
      ),
    };
    expect(
      Buffer.byteLength(JSON.stringify(largeEntry), "utf8"),
    ).toBeGreaterThan(CMO_READ_CAP_BYTES);

    const approvedPlan = plan([...BASE, largeEntry]);
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { approvedAt: null, approvedByUserId: null },
    });
    const approvedVersion = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(approvedPlan),
        approvedAt: new Date(),
        approvedByUserId: world.ownerId,
      },
      select: { id: true },
    });

    // A newer unapproved proposal modifies the same entry ID with a different price.
    const pendingProposalPlan = plan([
      ...BASE,
      {
        ...largeEntry,
        brief: "Pending proposal brief: Starter is $99/mo.",
        visual: "Pending visual",
        draft: "Pending draft $99",
        slides: ["Pending proposal slide $99"],
      },
    ]);
    const pendingVersion = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(pendingProposalPlan),
        approvedAt: null,
      },
      select: { id: true },
    });

    // Another project's strategy must never be readable across project boundaries.
    const otherProject = await prisma.project.create({
      data: {
        name: "Other Project",
        workspaceId: world.workspaceId,
      },
      select: { id: true },
    });
    const otherVersion = await prisma.marketingStrategy.create({
      data: {
        projectId: otherProject.id,
        plan: jsonInput(plan(BASE)),
        approvedAt: new Date(),
        approvedByUserId: world.ownerId,
      },
      select: { id: true },
    });

    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        source: "CHAT",
        status: "RUNNING",
        clientTurnId: randomUUID(),
        userMessage: "Check the carousel.",
        requestedByUserId: world.ownerId,
        capabilityNames: ["read_calendar"],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotContextSnapshot.create({
      data: {
        turnId: turn.id,
        generatedAt: new Date(),
        schemaVersion: 1,
        hash: `hash-${randomUUID()}`,
        packet: jsonInput({ workspace: { marketing: { core: {} } } }),
        byteSize: 64,
        tokenEstimate: 16,
        counts: jsonInput({}),
        omissions: jsonInput({}),
      },
    });
    const authorized = {
      provenance: { network: "mainnet" as const },
      turn: {
        id: turn.id,
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        versionId: "cmo-v28-apply",
        actingUserId: world.ownerId,
      },
      askedByKind: "OWNER" as const,
    };

    // Without versionId on a chat turn, read_calendar reads the newest (pending) strategy.
    const withoutVersion = (await executeCmoRead(
      {
        turnId: turn.id,
        sessionId: randomUUID(),
        toolCallId: "rc-pending",
        capability: "read_calendar",
        input: { ids: [hanId] },
      } as never,
      authorized as never,
    )) as {
      strategy: { versionId?: string; approved: boolean };
      pieces: { brief: string }[];
    };
    expect(withoutVersion.strategy.versionId).toBe(pendingVersion.id);
    expect(withoutVersion.strategy.approved).toBe(false);
    expect(withoutVersion.pieces[0]?.brief).toContain("$99/mo");

    // With versionId pinned to the approved strategy, exact-ID read streams the full >24 KiB carousel.
    const chunks: string[] = [];
    let offset: number | undefined;
    let reads = 0;
    while (reads < 10) {
      reads += 1;
      const page = (await executeCmoRead(
        {
          turnId: turn.id,
          sessionId: randomUUID(),
          toolCallId: `rc-approved-${reads}`,
          capability: "read_calendar",
          input: {
            versionId: approvedVersion.id,
            ids: [hanId],
            ...(offset !== undefined ? { offset } : {}),
          },
        } as never,
        authorized as never,
      )) as {
        strategy: { versionId?: string; approved: boolean };
        pieces: {
          id: string;
          partial: boolean;
          offset: number;
          nextOffset: number | null;
          chunk: string;
        }[];
        matched: number;
      };
      expect(page.strategy.versionId).toBe(approvedVersion.id);
      expect(page.strategy.approved).toBe(true);
      expect(page.matched).toBe(1);
      expect(page.pieces).toHaveLength(1);
      expect(
        Buffer.byteLength(JSON.stringify(page.pieces), "utf8"),
      ).toBeLessThanOrEqual(CMO_READ_CAP_BYTES);
      const part = page.pieces[0]!;
      expect(part.id).toBe(hanId);
      expect(part.partial).toBe(true);
      expect(part.chunk.isWellFormed()).toBe(true);
      chunks.push(part.chunk);
      if (part.nextOffset === null) break;
      offset = part.nextOffset;
    }
    expect(reads).toBeGreaterThan(1);
    const full = JSON.parse(chunks.join("")) as {
      id: string;
      brief: string;
      slides: string[];
    };
    expect(full.id).toBe(hanId);
    expect(full.brief).toContain("$29/mo");
    expect(full.slides).toHaveLength(10);
    expect(full.slides[9]).toContain("批准版本旧价$29");

    // Cross-project versionId is strictly refused.
    await expect(
      executeCmoRead(
        {
          turnId: turn.id,
          sessionId: randomUUID(),
          toolCallId: "rc-other-project",
          capability: "read_calendar",
          input: { versionId: otherVersion.id, ids: [hanId] },
        } as never,
        authorized as never,
      ),
    ).rejects.toThrow(/No strategy version with this id exists/);
  });

  it("keeps a 20-ID multilingual version-pinned read_calendar page under 16 KiB and preserves chunk + nextOffset across executeTool replay", async () => {
    const world = await seed();
    const carouselId = `轮播${"多语言定价方案内容".repeat(6)}`.slice(0, 55);
    expect(carouselId.length).toBe(55);
    const otherIds = Array.from({ length: 19 }, (_, i) => {
      const id =
        `条目${String(i + 1).padStart(2, "0")}${"多语言社媒日程".repeat(8)}`.slice(
          0,
          55,
        );
      expect(id.length).toBe(55);
      return id;
    });
    const all20Ids = [carouselId, ...otherIds];

    const largeEntry: CmoCalendarEntry = {
      id: carouselId,
      date: day(6),
      time: "10:00",
      channel: "instagram",
      format: "carousel",
      title: "多语言定价轮播",
      status: "idea",
      brief: `批准版本定价说明 $29/mo ${"详细轮播文案说明".repeat(220)}`,
      visual: `多语言视觉设计描述 ${"品牌视觉规范细节".repeat(220)}`,
      draft: `Carousel caption: ${"完整多语言说明文案".repeat(300)}`,
      slides: Array.from(
        { length: 10 },
        (_, i) =>
          `第${i + 1}页 🚀 ${"详细多语言轮播文案".repeat(40)}${i === 9 ? " 批准版本旧价$29" : ""}`,
      ),
    };
    expect(
      Buffer.byteLength(JSON.stringify(largeEntry), "utf8"),
    ).toBeGreaterThan(CMO_READ_CAP_BYTES);

    const otherEntries: CmoCalendarEntry[] = otherIds.map((id, i) => ({
      id,
      date: day(2 + (i % 10)),
      time: "09:00",
      channel: "linkedin",
      format: "post",
      title: `Entry ${i + 1}`,
      brief: `Brief for entry ${i + 1}`,
      status: "idea",
    }));

    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { approvedAt: null, approvedByUserId: null },
    });
    const approvedVersion = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([largeEntry, ...otherEntries])),
        approvedAt: new Date(),
        approvedByUserId: world.ownerId,
      },
      select: { id: true },
    });
    // Newer pending strategy alters the carousel so versionId pinning is exercised end-to-end.
    await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            {
              ...largeEntry,
              brief: "Pending proposal $99/mo",
              visual: "Pending",
              draft: "Pending $99",
              slides: ["Pending $99"],
            },
            ...otherEntries,
          ]),
        ),
        approvedAt: null,
      },
      select: { id: true },
    });

    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        source: "CHAT",
        status: "RUNNING",
        clientTurnId: randomUUID(),
        userMessage: "Inspect all 20 clipped entries.",
        requestedByUserId: world.ownerId,
        capabilityNames: ["read_calendar"],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotContextSnapshot.create({
      data: {
        turnId: turn.id,
        generatedAt: new Date(),
        schemaVersion: 1,
        hash: `hash-${randomUUID()}`,
        packet: jsonInput({ workspace: { marketing: { core: {} } } }),
        byteSize: 64,
        tokenEstimate: 16,
        counts: jsonInput({}),
        omissions: jsonInput({}),
      },
    });
    const authorized = {
      provenance: { network: "mainnet" as const },
      turn: {
        id: turn.id,
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        versionId: "cmo-v28-apply",
        actingUserId: world.ownerId,
        intentId: null,
        intentRevision: 0,
      },
      askedByKind: "OWNER" as const,
      toolCallLimit: 20,
    };
    const runtimeOps = {
      authorize: async () => authorized,
      executeAuthorizedTool: (
        toolInput: Parameters<typeof executeCmoRead>[0],
      ) => executeCmoRead(toolInput, authorized as never),
    };
    const sessionId = randomUUID();
    const firstCallInput = {
      turnId: turn.id,
      sessionId,
      toolCallId: "rc-20-multilingual-page-1",
      capability: "read_calendar" as const,
      input: { versionId: approvedVersion.id, ids: all20Ids },
    };

    type CalendarPage = {
      strategy: { versionId?: string; approved: boolean };
      ids: string[];
      pieces: {
        id: string;
        partial: boolean;
        offset: number;
        nextOffset: number | null;
        chunk: string;
      }[];
      matched: number;
      more?: number;
      remainingIds?: string[];
      note: string;
      truncated?: boolean;
      preview?: string;
    };

    const firstPage = (await executeTool(
      runtimeOps as never,
      firstCallInput as never,
    )) as CalendarPage;
    const firstPageBytes = Buffer.byteLength(JSON.stringify(firstPage), "utf8");
    expect(firstPageBytes).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(firstPageBytes).toBeLessThanOrEqual(TOOL_RESULT_MAX_BYTES);
    expect(firstPageBytes).toBeLessThanOrEqual(CMO_READ_CAP_BYTES);
    expect(firstPage.strategy.versionId).toBe(approvedVersion.id);
    expect(firstPage.strategy.approved).toBe(true);
    expect(firstPage.matched).toBe(20);
    expect(firstPage.more).toBe(19);
    expect(firstPage.remainingIds).toEqual(otherIds);
    expect(firstPage.pieces).toHaveLength(1);
    expect(firstPage.pieces[0]?.id).toBe(carouselId);
    expect(firstPage.pieces[0]?.partial).toBe(true);
    expect(firstPage.pieces[0]?.nextOffset).toBeGreaterThan(0);

    // Persisted audit row must hold the complete page (no truncated preview).
    const storedRow = await prisma.sokoBotToolCall.findUniqueOrThrow({
      where: {
        turnId_toolCallId: {
          turnId: turn.id,
          toolCallId: firstCallInput.toolCallId,
        },
      },
      select: { status: true, result: true },
    });
    expect(storedRow.status).toBe("COMPLETED");
    const storedResult = storedRow.result as Record<string, unknown>;
    expect(storedResult.truncated).toBeUndefined();
    expect(storedResult.preview).toBeUndefined();

    // Retrying executeTool with the exact same toolCallId returns the identical pinned page + nextOffset.
    const replayedPage = (await executeTool(
      runtimeOps as never,
      firstCallInput as never,
    )) as CalendarPage;
    expect(replayedPage.truncated).toBeUndefined();
    expect(replayedPage.preview).toBeUndefined();
    expect(replayedPage).toEqual(firstPage);

    // Following nextOffset from the replayed page reconstructs the full >24 KiB carousel verbatim.
    const chunks = [replayedPage.pieces[0]!.chunk];
    let offset: number | null = replayedPage.pieces[0]!.nextOffset;
    let step = 1;
    while (offset !== null && step < 12) {
      step += 1;
      const nextPage = (await executeTool(
        runtimeOps as never,
        {
          turnId: turn.id,
          sessionId,
          toolCallId: `rc-20-multilingual-page-${step}`,
          capability: "read_calendar",
          input: { versionId: approvedVersion.id, ids: [carouselId], offset },
        } as never,
      )) as CalendarPage;
      expect(
        Buffer.byteLength(JSON.stringify(nextPage), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      expect(nextPage.strategy.versionId).toBe(approvedVersion.id);
      chunks.push(nextPage.pieces[0]!.chunk);
      offset = nextPage.pieces[0]!.nextOffset;
    }
    expect(offset).toBeNull();
    const reconstructed = JSON.parse(chunks.join("")) as CmoCalendarEntry;
    expect(reconstructed.id).toBe(carouselId);
    expect(reconstructed.brief).toContain("$29/mo");
    expect(reconstructed.slides?.[9]).toContain("批准版本旧价$29");
  });

  it("paginates 96 identical-slot range entries via cursor-only read_calendar({ cursor }) across live reschedules, caption edits, and newer proposals", async () => {
    const world = await seed();
    const otherWorld = await seed();
    const sameSlotDay = day(10);
    const sameSlotEntries: CmoCalendarEntry[] = Array.from(
      { length: 96 },
      (_, i) => ({
        id: `same-slot-${String(i + 1).padStart(2, "0")}`,
        date: sameSlotDay,
        time: "09:00",
        channel: "x",
        format: "post",
        title: `Same-day launch post ${i + 1}`,
        pillar: "Launches",
        status: "idea",
        brief:
          i === 95
            ? "Entry 96 approved copy $29"
            : `Approved slot brief ${i + 1}`,
      }),
    );

    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { approvedAt: null, approvedByUserId: null },
    });
    const approvedVersion = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan(sameSlotEntries)),
        approvedAt: new Date(),
        approvedByUserId: world.ownerId,
      },
      select: { id: true, projectId: true },
    });
    // Materialize all 96 entries as real SocialPost rows so live reschedules
    // and status edits flow through readMarketingPlan / withSocialPostCalendar.
    await planMarketingStrategyPosts(prisma, {
      version: approvedVersion,
      workspaceId: world.workspaceId,
      creator: { userId: world.ownerId },
      entries: sameSlotEntries,
    });
    const plannedPosts = await prisma.socialPost.findMany({
      where: { marketingStrategyId: approvedVersion.id },
      select: { id: true, planning: true },
    });
    const postIdByEntryId = new Map<string, string>();
    for (const row of plannedPosts) {
      const entryId = (row.planning as { id?: string } | null)?.id;
      if (entryId) postIdByEntryId.set(entryId, row.id);
    }
    const expectedAllPostIds = sameSlotEntries.map(
      (entry) => postIdByEntryId.get(entry.id)!,
    );
    expect(expectedAllPostIds).toHaveLength(96);
    const expectedSortedIds = [...expectedAllPostIds].sort((left, right) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    const readPostEditedId = expectedSortedIds[0]!;
    const readPostMovedLaterId = expectedSortedIds[1]!;
    const boundaryPostId = expectedSortedIds[94]!;
    const unreadPostId = expectedSortedIds[95]!;

    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        source: "CHAT",
        status: "RUNNING",
        clientTurnId: randomUUID(),
        userMessage: `Read all 96 launch posts for ${sameSlotDay}.`,
        requestedByUserId: world.ownerId,
        capabilityNames: ["read_calendar"],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotContextSnapshot.create({
      data: {
        turnId: turn.id,
        generatedAt: new Date(),
        schemaVersion: 1,
        hash: `hash-${randomUUID()}`,
        packet: jsonInput({ workspace: { marketing: { core: {} } } }),
        byteSize: 64,
        tokenEstimate: 16,
        counts: jsonInput({}),
        omissions: jsonInput({}),
      },
    });
    const authorized = {
      provenance: { network: "mainnet" as const },
      turn: {
        id: turn.id,
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        versionId: "cmo-v28-apply",
        actingUserId: world.ownerId,
        intentId: null,
        intentRevision: 0,
      },
      askedByKind: "OWNER" as const,
      toolCallLimit: 20,
    };
    const runtimeOps = {
      authorize: async () => authorized,
      executeAuthorizedTool: (
        toolInput: Parameters<typeof executeCmoRead>[0],
      ) => executeCmoRead(toolInput, authorized as never),
    };
    const sessionId = randomUUID();
    const baseFilter = {
      from: sameSlotDay,
      to: sameSlotDay,
      network: "x",
      pillar: "Launches",
      status: "idea",
      fields: ["id"],
    };

    type RangeCalendarPage = {
      strategy: { versionId?: string; approved: boolean };
      from: string;
      to: string;
      pieces: { id: string; title?: string }[];
      matched: number;
      more?: number;
      nextCursor?: string;
      note?: string;
      truncated?: boolean;
      preview?: string;
    };

    const page1Call = {
      turnId: turn.id,
      sessionId,
      toolCallId: "rc-96-range-page-1",
      capability: "read_calendar" as const,
      input: baseFilter,
    };
    const page1 = (await executeTool(
      runtimeOps as never,
      page1Call as never,
    )) as RangeCalendarPage;
    expect(
      Buffer.byteLength(JSON.stringify(page1), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(
      Buffer.byteLength(JSON.stringify(page1), "utf8"),
    ).toBeLessThanOrEqual(TOOL_RESULT_MAX_BYTES);
    expect(page1.strategy.versionId).toBe(approvedVersion.id);
    expect(page1.from).toBe(sameSlotDay);
    expect(page1.to).toBe(sameSlotDay);
    expect(page1.matched).toBe(96);
    expect(page1.pieces.map((p) => p.id)).toEqual(
      expectedSortedIds.slice(0, 95),
    );
    expect(page1.more).toBe(1);
    expect(page1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(page1.note).toContain("read_calendar({ cursor: nextCursor })");

    // Same-call replay preserves the full 95-piece page and nextCursor verbatim.
    const page1Replayed = (await executeTool(
      runtimeOps as never,
      page1Call as never,
    )) as RangeCalendarPage;
    expect(page1Replayed.truncated).toBeUndefined();
    expect(page1Replayed.preview).toBeUndefined();
    expect(page1Replayed).toEqual(page1);

    // (1) Move the unread 96th post 1 minute earlier (09:00 -> 08:59) via real
    // updateSocialPost: readMarketingPlan sorts it first by time, yet cursor
    // continuation still returns it without skipping.
    await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: unreadPostId,
      revision: 0,
      scheduledAt: new Date(`${sameSlotDay}T08:59:00.000Z`),
    });
    const page2AfterEarlier = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-96-range-page-2-after-unread-earlier",
        capability: "read_calendar" as const,
        input: { cursor: page1Replayed.nextCursor },
      } as never,
    )) as RangeCalendarPage;
    expect(page2AfterEarlier.matched).toBe(96);
    expect(page2AfterEarlier.pieces).toEqual([{ id: unreadPostId }]);
    expect(page2AfterEarlier.more).toBeUndefined();
    expect(page2AfterEarlier.nextCursor).toBeUndefined();

    // (2) Move an already-read post 1 minute later (09:00 -> 09:01) AND move
    // the boundary 95th post 1 minute earlier (08:59): readMarketingPlan sorts
    // the already-read post last by time, yet cursor continuation returns ONLY
    // the unread 96th post (zero duplicates, zero boundary breakage).
    await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: readPostMovedLaterId,
      revision: 0,
      scheduledAt: new Date(`${sameSlotDay}T09:01:00.000Z`),
    });
    await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: boundaryPostId,
      revision: 0,
      scheduledAt: new Date(`${sameSlotDay}T08:59:00.000Z`),
    });
    const page2AfterLater = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-96-range-page-2-after-read-later",
        capability: "read_calendar" as const,
        input: { cursor: page1Replayed.nextCursor },
      } as never,
    )) as RangeCalendarPage;
    expect(page2AfterLater.matched).toBe(96);
    expect(page2AfterLater.pieces).toEqual([{ id: unreadPostId }]);
    expect(page2AfterLater.more).toBeUndefined();

    // (3) Production writes a caption for an already-read post (idea -> draft)
    // AND a newer pending strategy arrives with a different 96th entry.
    await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: readPostEditedId,
      revision: 0,
      text: "Production-authored launch caption for slot 1.",
    });
    const pendingVersion = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            ...sameSlotEntries.slice(0, 95),
            {
              ...sameSlotEntries[95]!,
              id: "pending-entry-96",
              brief: "Pending proposal $99",
            },
          ]),
        ),
        approvedAt: null,
      },
      select: { id: true },
    });

    // Pass ONLY { cursor } (no filters repeated): restores date + filters +
    // fields + approvedVersion, returning solely the unread 96th post.
    const page2Call = {
      turnId: turn.id,
      sessionId,
      toolCallId: "rc-96-range-page-2-cursor-only",
      capability: "read_calendar" as const,
      input: { cursor: page1Replayed.nextCursor },
    };
    const page2 = (await executeTool(
      runtimeOps as never,
      page2Call as never,
    )) as RangeCalendarPage;
    expect(
      Buffer.byteLength(JSON.stringify(page2), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(page2.strategy.versionId).toBe(approvedVersion.id);
    expect(page2.strategy.approved).toBe(true);
    expect(page2.from).toBe(sameSlotDay);
    expect(page2.to).toBe(sameSlotDay);
    expect(page2.matched).toBe(95);
    expect(page2.pieces).toEqual([{ id: unreadPostId }]);
    expect(page2.more).toBeUndefined();
    expect(page2.nextCursor).toBeUndefined();

    // Same-call replay on Page 2 returns identical final match.
    const page2Replayed = (await executeTool(
      runtimeOps as never,
      page2Call as never,
    )) as RangeCalendarPage;
    expect(page2Replayed).toEqual(page2);

    expect([...page1.pieces, ...page2.pieces].map((p) => p.id)).toEqual(
      expectedSortedIds,
    );

    // Repeating matching filters also returns entry 96; mismatched filter or cross-project cursor fails cleanly.
    const page2WithFilters = (await executeCmoRead(
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-96-range-page-2-with-filters",
        capability: "read_calendar",
        input: { ...baseFilter, cursor: page1Replayed.nextCursor },
      } as never,
      authorized as never,
    )) as RangeCalendarPage;
    expect(page2WithFilters.pieces).toEqual([{ id: unreadPostId }]);

    await expect(
      executeCmoRead(
        {
          turnId: turn.id,
          sessionId,
          toolCallId: "rc-96-mismatch-status",
          capability: "read_calendar",
          input: { status: "draft", cursor: page1Replayed.nextCursor },
        } as never,
        authorized as never,
      ),
    ).rejects.toThrow(/does not match the requested status filter/);

    // (4) Strategy approval / replacement changes IDs between planning IDs and SocialPost UUIDs:
    // both pending->approved and approved->replaced cursors fail closed through executeTool.
    const pendingPage1 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-96-pending-page-1",
        capability: "read_calendar" as const,
        input: { ...baseFilter, versionId: pendingVersion.id },
      } as never,
    )) as RangeCalendarPage;
    expect(pendingPage1.strategy.versionId).toBe(pendingVersion.id);
    expect(pendingPage1.strategy.approved).toBe(false);
    expect(pendingPage1.pieces).toHaveLength(95);
    expect(pendingPage1.more).toBe(1);
    expect(pendingPage1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    // Approve pendingVersion: switches pendingVersion from planning IDs to SocialPost UUIDs
    // AND clears approvedVersion.approvedAt (reverting approvedVersion from UUIDs to planning IDs).
    await approveMarketingStrategy({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      userId: world.ownerId,
      strategyId: pendingVersion.id,
    });

    await expect(
      executeTool(
        runtimeOps as never,
        {
          turnId: turn.id,
          sessionId,
          toolCallId: "rc-96-pending-page-2-after-approval",
          capability: "read_calendar" as const,
          input: { cursor: pendingPage1.nextCursor },
        } as never,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );
    await expect(
      executeTool(
        runtimeOps as never,
        {
          turnId: turn.id,
          sessionId,
          toolCallId: "rc-96-approved-page-2-after-replacement",
          capability: "read_calendar" as const,
          input: { cursor: page1Replayed.nextCursor },
        } as never,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );

    // (5) A normal saveCmoStrategy patch can save two distinct pieces sharing the
    // same planning ID across the Page 1 -> Page 2 boundary; cursor-only pagination
    // must advance via afterOccurrence without silently skipping the second piece.
    const dupSlotDay = day(11);
    const dupSlotEntries: CmoCalendarEntry[] = Array.from(
      { length: 96 },
      (_, i) => ({
        id:
          i >= 94
            ? "dup-slot-shared"
            : `dup-slot-${String(i + 1).padStart(2, "0")}`,
        date: dupSlotDay,
        time: "09:00",
        channel: "x",
        format: "post",
        title: `Release ${i + 1}`,
        pillar: "Launches",
        status: "idea",
        brief: `Duplicate-id patch brief ${i + 1}`,
      }),
    );
    const duplicateIdVersion = await saveCmoStrategy(
      { sokoBotId: bot.id },
      { calendar: dupSlotEntries },
      { part: "patch", baseVersionId: approvedVersion.id },
    );

    const dupPage1Call = {
      turnId: turn.id,
      sessionId,
      toolCallId: "rc-96-dup-page-1",
      capability: "read_calendar" as const,
      input: {
        versionId: duplicateIdVersion.id,
        from: dupSlotDay,
        to: dupSlotDay,
        network: "x",
        pillar: "Launches",
        status: "idea",
        fields: ["id", "title"],
      },
    };
    const dupPage1 = (await executeTool(
      runtimeOps as never,
      dupPage1Call as never,
    )) as RangeCalendarPage;
    expect(
      Buffer.byteLength(JSON.stringify(dupPage1), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(dupPage1.strategy.versionId).toBe(duplicateIdVersion.id);
    expect(dupPage1.matched).toBe(96);
    expect(dupPage1.pieces).toHaveLength(95);
    expect(dupPage1.pieces[94]).toEqual({
      id: "dup-slot-shared",
      title: "Release 95",
    });
    expect(dupPage1.more).toBe(1);
    expect(dupPage1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    const dupPage1Replayed = (await executeTool(
      runtimeOps as never,
      dupPage1Call as never,
    )) as RangeCalendarPage;
    expect(dupPage1Replayed).toEqual(dupPage1);

    const dupPage2Call = {
      turnId: turn.id,
      sessionId,
      toolCallId: "rc-96-dup-page-2",
      capability: "read_calendar" as const,
      input: { cursor: dupPage1Replayed.nextCursor },
    };
    const dupPage2 = (await executeTool(
      runtimeOps as never,
      dupPage2Call as never,
    )) as RangeCalendarPage;
    expect(
      Buffer.byteLength(JSON.stringify(dupPage2), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(dupPage2.strategy.versionId).toBe(duplicateIdVersion.id);
    expect(dupPage2.matched).toBe(96);
    expect(dupPage2.pieces).toEqual([
      { id: "dup-slot-shared", title: "Release 96" },
    ]);
    expect(dupPage2.more).toBeUndefined();
    expect(dupPage2.nextCursor).toBeUndefined();

    const dupPage2Replayed = (await executeTool(
      runtimeOps as never,
      dupPage2Call as never,
    )) as RangeCalendarPage;
    expect(dupPage2Replayed).toEqual(dupPage2);

    const otherProjectCursor = `v1.${Buffer.from(
      JSON.stringify({
        v: 1,
        versionId: otherWorld.baseId,
        approvedAtMs: null,
        idsDigest: "aaaaaaaaaaaaaaaaaaaaaa",
        afterId: boundaryPostId,
        from: sameSlotDay,
        to: sameSlotDay,
      }),
      "utf8",
    ).toString("base64url")}`;
    await expect(
      executeCmoRead(
        {
          turnId: turn.id,
          sessionId,
          toolCallId: "rc-96-other-project-cursor",
          capability: "read_calendar",
          input: { cursor: otherProjectCursor },
        } as never,
        authorized as never,
      ),
    ).rejects.toThrow(/No strategy version with this id exists/);
  });

  it("pins oversized duplicate-ID chunk continuation to exact occurrence and detects same-ID reorders on PG16", async () => {
    const world = await seed();
    const chunkDay = day(12);
    const reorderDay = day(13);

    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        source: "CHAT",
        status: "RUNNING",
        clientTurnId: randomUUID(),
        userMessage:
          "Read oversized duplicate-ID proposal pieces and reordered duplicates.",
        requestedByUserId: world.ownerId,
        capabilityNames: ["read_calendar"],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotContextSnapshot.create({
      data: {
        turnId: turn.id,
        generatedAt: new Date(),
        schemaVersion: 1,
        hash: `hash-${randomUUID()}`,
        packet: jsonInput({ workspace: { marketing: { core: {} } } }),
        byteSize: 64,
        tokenEstimate: 16,
        counts: jsonInput({}),
        omissions: jsonInput({}),
      },
    });
    const authorized = {
      provenance: { network: "mainnet" as const },
      turn: {
        id: turn.id,
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        versionId: "cmo-v28-apply",
        actingUserId: world.ownerId,
        intentId: null,
        intentRevision: 0,
      },
      askedByKind: "OWNER" as const,
      toolCallLimit: 30,
    };
    const runtimeOps = {
      authorize: async () => authorized,
      executeAuthorizedTool: (
        toolInput: Parameters<typeof executeCmoRead>[0],
      ) => executeCmoRead(toolInput, authorized as never),
    };
    const sessionId = randomUUID();

    // (1) Oversized second occurrence sharing an ID with a short first occurrence.
    const dupId = "dup-chunk-shared";
    const shortFirst: CmoCalendarEntry = {
      id: dupId,
      date: chunkDay,
      time: "09:00",
      channel: "instagram",
      format: "post",
      title: "Short First Piece",
      pillar: "Launches",
      status: "idea",
      brief: "Short brief",
    };
    const hugeSecond: CmoCalendarEntry = {
      id: dupId,
      date: chunkDay,
      time: "09:00",
      channel: "instagram",
      format: "carousel",
      title: "Huge Second Carousel",
      pillar: "Launches",
      status: "idea",
      brief: `Detailed multilingual launch carousel $29/mo ${"详细轮播文案说明".repeat(220)}`,
      visual: `多语言视觉设计描述 ${"品牌视觉规范细节".repeat(220)}`,
      draft: `Carousel caption: ${"完整多语言说明文案".repeat(300)}`,
      slides: Array.from(
        { length: 10 },
        (_, i) =>
          `第${i + 1}页 🚀 ${"详细多语言轮播文案".repeat(40)}${i === 9 ? " 尾部定价$29" : ""}`,
      ),
    };
    expect(
      Buffer.byteLength(JSON.stringify(hugeSecond), "utf8"),
    ).toBeGreaterThan(CMO_READ_CAP_BYTES);
    const afterPiece: CmoCalendarEntry = {
      id: "z-after-dup",
      date: chunkDay,
      time: "09:00",
      channel: "instagram",
      format: "post",
      title: "After Duplicate Piece",
      pillar: "Launches",
      status: "idea",
      brief: "Trailing entry",
    };
    const chunkProposal = await saveCmoStrategy(
      { sokoBotId: bot.id },
      { calendar: [shortFirst, hugeSecond, afterPiece] },
      { part: "patch", baseVersionId: world.baseId },
    );

    type ChunkPage = {
      strategy: { versionId?: string; approved: boolean };
      from?: string;
      to?: string;
      pieces: {
        id: string;
        title?: string;
        partial?: boolean;
        offset?: number;
        nextOffset?: number | null;
        nextCursor?: string;
        chunk?: string;
      }[];
      matched: number;
      more?: number;
      nextCursor?: string;
      note?: string;
    };

    const rangePage1 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-dup-chunk-range-1",
        capability: "read_calendar" as const,
        input: {
          versionId: chunkProposal.id,
          from: chunkDay,
          to: chunkDay,
          fields: ["title", "brief", "draft", "slides"],
        },
      } as never,
    )) as ChunkPage;
    expect(rangePage1.pieces).toEqual([
      { id: dupId, title: "Short First Piece", brief: "Short brief" },
    ]);
    expect(rangePage1.more).toBe(2);

    const chunk1Call = {
      turnId: turn.id,
      sessionId,
      toolCallId: "rc-dup-chunk-range-2",
      capability: "read_calendar" as const,
      input: { cursor: rangePage1.nextCursor },
    };
    const chunk1 = (await executeTool(
      runtimeOps as never,
      chunk1Call as never,
    )) as ChunkPage;
    expect(
      Buffer.byteLength(JSON.stringify(chunk1), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(chunk1.pieces[0]?.partial).toBe(true);
    expect(chunk1.pieces[0]?.offset).toBe(0);
    expect(chunk1.pieces[0]?.nextOffset).toBeGreaterThan(0);
    expect(chunk1.pieces[0]?.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(chunk1.note).toContain(
      "read_calendar({ cursor: pieces[0].nextCursor })",
    );
    expect(await executeTool(runtimeOps as never, chunk1Call as never)).toEqual(
      chunk1,
    );

    const collectedChunks = [chunk1.pieces[0]!.chunk!];
    let chunkCursor = chunk1.pieces[0]!.nextCursor;
    let rangeContinuation = chunk1.nextCursor;
    let chunkIndex = 1;
    while (chunkCursor && chunkIndex < 12) {
      chunkIndex += 1;
      const nextChunkCall = {
        turnId: turn.id,
        sessionId,
        toolCallId: `rc-dup-chunk-part-${chunkIndex}`,
        capability: "read_calendar" as const,
        input: { cursor: chunkCursor },
      };
      const nextChunk = (await executeTool(
        runtimeOps as never,
        nextChunkCall as never,
      )) as ChunkPage;
      expect(
        Buffer.byteLength(JSON.stringify(nextChunk), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      expect(nextChunk.strategy.versionId).toBe(chunkProposal.id);
      expect(nextChunk.pieces[0]?.partial).toBe(true);
      expect(nextChunk.pieces[0]?.chunk?.length).toBeGreaterThan(0);
      if (chunkIndex === 2) {
        expect(
          await executeTool(runtimeOps as never, nextChunkCall as never),
        ).toEqual(nextChunk);
      }
      collectedChunks.push(nextChunk.pieces[0]!.chunk!);
      chunkCursor = nextChunk.pieces[0]!.nextCursor;
      rangeContinuation = nextChunk.nextCursor;
    }
    expect(chunkIndex).toBeGreaterThan(1);
    expect(chunkCursor).toBeUndefined();
    const reconstructedHuge = JSON.parse(collectedChunks.join("")) as {
      id: string;
      title: string;
      brief: string;
      draft: string;
      slides: string[];
    };
    expect(reconstructedHuge).toEqual({
      id: dupId,
      title: "Huge Second Carousel",
      brief: hugeSecond.brief,
      draft: hugeSecond.draft,
      slides: hugeSecond.slides,
    });

    const trailingPage = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-dup-chunk-trailing",
        capability: "read_calendar" as const,
        input: { cursor: rangeContinuation },
      } as never,
    )) as ChunkPage;
    expect(trailingPage.pieces).toEqual([
      {
        id: "z-after-dup",
        title: "After Duplicate Piece",
        brief: "Trailing entry",
      },
    ]);
    expect(trailingPage.more).toBeUndefined();

    // (2) Reordering [Release 95, Release 96] -> [Release 96, Release 95] under
    // one planning ID in the same saved proposal fails closed requesting a restart.
    const reorderEntries: CmoCalendarEntry[] = Array.from(
      { length: 96 },
      (_, i) => ({
        id:
          i >= 94
            ? "dup-reorder-shared"
            : `dup-reorder-${String(i + 1).padStart(2, "0")}`,
        date: reorderDay,
        time: "09:00",
        channel: "x",
        format: "post",
        title: `Release ${i + 1}`,
        pillar: "Launches",
        status: "idea",
        brief: `Reorder brief ${i + 1}`,
      }),
    );
    const reorderProposal = await saveCmoStrategy(
      { sokoBotId: bot.id },
      { calendar: reorderEntries },
      { part: "patch", baseVersionId: world.baseId },
    );
    const reorderPage1 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-dup-reorder-page-1",
        capability: "read_calendar" as const,
        input: {
          versionId: reorderProposal.id,
          from: reorderDay,
          to: reorderDay,
          network: "x",
          pillar: "Launches",
          status: "idea",
          fields: ["id", "title"],
        },
      } as never,
    )) as ChunkPage;
    expect(reorderPage1.pieces).toHaveLength(95);
    expect(reorderPage1.pieces[94]).toEqual({
      id: "dup-reorder-shared",
      title: "Release 95",
    });
    expect(reorderPage1.more).toBe(1);

    // Swap the two same-ID entries in-place inside the same saved proposal.
    const storedProposal = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: reorderProposal.id },
      select: { plan: true },
    });
    const parsedProposal = marketingStrategyPlanSchema.parse(
      storedProposal.plan,
    );
    const dupIndexes = parsedProposal.calendar
      .map((entry, idx) => (entry.id === "dup-reorder-shared" ? idx : -1))
      .filter((idx) => idx >= 0);
    expect(dupIndexes).toHaveLength(2);
    const swappedCalendar = [...parsedProposal.calendar];
    [swappedCalendar[dupIndexes[0]!], swappedCalendar[dupIndexes[1]!]] = [
      swappedCalendar[dupIndexes[1]!]!,
      swappedCalendar[dupIndexes[0]!]!,
    ];
    await prisma.marketingStrategy.update({
      where: { id: reorderProposal.id },
      data: {
        plan: jsonInput({ ...parsedProposal, calendar: swappedCalendar }),
      },
    });

    await expect(
      executeTool(
        runtimeOps as never,
        {
          turnId: turn.id,
          sessionId,
          toolCallId: "rc-dup-reorder-page-2-stale",
          capability: "read_calendar" as const,
          input: { cursor: reorderPage1.nextCursor },
        } as never,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );

    // Restarting without cursor reads all 96 pieces cleanly (Release 96 then Release 95).
    const restartedPage1 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-dup-reorder-restart-1",
        capability: "read_calendar" as const,
        input: {
          versionId: reorderProposal.id,
          from: reorderDay,
          to: reorderDay,
          network: "x",
          pillar: "Launches",
          status: "idea",
          fields: ["id", "title"],
        },
      } as never,
    )) as ChunkPage;
    expect(restartedPage1.pieces[94]).toEqual({
      id: "dup-reorder-shared",
      title: "Release 96",
    });
    const restartedPage2 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-dup-reorder-restart-2",
        capability: "read_calendar" as const,
        input: { cursor: restartedPage1.nextCursor },
      } as never,
    )) as ChunkPage;
    expect(restartedPage2.pieces).toEqual([
      { id: "dup-reorder-shared", title: "Release 95" },
    ]);
    expect(restartedPage2.more).toBeUndefined();
  });

  it("handles exact-ID move resilience, intervening carousel continuation, 40-ID/105-dup caps, CJK chunk budgets, and offset rejection on PG16", async () => {
    const world = await seed();
    const testDay = day(14);
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        source: "CHAT",
        status: "RUNNING",
        clientTurnId: randomUUID(),
        userMessage: "Verify exact-ID pagination and chunk bounds on PG16.",
        requestedByUserId: world.ownerId,
        capabilityNames: ["read_calendar"],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotContextSnapshot.create({
      data: {
        turnId: turn.id,
        generatedAt: new Date(),
        schemaVersion: 1,
        hash: `hash-${randomUUID()}`,
        packet: jsonInput({ workspace: { marketing: { core: {} } } }),
        byteSize: 64,
        tokenEstimate: 16,
        counts: jsonInput({}),
        omissions: jsonInput({}),
      },
    });
    const authorized = {
      provenance: { network: "mainnet" as const },
      turn: {
        id: turn.id,
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        versionId: "cmo-v28-apply",
        actingUserId: world.ownerId,
        intentId: null,
        intentRevision: 0,
      },
      askedByKind: "OWNER" as const,
      toolCallLimit: 40,
    };
    const runtimeOps = {
      authorize: async () => authorized,
      executeAuthorizedTool: (
        toolInput: Parameters<typeof executeCmoRead>[0],
      ) => executeCmoRead(toolInput, authorized as never),
    };
    const sessionId = randomUUID();

    type PgFlexPage = {
      strategy: { versionId?: string; approved: boolean };
      pieces: {
        id: string;
        title?: string;
        partial?: boolean;
        offset?: number;
        nextOffset?: number | null;
        nextCursor?: string;
        chunk?: string;
      }[];
      matched: number;
      more?: number;
      nextCursor?: string;
      remainingIds?: string[];
      note?: string;
      truncated?: boolean;
    };

    const bigCarousel = (id: string, title: string): CmoCalendarEntry => ({
      id,
      date: testDay,
      time: "09:00",
      channel: "instagram",
      format: "carousel",
      title,
      pillar: "Launches",
      status: "idea",
      brief: `Detailed launch carousel $29/mo ${"详细轮播文案说明".repeat(220)}`,
      visual: `多语言视觉设计描述 ${"品牌视觉规范细节".repeat(220)}`,
      draft: `Carousel caption: ${"完整多语言说明文案".repeat(300)}`,
      slides: Array.from(
        { length: 10 },
        (_, i) =>
          `第${i + 1}页 🚀 ${"详细多语言轮播文案".repeat(40)}${i === 9 ? " 尾部定价$29" : ""}`,
      ),
    });

    // (1) Moving an unrelated piece from front to end of the saved proposal
    // must not skip Release 96 during a 96-dup exact-ID read.
    const unrelatedEntry: CmoCalendarEntry = {
      id: "unrelated-movable",
      date: testDay,
      time: "08:00",
      channel: "x",
      format: "post",
      title: "Unrelated Front Piece",
      pillar: "Launches",
      status: "idea",
      brief: "Unrelated brief",
    };
    const dup96Entries: CmoCalendarEntry[] = Array.from(
      { length: 96 },
      (_, i) => ({
        id: "pg-dup-96",
        date: testDay,
        time: "09:00",
        channel: "x",
        format: "post",
        title: `Release ${i + 1}`,
        pillar: "Launches",
        status: "idea",
        brief: `Release brief ${i + 1}`,
      }),
    );
    const movedProposal = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([unrelatedEntry, ...dup96Entries])),
        approvedAt: null,
      },
      select: { id: true },
    });
    const movedPage1 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-pg-move-1",
        capability: "read_calendar" as const,
        input: {
          versionId: movedProposal.id,
          ids: ["pg-dup-96"],
          fields: ["id", "title"],
        },
      } as never,
    )) as PgFlexPage;
    expect(movedPage1.pieces).toHaveLength(95);
    expect(movedPage1.pieces[94]?.title).toBe("Release 95");
    expect(movedPage1.more).toBe(1);

    await prisma.marketingStrategy.update({
      where: { id: movedProposal.id },
      data: {
        plan: jsonInput(plan([...dup96Entries, unrelatedEntry])),
      },
    });
    const movedPage2 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-pg-move-2",
        capability: "read_calendar" as const,
        input: { cursor: movedPage1.nextCursor },
      } as never,
    )) as PgFlexPage;
    expect(movedPage2.pieces).toEqual([
      { id: "pg-dup-96", title: "Release 96" },
    ]);
    expect(movedPage2.more).toBeUndefined();

    // (2) [short(dup), huge(car), short(dup)] exact-ID read returns each piece
    // exactly once with no duplicate repeat, and chunk 2..N preserves remainingIds.
    const dupShort1: CmoCalendarEntry = {
      id: "pg-dup-wrap",
      date: testDay,
      time: "09:00",
      channel: "x",
      format: "post",
      title: "Wrap First",
      pillar: "Launches",
      status: "idea",
      brief: "Wrap brief 1",
    };
    const dupShort2: CmoCalendarEntry = {
      id: "pg-dup-wrap",
      date: testDay,
      time: "10:00",
      channel: "x",
      format: "post",
      title: "Wrap Second",
      pillar: "Launches",
      status: "idea",
      brief: "Wrap brief 2",
    };
    const wrapCarousel = bigCarousel("pg-wrap-car", "Wrap Carousel");
    const wrapProposal = await saveCmoStrategy(
      { sokoBotId: bot.id },
      { calendar: [dupShort1, wrapCarousel, dupShort2] },
      { part: "patch", baseVersionId: world.baseId },
    );
    const wrapPage1 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-pg-wrap-1",
        capability: "read_calendar" as const,
        input: {
          versionId: wrapProposal.id,
          ids: ["pg-dup-wrap", "pg-wrap-car"],
        },
      } as never,
    )) as PgFlexPage;
    expect(wrapPage1.pieces.map((p) => p.title)).toEqual([
      "Wrap First",
      "Wrap Second",
    ]);
    expect(wrapPage1.remainingIds).toEqual(["pg-wrap-car"]);

    const wrapCarFirst1 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-pg-wrap-car-1",
        capability: "read_calendar" as const,
        input: {
          versionId: wrapProposal.id,
          ids: ["pg-wrap-car", "pg-dup-wrap"],
        },
      } as never,
    )) as PgFlexPage;
    expect(wrapCarFirst1.pieces[0]?.partial).toBe(true);
    expect(wrapCarFirst1.more).toBe(2);
    expect(wrapCarFirst1.remainingIds).toEqual(["pg-dup-wrap"]);
    const wrapCarFirst2 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-pg-wrap-car-2",
        capability: "read_calendar" as const,
        input: { cursor: wrapCarFirst1.pieces[0]!.nextCursor },
      } as never,
    )) as PgFlexPage;
    expect(wrapCarFirst2.pieces[0]?.chunk?.length).toBeGreaterThan(0);
    expect(wrapCarFirst2.more).toBe(2);
    expect(wrapCarFirst2.remainingIds).toEqual(["pg-dup-wrap"]);

    // (3a) 40 x 64-char ASCII IDs with duplicate across page boundary advances without looping.
    const ascii40Ids = Array.from({ length: 40 }, (_, i) =>
      `pg-id-${String(i).padStart(2, "0")}-${"k".repeat(55)}`.slice(0, 64),
    );
    const asciiProposal = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            {
              id: ascii40Ids[0]!,
              date: testDay,
              time: "09:00",
              channel: "x",
              format: "post",
              title: "Ascii Dup 0",
              pillar: "Launches",
              status: "idea",
              brief: "b".repeat(1_800),
              visual: "v".repeat(1_800),
              draft: "d".repeat(2_800),
            },
            {
              id: ascii40Ids[0]!,
              date: testDay,
              time: "09:00",
              channel: "x",
              format: "post",
              title: "Ascii Dup 1",
              pillar: "Launches",
              status: "idea",
              brief: "b".repeat(1_800),
              visual: "v".repeat(1_800),
              draft: "e".repeat(2_800),
            },
            ...ascii40Ids.slice(1).map((id, idx) => ({
              id,
              date: testDay,
              time: "09:00",
              channel: "x",
              format: "post",
              title: `Ascii Tail ${idx + 1}`,
              pillar: "Launches",
              status: "idea" as const,
              brief: "b".repeat(1_800),
              visual: "v".repeat(1_800),
              draft: "f".repeat(2_800),
            })),
          ]),
        ),
        approvedAt: null,
      },
      select: { id: true },
    });
    const asciiCall1 = {
      turnId: turn.id,
      sessionId,
      toolCallId: "rc-pg-ascii40-1",
      capability: "read_calendar" as const,
      input: { versionId: asciiProposal.id, ids: ascii40Ids },
    };
    const asciiP1 = (await executeTool(
      runtimeOps as never,
      asciiCall1 as never,
    )) as PgFlexPage;
    expect(
      Buffer.byteLength(JSON.stringify(asciiP1), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(asciiP1.pieces.map((p) => p.title)).toEqual(["Ascii Dup 0"]);
    expect(asciiP1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(asciiP1.remainingIds).toBeUndefined();
    expect(await executeTool(runtimeOps as never, asciiCall1 as never)).toEqual(
      asciiP1,
    );
    const asciiP2 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-pg-ascii40-2",
        capability: "read_calendar" as const,
        input: { cursor: asciiP1.nextCursor },
      } as never,
    )) as PgFlexPage;
    expect(asciiP2.pieces[0]?.title).toBe("Ascii Dup 1");

    // (3b) 2 IDs with 105 occurrences of ID 2 emits deduplicated remainingIds (<= 40),
    // <= 15,500 B, and lossless executeTool replay with zero [Truncated].
    const over100Proposal = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            bigCarousel("pg-big-first", "Big First"),
            ...Array.from({ length: 105 }, (_, idx) => ({
              id: "pg-dup-105",
              date: testDay,
              time: "09:00",
              channel: "x",
              format: "post",
              title: `Dup Copy ${idx + 1}`,
              pillar: "Launches",
              status: "idea" as const,
              brief: `Dup brief ${idx + 1}`,
            })),
          ]),
        ),
        approvedAt: null,
      },
      select: { id: true },
    });
    const over100Call = {
      turnId: turn.id,
      sessionId,
      toolCallId: "rc-pg-105-dup",
      capability: "read_calendar" as const,
      input: {
        versionId: over100Proposal.id,
        ids: ["pg-big-first", "pg-dup-105"],
      },
    };
    const over100P1 = (await executeTool(
      runtimeOps as never,
      over100Call as never,
    )) as PgFlexPage;
    expect(
      Buffer.byteLength(JSON.stringify(over100P1), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(over100P1.more).toBe(105);
    expect(over100P1.remainingIds).toEqual(["pg-dup-105"]);
    const over100Replay = (await executeTool(
      runtimeOps as never,
      over100Call as never,
    )) as PgFlexPage;
    expect(over100Replay.truncated).toBeUndefined();
    expect(over100Replay).toEqual(over100P1);
    expect(JSON.stringify(over100Replay)).not.toContain("[Truncated]");

    // (4) Chunk response with long 3-byte CJK fields/filters stays <= 15,500 B
    // with non-empty chunk progress and lossless executeTool replay.
    const longCjkFields = [
      "slides",
      "draft",
      ...Array.from({ length: 18 }, (_, i) =>
        `字段${String(i).padStart(2, "0")}${"中文长字段名称".repeat(6)}`.slice(
          0,
          40,
        ),
      ),
    ];
    const cjkProposal = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            bigCarousel("pg-cjk-1", "CJK Big 1"),
            {
              id: "pg-cjk-2",
              date: testDay,
              time: "09:00",
              channel: "instagram",
              format: "post",
              title: "CJK Next 2",
              pillar: "Launches",
              status: "idea",
              brief: "Next brief",
            },
          ]),
        ),
        approvedAt: null,
      },
      select: { id: true },
    });
    const cjkCall = {
      turnId: turn.id,
      sessionId,
      toolCallId: "rc-pg-cjk-chunk",
      capability: "read_calendar" as const,
      input: {
        versionId: cjkProposal.id,
        from: testDay,
        to: testDay,
        network: "instagram",
        pillar: "Launches",
        status: "idea",
        fields: longCjkFields,
      },
    };
    const cjkChunk = (await executeTool(
      runtimeOps as never,
      cjkCall as never,
    )) as PgFlexPage;
    expect(
      Buffer.byteLength(JSON.stringify(cjkChunk), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(cjkChunk.pieces[0]?.partial).toBe(true);
    expect(cjkChunk.pieces[0]?.chunk?.length).toBeGreaterThan(0);
    expect(cjkChunk.pieces[0]?.nextOffset).toBeGreaterThan(0);
    expect(cjkChunk.pieces[0]?.nextCursor).toMatch(/^v[12]\.[A-Za-z0-9_-]+$/);
    expect(cjkChunk.nextCursor).toMatch(/^v[12]\.[A-Za-z0-9_-]+$/);
    expect(await executeTool(runtimeOps as never, cjkCall as never)).toEqual(
      cjkChunk,
    );

    // (5) Passing offset alongside a range or ids cursor fails closed.
    await expect(
      executeTool(
        runtimeOps as never,
        {
          turnId: turn.id,
          sessionId,
          toolCallId: "rc-pg-offset-range-cursor",
          capability: "read_calendar" as const,
          input: { cursor: cjkChunk.nextCursor, offset: 10 },
        } as never,
      ),
    ).rejects.toThrow(/offset cannot be combined with a page cursor/);
    await expect(
      executeTool(
        runtimeOps as never,
        {
          turnId: turn.id,
          sessionId,
          toolCallId: "rc-pg-offset-ids-cursor",
          capability: "read_calendar" as const,
          input: { cursor: movedPage1.nextCursor, offset: 10 },
        } as never,
      ),
    ).rejects.toThrow(/offset cannot be combined with a page cursor/);
  });

  it("preserves 40-CJK-ID selections, filters/fields/approval checks, single socialPostId UUIDs, and max-CJK chunk cursors on PG16", async () => {
    const world = await seed();
    const testDay = day(15);
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        source: "CHAT",
        status: "RUNNING",
        clientTurnId: randomUUID(),
        userMessage:
          "Verify compact index-range exact-ID continuations on PG16.",
        requestedByUserId: world.ownerId,
        capabilityNames: ["read_calendar"],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotContextSnapshot.create({
      data: {
        turnId: turn.id,
        generatedAt: new Date(),
        schemaVersion: 1,
        hash: `hash-${randomUUID()}`,
        packet: jsonInput({ workspace: { marketing: { core: {} } } }),
        byteSize: 64,
        tokenEstimate: 16,
        counts: jsonInput({}),
        omissions: jsonInput({}),
      },
    });
    const authorized = {
      provenance: { network: "mainnet" as const },
      turn: {
        id: turn.id,
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        versionId: "cmo-v28-apply",
        actingUserId: world.ownerId,
        intentId: null,
        intentRevision: 0,
      },
      askedByKind: "OWNER" as const,
      toolCallLimit: 60,
    };
    const runtimeOps = {
      authorize: async () => authorized,
      executeAuthorizedTool: (
        toolInput: Parameters<typeof executeCmoRead>[0],
      ) => executeCmoRead(toolInput, authorized as never),
    };
    const sessionId = randomUUID();

    type PgRangesPage = {
      strategy: { versionId?: string; approved: boolean };
      pieces: {
        id: string;
        socialPostId?: string;
        title?: string;
        channel?: string;
        draft?: string;
        brief?: string;
        partial?: boolean;
        offset?: number;
        nextOffset?: number | null;
        nextCursor?: string;
        chunk?: string;
      }[];
      matched: number;
      more?: number;
      nextCursor?: string;
      remainingIds?: string[];
      note?: string;
    };

    const bigCarousel = (
      id: string,
      title: string,
      overrides: Partial<CmoCalendarEntry> = {},
    ): CmoCalendarEntry => ({
      id,
      date: testDay,
      time: "09:00",
      channel: "instagram",
      format: "carousel",
      title,
      pillar: "Launches",
      status: "idea",
      brief: `Detailed launch carousel $29/mo ${"详细轮播文案说明".repeat(220)}`,
      visual: `多语言视觉设计描述 ${"品牌视觉规范细节".repeat(220)}`,
      draft: `Carousel caption: ${"完整多语言说明文案".repeat(300)}`,
      slides: Array.from(
        { length: 10 },
        (_, i) =>
          `第${i + 1}页 🚀 ${"详细多语言轮播文案".repeat(40)}${i === 9 ? " 尾部定价$29" : ""}`,
      ),
      ...overrides,
    });

    // (a) 40 distinct 62-char CJK IDs with oversized first carousel: every chunk
    // reports exact more: 39, and walking all continuations yields all 40 once.
    const cjk40Ids = Array.from({ length: 40 }, (_, i) =>
      `条目${String(i).padStart(2, "0")}${"中文多语言计划标识条目编号".repeat(5)}`.slice(
        0,
        62,
      ),
    );
    const cjk40Proposal = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            bigCarousel(cjk40Ids[0]!, "PG CJK Carousel 0"),
            ...cjk40Ids.slice(1).map((id, idx) => ({
              id,
              date: testDay,
              time: "09:00",
              channel: "instagram",
              format: "post",
              title: `PG CJK Piece ${idx + 1}`,
              pillar: "Launches",
              status: "idea" as const,
              brief: `PG CJK brief ${idx + 1}`,
            })),
          ]),
        ),
        approvedAt: null,
      },
      select: { id: true },
    });
    const cjkChunk1Call = {
      turnId: turn.id,
      sessionId,
      toolCallId: "rc-pg-cjk40-chunk-1",
      capability: "read_calendar" as const,
      input: { versionId: cjk40Proposal.id, ids: cjk40Ids },
    };
    const cjkChunk1 = (await executeTool(
      runtimeOps as never,
      cjkChunk1Call as never,
    )) as PgRangesPage;
    expect(
      Buffer.byteLength(JSON.stringify(cjkChunk1), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(cjkChunk1.matched).toBe(40);
    expect(cjkChunk1.more).toBe(39);
    expect(cjkChunk1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(
      await executeTool(runtimeOps as never, cjkChunk1Call as never),
    ).toEqual(cjkChunk1);

    const chunks = [cjkChunk1.pieces[0]!.chunk!];
    let chunkCursor = cjkChunk1.pieces[0]!.nextCursor;
    let listCursor = cjkChunk1.nextCursor;
    let chunkIdx = 1;
    while (chunkCursor && chunkIdx < 20) {
      chunkIdx += 1;
      const callInput = {
        turnId: turn.id,
        sessionId,
        toolCallId: `rc-pg-cjk40-chunk-${chunkIdx}`,
        capability: "read_calendar" as const,
        input: { cursor: chunkCursor },
      };
      const part = (await executeTool(
        runtimeOps as never,
        callInput as never,
      )) as PgRangesPage;
      expect(
        Buffer.byteLength(JSON.stringify(part), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      expect(part.more).toBe(39);
      expect(part.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
      expect(part.pieces[0]?.chunk?.length).toBeGreaterThan(0);
      expect(
        await executeTool(runtimeOps as never, callInput as never),
      ).toEqual(part);
      chunks.push(part.pieces[0]!.chunk!);
      chunkCursor = part.pieces[0]!.nextCursor;
      listCursor = part.nextCursor;
    }
    expect(chunkIdx).toBeGreaterThan(1);
    expect(chunkCursor).toBeUndefined();
    const reconstructedCarousel = JSON.parse(chunks.join("")) as { id: string };
    expect(reconstructedCarousel.id).toBe(cjk40Ids[0]);

    const yieldedIds = [reconstructedCarousel.id];
    let pageIdx = 0;
    while (listCursor && pageIdx < 20) {
      pageIdx += 1;
      const callInput = {
        turnId: turn.id,
        sessionId,
        toolCallId: `rc-pg-cjk40-list-${pageIdx}`,
        capability: "read_calendar" as const,
        input: { cursor: listCursor },
      };
      const page = (await executeTool(
        runtimeOps as never,
        callInput as never,
      )) as PgRangesPage;
      expect(
        Buffer.byteLength(JSON.stringify(page), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      expect(
        await executeTool(runtimeOps as never, callInput as never),
      ).toEqual(page);
      yieldedIds.push(...page.pieces.map((p) => p.id));
      listCursor = page.nextCursor;
    }
    expect(listCursor).toBeUndefined();
    expect(yieldedIds).toEqual(cjk40Ids);

    // (b) Filtered ids read (network: "instagram", 4 fields) preserves filter,
    // fields, and fails closed when approved between pages (not "No piece matches").
    const filterProposal = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            bigCarousel("pg-filter-cover", "IG Cover"),
            {
              id: "pg-filter-offer",
              date: testDay,
              time: "10:00",
              channel: "instagram",
              format: "post",
              title: "IG Offer",
              pillar: "Launches",
              status: "idea",
              brief: "Should not appear in projected fields",
              draft: "IG offer draft",
            },
            {
              id: "pg-filter-offer",
              date: testDay,
              time: "11:00",
              channel: "linkedin",
              format: "post",
              title: "LI Offer",
              pillar: "Launches",
              status: "idea",
              brief: "LinkedIn brief",
              draft: "LI offer draft",
            },
          ]),
        ),
        approvedAt: null,
      },
      select: { id: true },
    });
    const filteredP1 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-pg-filter-1",
        capability: "read_calendar" as const,
        input: {
          versionId: filterProposal.id,
          ids: ["pg-filter-cover", "pg-filter-offer"],
          network: "instagram",
          fields: ["title", "channel", "draft", "slides"],
        },
      } as never,
    )) as PgRangesPage;
    expect(filteredP1.more).toBe(1);
    expect(filteredP1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);
    expect(filteredP1.note).toContain("read_calendar({ cursor: nextCursor })");

    const filteredP2 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-pg-filter-2",
        capability: "read_calendar" as const,
        input: { cursor: filteredP1.nextCursor },
      } as never,
    )) as PgRangesPage;
    expect(filteredP2.pieces).toEqual([
      {
        id: "pg-filter-offer",
        title: "IG Offer",
        channel: "instagram",
        draft: "IG offer draft",
      },
    ]);
    expect(filteredP2.pieces[0]?.brief).toBeUndefined();

    await approveMarketingStrategy({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      userId: world.ownerId,
      strategyId: filterProposal.id,
    });
    await expect(
      executeTool(
        runtimeOps as never,
        {
          turnId: turn.id,
          sessionId,
          toolCallId: "rc-pg-filter-after-approve",
          capability: "read_calendar" as const,
          input: { cursor: filteredP1.nextCursor },
        } as never,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );

    // (c) Two pieces sharing planning ID "offer" linked to distinct socialPostId UUIDs:
    // ids: ["cover", uuid1] keeps more: 1 on every chunk and returns ONLY uuid1.
    const uuid1 = randomUUID();
    const uuid2 = randomUUID();
    const uuidProposal = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            bigCarousel("pg-uuid-cover", "UUID Cover"),
            {
              id: "offer",
              socialPostId: uuid1,
              date: testDay,
              time: "10:00",
              channel: "instagram",
              format: "post",
              title: "Offer UUID One",
              pillar: "Launches",
              status: "idea",
              brief: "Offer 1 brief",
            },
            {
              id: "offer",
              socialPostId: uuid2,
              date: testDay,
              time: "11:00",
              channel: "instagram",
              format: "post",
              title: "Offer UUID Two",
              pillar: "Launches",
              status: "idea",
              brief: "Offer 2 brief",
            },
          ]),
        ),
        approvedAt: null,
      },
      select: { id: true },
    });
    const uuidChunk1 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-pg-uuid-1",
        capability: "read_calendar" as const,
        input: { versionId: uuidProposal.id, ids: ["pg-uuid-cover", uuid1] },
      } as never,
    )) as PgRangesPage;
    expect(uuidChunk1.more).toBe(1);
    expect(uuidChunk1.remainingIds).toEqual([uuid1]);

    const uuidChunk2 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-pg-uuid-2",
        capability: "read_calendar" as const,
        input: { cursor: uuidChunk1.pieces[0]!.nextCursor },
      } as never,
    )) as PgRangesPage;
    expect(uuidChunk2.more).toBe(1);
    expect(uuidChunk2.remainingIds).toEqual([uuid1]);

    const uuidNext = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-pg-uuid-3",
        capability: "read_calendar" as const,
        input: { cursor: uuidChunk2.nextCursor },
      } as never,
    )) as PgRangesPage;
    expect(uuidNext.pieces).toHaveLength(1);
    expect(uuidNext.pieces[0]?.socialPostId).toBe(uuid1);
    expect(uuidNext.pieces[0]?.title).toBe("Offer UUID One");
    expect(uuidNext.more).toBeUndefined();

    // (d) 40 x 64-char CJK IDs + max-length CJK pillar/fields + duplicated oversized
    // first entry: both cursors fit, chunk > 0, <= 15,500 B, lossless replay, zero loops.
    const cjk64Ids = Array.from({ length: 40 }, (_, i) =>
      `长项${String(i).padStart(2, "0")}${"中文多语言营销内容计划条目标识码".repeat(4)}`.slice(
        0,
        64,
      ),
    );
    const maxCjkFields = [
      "slides",
      "draft",
      "title",
      ...Array.from({ length: 17 }, (_, i) =>
        `字段${String(i).padStart(2, "0")}${"中文长字段名称标识".repeat(5)}`.slice(
          0,
          40,
        ),
      ),
    ];
    const maxCjkPillar = "支柱".repeat(40);
    const extremeProposal = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            bigCarousel(cjk64Ids[0]!, "PG Extreme Dup 0", {
              pillar: maxCjkPillar,
            }),
            {
              id: cjk64Ids[0]!,
              date: testDay,
              time: "10:00",
              channel: "instagram",
              format: "post",
              title: "PG Extreme Dup 1",
              pillar: maxCjkPillar,
              status: "idea",
              brief: "Extreme dup 1 brief",
            },
            ...cjk64Ids.slice(1).map((id, idx) => ({
              id,
              date: testDay,
              time: "10:00",
              channel: "instagram",
              format: "post",
              title: `PG Extreme Tail ${idx + 1}`,
              pillar: maxCjkPillar,
              status: "idea" as const,
              brief: `Extreme tail brief ${idx + 1}`,
            })),
          ]),
        ),
        approvedAt: null,
      },
      select: { id: true },
    });
    const extremeCall = {
      turnId: turn.id,
      sessionId,
      toolCallId: "rc-pg-extreme-1",
      capability: "read_calendar" as const,
      input: {
        versionId: extremeProposal.id,
        ids: cjk64Ids,
        network: "instagram",
        pillar: maxCjkPillar,
        status: "idea",
        fields: maxCjkFields,
      },
    };
    const extremeP1 = (await executeTool(
      runtimeOps as never,
      extremeCall as never,
    )) as PgRangesPage;
    expect(
      Buffer.byteLength(JSON.stringify(extremeP1), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(extremeP1.pieces[0]?.partial).toBe(true);
    expect(extremeP1.pieces[0]?.chunk?.length).toBeGreaterThan(0);
    expect(extremeP1.pieces[0]?.nextCursor).toMatch(/^v[12]\.[A-Za-z0-9_-]+$/);
    expect(extremeP1.nextCursor).toMatch(/^v[12]\.[A-Za-z0-9_-]+$/);
    expect(extremeP1.more).toBe(40);
    expect(
      await executeTool(runtimeOps as never, extremeCall as never),
    ).toEqual(extremeP1);

    const extremeTitles: string[] = [];
    let extCursor = extremeP1.nextCursor;
    let extStep = 0;
    while (extCursor && extStep < 20) {
      extStep += 1;
      const page = (await executeTool(
        runtimeOps as never,
        {
          turnId: turn.id,
          sessionId,
          toolCallId: `rc-pg-extreme-next-${extStep}`,
          capability: "read_calendar" as const,
          input: { cursor: extCursor },
        } as never,
      )) as PgRangesPage;
      expect(
        Buffer.byteLength(JSON.stringify(page), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      extremeTitles.push(...page.pieces.map((p) => p.title!));
      extCursor = page.nextCursor;
    }
    expect(extCursor).toBeUndefined();
    expect(extremeTitles).toHaveLength(40);
    expect(extremeTitles[0]).toBe("PG Extreme Dup 1");
    expect(extremeTitles[39]).toBe("PG Extreme Tail 39");
  });

  it("hashes unique-ID socialPostId relinks, rechecks chunk target scope/filters on pending and approved calendars, and walks 130 interleaved ranges via v2 deflate on PG16", async () => {
    const world = await seed();
    const testDay = day(16);
    const nextDay = day(17);
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        source: "CHAT",
        status: "RUNNING",
        clientTurnId: randomUUID(),
        userMessage:
          "Verify socialPostId digest, chunk scope rechecks, and 130-range v2 cursors on PG16.",
        requestedByUserId: world.ownerId,
        capabilityNames: ["read_calendar"],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotContextSnapshot.create({
      data: {
        turnId: turn.id,
        generatedAt: new Date(),
        schemaVersion: 1,
        hash: `hash-${randomUUID()}`,
        packet: jsonInput({ workspace: { marketing: { core: {} } } }),
        byteSize: 64,
        tokenEstimate: 16,
        counts: jsonInput({}),
        omissions: jsonInput({}),
      },
    });
    const authorized = {
      provenance: { network: "mainnet" as const },
      turn: {
        id: turn.id,
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        versionId: "cmo-v28-apply",
        actingUserId: world.ownerId,
        intentId: null,
        intentRevision: 0,
      },
      askedByKind: "OWNER" as const,
      toolCallLimit: 80,
    };
    const runtimeOps = {
      authorize: async () => authorized,
      executeAuthorizedTool: (
        toolInput: Parameters<typeof executeCmoRead>[0],
      ) => executeCmoRead(toolInput, authorized as never),
    };
    const sessionId = randomUUID();

    type PgPage = {
      pieces: {
        id: string;
        socialPostId?: string;
        title?: string;
        partial?: boolean;
        nextOffset?: number | null;
        nextCursor?: string;
        chunk?: string;
      }[];
      matched: number;
      more?: number;
      nextCursor?: string;
      note?: string;
    };

    const bigCarousel = (
      id: string,
      title: string,
      overrides: Partial<CmoCalendarEntry> = {},
    ): CmoCalendarEntry => ({
      id,
      date: testDay,
      time: "09:00",
      channel: "instagram",
      format: "carousel",
      title,
      pillar: "Launches",
      status: "idea",
      brief: `Detailed launch carousel $29/mo ${"详细轮播文案说明".repeat(220)}`,
      visual: `多语言视觉设计描述 ${"品牌视觉规范细节".repeat(220)}`,
      draft: `Carousel caption: ${"完整多语言说明文案".repeat(300)}`,
      slides: Array.from(
        { length: 10 },
        (_, i) =>
          `第${i + 1}页 🚀 ${"详细多语言轮播文案".repeat(40)}${i === 9 ? " 尾部定价$29" : ""}`,
      ),
      ...overrides,
    });

    // (a) Relinking a pending unique-ID entry from uuidA -> uuidB via
    // saveCmoStrategy(part: "patch") between pages fails closed requesting restart.
    const uuidA = randomUUID();
    const uuidB = randomUUID();
    const relinkProposal = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            bigCarousel("pg-relink-cover", "PG Relink Cover"),
            {
              id: "pg-unique-slot",
              socialPostId: uuidA,
              date: testDay,
              time: "10:00",
              channel: "instagram",
              format: "post",
              title: "Post Linked To A",
              pillar: "Launches",
              status: "idea",
              brief: "Slot A brief",
            },
          ]),
        ),
        approvedAt: null,
      },
      select: { id: true },
    });
    const relinkP1 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-pg-r33-relink-1",
        capability: "read_calendar" as const,
        input: {
          versionId: relinkProposal.id,
          ids: ["pg-relink-cover", uuidA],
        },
      } as never,
    )) as PgPage;
    expect(relinkP1.more).toBe(1);
    expect(relinkP1.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    const patchedRelink = await saveCmoStrategy(
      { sokoBotId: bot.id },
      {
        calendar: [
          {
            id: "pg-unique-slot",
            socialPostId: uuidB,
            date: testDay,
            time: "10:00",
            channel: "instagram",
            format: "post",
            title: "Post Linked To B",
            pillar: "Launches",
            status: "idea",
            brief: "Slot B brief",
          },
        ],
      },
      {
        part: "patch",
        baseVersionId: relinkProposal.id,
        candidateId: relinkProposal.id,
      },
    );
    expect(patchedRelink.id).toBe(relinkProposal.id);

    await expect(
      executeTool(
        runtimeOps as never,
        {
          turnId: turn.id,
          sessionId,
          toolCallId: "rc-pg-r33-relink-2",
          capability: "read_calendar" as const,
          input: { cursor: relinkP1.nextCursor },
        } as never,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );

    // (b) Chunk resume rechecks both network filter and [from, to] date bounds on
    // pending patches AND live updateSocialPost reschedules on approved calendars,
    // even when projected fields omit channel/date (keeping targetDigest unchanged).
    const scopeFields = ["title", "slides", "brief", "visual", "draft"];
    const pendingCarouselEntry = bigCarousel(
      "pg-scope-pending",
      "PG Scope Pending",
    );
    const pendingScopeProposal = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([pendingCarouselEntry])),
        approvedAt: null,
      },
      select: { id: true },
    });
    const pendingChunk1 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-pg-r33-scope-pending-1",
        capability: "read_calendar" as const,
        input: {
          versionId: pendingScopeProposal.id,
          from: testDay,
          to: testDay,
          network: "instagram",
          fields: scopeFields,
        },
      } as never,
    )) as PgPage;
    expect(pendingChunk1.pieces[0]?.partial).toBe(true);
    expect(pendingChunk1.pieces[0]?.nextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+$/);

    // Pending network flip instagram -> linkedin fails closed on chunk resume.
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      {
        calendar: [{ ...pendingCarouselEntry, channel: "linkedin" }],
      },
      {
        part: "patch",
        baseVersionId: pendingScopeProposal.id,
        candidateId: pendingScopeProposal.id,
      },
    );
    await expect(
      executeTool(
        runtimeOps as never,
        {
          turnId: turn.id,
          sessionId,
          toolCallId: "rc-pg-r33-scope-pending-net",
          capability: "read_calendar" as const,
          input: { cursor: pendingChunk1.pieces[0]!.nextCursor },
        } as never,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );

    // Pending date move to nextDay outside [from, to] fails closed on chunk resume.
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      {
        calendar: [
          { ...pendingCarouselEntry, channel: "instagram", date: nextDay },
        ],
      },
      {
        part: "patch",
        baseVersionId: pendingScopeProposal.id,
        candidateId: pendingScopeProposal.id,
      },
    );
    await expect(
      executeTool(
        runtimeOps as never,
        {
          turnId: turn.id,
          sessionId,
          toolCallId: "rc-pg-r33-scope-pending-date",
          capability: "read_calendar" as const,
          input: { cursor: pendingChunk1.pieces[0]!.nextCursor },
        } as never,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );

    // Approved materialized SocialPost rescheduled to nextDay outside [from, to]
    // via updateSocialPost fails closed on chunk resume (0 leaked chars).
    const approvedScopeProposal = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            bigCarousel("pg-scope-approved", "PG Scope Approved", {
              channel: "x",
            }),
          ]),
        ),
        approvedAt: null,
      },
      select: { id: true },
    });
    await approveMarketingStrategy({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      userId: world.ownerId,
      strategyId: approvedScopeProposal.id,
    });
    const approvedChunk1 = (await executeTool(
      runtimeOps as never,
      {
        turnId: turn.id,
        sessionId,
        toolCallId: "rc-pg-r33-scope-approved-1",
        capability: "read_calendar" as const,
        input: {
          versionId: approvedScopeProposal.id,
          from: testDay,
          to: testDay,
          network: "x",
          fields: scopeFields,
        },
      } as never,
    )) as PgPage;
    expect(approvedChunk1.pieces[0]?.partial).toBe(true);
    expect(approvedChunk1.pieces[0]?.nextCursor).toMatch(
      /^v1\.[A-Za-z0-9_-]+$/,
    );
    const materializedPostId = approvedChunk1.pieces[0]!.id;

    await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: materializedPostId,
      revision: 0,
      scheduledAt: new Date(`${nextDay}T09:00:00.000Z`),
    });
    await expect(
      executeTool(
        runtimeOps as never,
        {
          turnId: turn.id,
          sessionId,
          toolCallId: "rc-pg-r33-scope-approved-moved",
          capability: "read_calendar" as const,
          input: { cursor: approvedChunk1.pieces[0]!.nextCursor },
        } as never,
      ),
    ).rejects.toThrow(
      /The strategy calendar changed; call read_calendar again without cursor to restart/,
    );

    // (c) 130 interleaved matching entries across 34 requested IDs (cover + 33
    // socialPostId UUIDs, interleaved with 130 non-matching entries -> 130
    // non-contiguous ranges): BOTH page and chunk cursors compress via v2.,
    // decode cleanly, walk all 131 pieces once, <= 15,500 B, lossless replay.
    const uuids33 = Array.from({ length: 33 }, () => randomUUID());
    const interleavedEntries: CmoCalendarEntry[] = [
      bigCarousel("000-pg-cover", "PG Interleaved Cover"),
    ];
    const expectedByUuid = new Map<string, string[]>();
    for (const uuid of uuids33) expectedByUuid.set(uuid, []);
    for (let i = 0; i < 130; i += 1) {
      const uuid = uuids33[i % uuids33.length]!;
      const title = `PG Matched ${i}`;
      expectedByUuid.get(uuid)!.push(title);
      interleavedEntries.push(
        {
          id: `m-${String(i).padStart(3, "0")}-a`,
          socialPostId: uuid,
          date: testDay,
          time: "10:00",
          channel: "instagram",
          format: "post",
          title,
          pillar: "Launches",
          status: "idea",
          brief: `Match brief ${i}`,
        },
        {
          id: `m-${String(i).padStart(3, "0")}-b`,
          date: testDay,
          time: "10:00",
          channel: "instagram",
          format: "post",
          title: `PG Noise ${i}`,
          pillar: "Launches",
          status: "idea",
          brief: `Noise brief ${i}`,
        },
      );
    }
    const expectedTitles = [
      "PG Interleaved Cover",
      ...uuids33.flatMap((uuid) => expectedByUuid.get(uuid)!),
    ];
    const interleavedProposal = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan(interleavedEntries)),
        approvedAt: null,
      },
      select: { id: true },
    });

    const firstCall = {
      turnId: turn.id,
      sessionId,
      toolCallId: "rc-pg-r33-130-chunk-1",
      capability: "read_calendar" as const,
      input: {
        versionId: interleavedProposal.id,
        ids: ["000-pg-cover", ...uuids33],
      },
    };
    const firstChunk = (await executeTool(
      runtimeOps as never,
      firstCall as never,
    )) as PgPage;
    expect(
      Buffer.byteLength(JSON.stringify(firstChunk), "utf8"),
    ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
    expect(await executeTool(runtimeOps as never, firstCall as never)).toEqual(
      firstChunk,
    );
    expect(firstChunk.matched).toBe(131);
    expect(firstChunk.more).toBe(130);
    expect(firstChunk.pieces[0]?.nextCursor).toMatch(/^v2\.[A-Za-z0-9_-]+$/);
    expect(firstChunk.nextCursor).toMatch(/^v2\.[A-Za-z0-9_-]+$/);

    const coverParts = [firstChunk.pieces[0]!.chunk!];
    let chunkCursor = firstChunk.pieces[0]!.nextCursor;
    let pageCursor = firstChunk.nextCursor;
    let chunkIdx = 1;
    while (chunkCursor && chunkIdx < 20) {
      chunkIdx += 1;
      const callInput = {
        turnId: turn.id,
        sessionId,
        toolCallId: `rc-pg-r33-130-chunk-${chunkIdx}`,
        capability: "read_calendar" as const,
        input: { cursor: chunkCursor },
      };
      const part = (await executeTool(
        runtimeOps as never,
        callInput as never,
      )) as PgPage;
      expect(
        Buffer.byteLength(JSON.stringify(part), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      expect(
        await executeTool(runtimeOps as never, callInput as never),
      ).toEqual(part);
      expect(part.more).toBe(130);
      coverParts.push(part.pieces[0]!.chunk!);
      chunkCursor = part.pieces[0]!.nextCursor;
      pageCursor = part.nextCursor;
    }
    expect(chunkCursor).toBeUndefined();
    const coverParsed = JSON.parse(coverParts.join("")) as { title: string };
    expect(coverParsed.title).toBe("PG Interleaved Cover");

    const walkedTitles = [coverParsed.title];
    let pageIdx = 0;
    while (pageCursor && pageIdx < 20) {
      pageIdx += 1;
      const callInput = {
        turnId: turn.id,
        sessionId,
        toolCallId: `rc-pg-r33-130-page-${pageIdx}`,
        capability: "read_calendar" as const,
        input: { cursor: pageCursor },
      };
      const page = (await executeTool(
        runtimeOps as never,
        callInput as never,
      )) as PgPage;
      expect(
        Buffer.byteLength(JSON.stringify(page), "utf8"),
      ).toBeLessThanOrEqual(CMO_CALENDAR_RESPONSE_CAP_BYTES);
      expect(
        await executeTool(runtimeOps as never, callInput as never),
      ).toEqual(page);
      walkedTitles.push(...page.pieces.map((p) => p.title!));
      pageCursor = page.nextCursor;
    }
    expect(pageCursor).toBeUndefined();
    expect(walkedTitles).toEqual(expectedTitles);
  });

  it("materializes drafts for un-skipped, edited unmaterialized, and canceled-post entries without duplicating published or failed posts (Gap #1a)", async () => {
    const world = await seed();
    const unskipBase: CmoCalendarEntry = {
      ...entry("unskip", 3, "linkedin", "Skipped LinkedIn post."),
      status: "skipped",
    };
    const unmatEditBase = entry(
      "unmat-edit",
      4,
      "linkedin",
      "Original unmaterialized booking brief.",
    );
    const wasCanceledBase = entry(
      "was-canceled",
      5,
      "x",
      "Original canceled X post.",
    );
    const unmatKeepBase = entry(
      "unmat-keep",
      6,
      "linkedin",
      "Untouched unmaterialized post.",
    );
    const alreadyPubBase = entry(
      "already-pub",
      2,
      "x",
      "Already published early.",
    );
    const alreadyFailedBase = entry(
      "already-failed",
      3,
      "x",
      "Already failed publish.",
    );

    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput(
          plan([
            unskipBase,
            unmatEditBase,
            wasCanceledBase,
            unmatKeepBase,
            alreadyPubBase,
            alreadyFailedBase,
          ]),
        ),
      },
      select: { updatedAt: true },
    });

    // Seed a CANCELED post for was-canceled, a PUBLISHED post for already-pub,
    // and a FAILED post for already-failed. Leave unskip, unmat-edit, and unmat-keep
    // with zero SocialPost rows.
    await prisma.socialPost.createMany({
      data: [
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          provider: "x",
          text: "Old canceled text",
          status: "CANCELED",
          canceledAt: new Date(),
          scheduledAt: new Date(`${day(5)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          marketingStrategyId: world.baseId,
          planning: jsonInput({
            id: "was-canceled",
            title: "Piece was-canceled",
            format: "post",
          }),
        },
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          provider: "x",
          text: "Already published text",
          status: "PUBLISHED",
          publishedAt: new Date(),
          scheduledAt: new Date(`${day(2)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          marketingStrategyId: world.baseId,
          planning: jsonInput({
            id: "already-pub",
            title: "Piece already-pub",
            format: "post",
          }),
        },
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          provider: "x",
          text: "Already failed text",
          status: "FAILED",
          lastError: "503 error",
          scheduledAt: new Date(`${day(3)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          marketingStrategyId: world.baseId,
          planning: jsonInput({
            id: "already-failed",
            title: "Piece already-failed",
            format: "post",
          }),
        },
      ],
    });

    const cand = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            { ...unskipBase, status: "idea" },
            {
              ...unmatEditBase,
              brief: "Updated booking brief with verified customer proof.",
            },
            {
              ...wasCanceledBase,
              brief: "Fresh X pitch replacing the canceled draft.",
            },
            unmatKeepBase,
            { ...alreadyPubBase, brief: "Edited brief on published entry." },
            { ...alreadyFailedBase, brief: "Edited brief on failed entry." },
          ]),
        ),
      },
      select: { id: true },
    });

    const outcome = await applyCmoChange({
      candidateId: cand.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: baseRow.updatedAt.toISOString(),
      },
    });
    expect(outcome.applied).toBe(true);
    if (outcome.applied) {
      expect(outcome.refused).toEqual([]);
      expect(outcome.receipts).toHaveLength(3);
      expect(outcome.receipts).toEqual(
        expect.arrayContaining([
          expect.stringContaining('Added a linkedin draft "Piece unskip"'),
          expect.stringContaining('Added a linkedin draft "Piece unmat-edit"'),
          expect.stringContaining('Added a x draft "Piece was-canceled"'),
        ]),
      );
    }

    const candDrafts = await prisma.socialPost.findMany({
      where: {
        projectId: world.projectId,
        marketingStrategyId: cand.id,
        status: "DRAFT",
      },
      select: { id: true, provider: true, text: true, planning: true },
    });
    const createdByEntry = new Map(
      candDrafts
        .map((row) => {
          const planId = (row.planning as { id?: string } | null)?.id;
          return planId ? ([planId, row] as const) : null;
        })
        .filter(
          (pair): pair is readonly [string, (typeof candDrafts)[number]] =>
            Boolean(pair),
        ),
    );
    expect(createdByEntry.has("unskip")).toBe(true);
    expect(createdByEntry.get("unmat-edit")?.text).toContain(
      "Updated booking brief with verified customer proof.",
    );
    expect(createdByEntry.get("was-canceled")?.text).toContain(
      "Fresh X pitch replacing the canceled draft.",
    );
    expect(createdByEntry.has("unmat-keep")).toBe(false);
    expect(createdByEntry.has("already-pub")).toBe(false);
    expect(createdByEntry.has("already-failed")).toBe(false);

    // Original PUBLISHED and FAILED posts remain untouched with no duplicates.
    const pubRows = await prisma.socialPost.findMany({
      where: {
        projectId: world.projectId,
        planning: { path: ["id"], equals: "already-pub" },
      },
      select: { status: true },
    });
    expect(pubRows).toEqual([{ status: "PUBLISHED" }]);
    const failedRows = await prisma.socialPost.findMany({
      where: {
        projectId: world.projectId,
        planning: { path: ["id"], equals: "already-failed" },
      },
      select: { status: true },
    });
    expect(failedRows).toEqual([{ status: "FAILED" }]);

    // Part 2: Rollback cleanly cancels a newly materialized draft for an edited
    // unmaterialized base entry if commit fails (base_changed).
    const approvedNow = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: cand.id },
      select: { updatedAt: true },
    });
    const rollbackCand = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            { ...unskipBase, status: "idea" },
            {
              ...unmatEditBase,
              brief: "Updated booking brief with verified customer proof.",
            },
            {
              ...wasCanceledBase,
              brief: "Fresh X pitch replacing the canceled draft.",
            },
            {
              ...unmatKeepBase,
              brief: "Edited unmaterialized entry that will roll back.",
            },
            { ...alreadyPubBase, brief: "Edited brief on published entry." },
            { ...alreadyFailedBase, brief: "Edited brief on failed entry." },
          ]),
        ),
      },
      select: { id: true },
    });
    const socialPosts = await import("@/services/social-posts.service");
    const realCreate = socialPosts.createPlannedSocialPost;
    let rolledBackPostId: string | undefined;
    const createSpy = vi
      .spyOn(socialPosts, "createPlannedSocialPost")
      .mockImplementationOnce(async (input) => {
        const res = await realCreate(input);
        rolledBackPostId = res.id;
        await prisma.marketingStrategy.update({
          where: { id: cand.id },
          data: { updatedAt: new Date(Date.now() + 60_000) },
        });
        return res;
      });
    try {
      const rbOutcome = await applyCmoChange({
        candidateId: rollbackCand.id,
        userId: world.ownerId,
        expectedBase: {
          versionId: cand.id,
          updatedAt: approvedNow.updatedAt.toISOString(),
        },
      });
      expect(rbOutcome.applied).toBe(false);
    } finally {
      createSpy.mockRestore();
    }
    expect(rolledBackPostId).toBeDefined();
    expect((await read(rolledBackPostId!)).status).toBe("CANCELED");
  });

  it("prevents duplicate active drafts when production races apply on an unmaterialized entry (Finding 1)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const unmatBase = entry(
      "race-entry",
      4,
      "x",
      "Original unmaterialized brief.",
    );
    const unmatNext = entry(
      "race-entry",
      4,
      "x",
      "Owner-approved updated brief with $19 pricing.",
    );
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([unmatBase])) },
      select: { updatedAt: true },
    });

    // (a) saveCmoStrategy(part: "pieces") MUST reject with CmoConflictError while an apply is open.
    const candA = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([unmatNext])),
      },
      select: { id: true },
    });
    await beginCmoChangeApply({
      candidateId: candA.id,
      baseVersionId: world.baseId,
      baseUpdatedAt: baseRow.updatedAt.toISOString(),
      actorUserId: world.ownerId,
    });
    await expect(
      saveCmoStrategy(
        { sokoBotId: bot.id },
        { calendar: [unmatBase] },
        { part: "pieces" },
      ),
    ).rejects.toBeInstanceOf(CmoConflictError);
    await setCmoApplyState(candA.id, "undoing");
    await setCmoApplyState(candA.id, "undone");

    // (b) If a concurrent writer materializes the entry on base BEFORE createPlannedSocialPost,
    // createPlannedSocialPost throws PlannedSocialPostEntryExistsError and apply rolls back
    // (NOT soft-refused + committed with stale draft!).
    const candB = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([unmatNext])),
      },
      select: { id: true },
    });
    const socialPosts = await import("@/services/social-posts.service");
    const realCreate = socialPosts.createPlannedSocialPost;
    const preCreateSpy = vi
      .spyOn(socialPosts, "createPlannedSocialPost")
      .mockImplementationOnce(async (input) => {
        await planMarketingStrategyPosts(prisma, {
          version: { id: world.baseId, projectId: world.projectId },
          workspaceId: world.workspaceId,
          entries: [unmatBase],
          creator: { sokoBotId: bot.id },
        });
        return realCreate(input);
      });
    try {
      const outB = await applyCmoChange({
        candidateId: candB.id,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: baseRow.updatedAt.toISOString(),
        },
      });
      expect(outB.applied).toBe(false);
    } finally {
      preCreateSpy.mockRestore();
    }
    const activeAfterB = await prisma.socialPost.findMany({
      where: {
        projectId: world.projectId,
        status: { not: "CANCELED" },
        planning: { path: ["id"], equals: "race-entry" },
      },
      select: { id: true, marketingStrategyId: true },
    });
    expect(activeAfterB).toHaveLength(1);
    expect(activeAfterB[0]?.marketingStrategyId).toBe(world.baseId);
    const stillApprovedB = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { approvedAt: true },
    });
    expect(stillApprovedB.approvedAt).not.toBeNull();

    // Clean up the base draft before testing commit-time overlap detection.
    await prisma.socialPost.deleteMany({
      where: {
        projectId: world.projectId,
        planning: { path: ["id"], equals: "race-entry" },
      },
    });

    // (c) If a concurrent writer materializes the entry on base AFTER createPlannedSocialPost
    // and BEFORE commitCmoChangeApply, commit returns base_changed and rolls back candidate's draft.
    const candC = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([unmatNext])),
      },
      select: { id: true },
    });
    let candDraftId: string | undefined;
    const postCreateSpy = vi
      .spyOn(socialPosts, "createPlannedSocialPost")
      .mockImplementationOnce(async (input) => {
        const made = await realCreate(input);
        candDraftId = made.id;
        await planMarketingStrategyPosts(prisma, {
          version: { id: world.baseId, projectId: world.projectId },
          workspaceId: world.workspaceId,
          entries: [unmatBase],
          creator: { sokoBotId: bot.id },
        });
        return made;
      });
    try {
      const outC = await applyCmoChange({
        candidateId: candC.id,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: baseRow.updatedAt.toISOString(),
        },
      });
      expect(outC.applied).toBe(false);
    } finally {
      postCreateSpy.mockRestore();
    }
    expect(candDraftId).toBeDefined();
    expect((await read(candDraftId!)).status).toBe("CANCELED");
    const activeAfterC = await prisma.socialPost.findMany({
      where: {
        projectId: world.projectId,
        status: { not: "CANCELED" },
        planning: { path: ["id"], equals: "race-entry" },
      },
      select: { id: true, marketingStrategyId: true },
    });
    expect(activeAfterC).toHaveLength(1);
    expect(activeAfterC[0]?.marketingStrategyId).toBe(world.baseId);
  });

  it("fails closed when production materializes an unmaterialized entry during verification, and updates the materialized post on retry (Finding 2)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const postBase = entry("brief-race", 4, "x", "Show our checkout speed.");
    const postNext = entry(
      "brief-race",
      4,
      "x",
      "Show our 2-second checkout with $19 launch pricing.",
    );
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([postBase])) },
      select: { updatedAt: true },
    });
    const cand1 = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([postNext])),
      },
      select: { id: true },
    });

    // Part A: Production materializes the old brief DURING verification.
    // applyCmoChange MUST reject the op-set drift (create -> update) instead of approving silently.
    const raced = await applyCmoChange({
      candidateId: cand1.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: baseRow.updatedAt.toISOString(),
      },
      ownerAuthorization: {
        ownerMessage:
          "Update the checkout post brief to highlight $19 launch pricing.",
        verify: async () => {
          await planMarketingStrategyPosts(prisma, {
            version: { id: world.baseId, projectId: world.projectId },
            workspaceId: world.workspaceId,
            entries: [postBase],
            creator: { sokoBotId: bot.id },
          });
          return { approved: true, costUsd: 0 };
        },
      },
    });
    expect(raced.applied).toBe(false);
    const baseStillApproved = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { approvedAt: true, updatedAt: true },
    });
    expect(baseStillApproved.approvedAt).not.toBeNull();

    const materialized = await prisma.socialPost.findFirstOrThrow({
      where: {
        projectId: world.projectId,
        marketingStrategyId: world.baseId,
        status: { not: "CANCELED" },
        planning: { path: ["id"], equals: "brief-race" },
      },
      select: { id: true },
    });

    // Part B: Retrying apply against the now-materialized post replans as update,
    // writes the updated brief into planning/placeholder text, and approves cleanly.
    const cand2 = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([postNext])),
      },
      select: { id: true },
    });
    const retried = await applyCmoChange({
      candidateId: cand2.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: baseStillApproved.updatedAt.toISOString(),
      },
      ownerAuthorization: {
        ownerMessage:
          "Update the checkout post brief to highlight $19 launch pricing.",
        verify: async () => ({ approved: true, costUsd: 0 }),
      },
    });
    expect(retried.applied).toBe(true);
    const updatedPost = await prisma.socialPost.findUniqueOrThrow({
      where: { id: materialized.id },
      select: { marketingStrategyId: true, text: true, planning: true },
    });
    expect(updatedPost.marketingStrategyId).toBe(cand2.id);
    expect((updatedPost.planning as { brief?: string } | null)?.brief).toBe(
      "Show our 2-second checkout with $19 launch pricing.",
    );
    expect(updatedPost.text).toContain("$19 launch pricing");
  });

  it("excludes active/unapproved candidate drafts from listOutsidePlanUpcomingPosts and fails closed on stale strategy snapshots (Finding 3)", async () => {
    const world = await seed();
    // Create an active applying candidate with a newly created draft.
    await beginCmoChangeApply({
      candidateId: world.candidateId,
      baseVersionId: world.baseId,
      baseUpdatedAt: world.baseUpdatedAt,
      actorUserId: world.ownerId,
    });
    const activeCandDraft = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.candidateId,
        provider: "x",
        text: "In-flight competing candidate draft.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "add",
          title: "Piece add",
          format: "post",
          applyCreateOpId: randomUUID(),
        }),
      },
      select: { id: true },
    });
    const standalone = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        provider: "linkedin",
        text: "Genuine standalone post.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(5)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
      },
      select: { id: true },
    });

    const planIds = new Set(BASE.map((item) => item.id));
    // Against the approved base: active candidate draft MUST be excluded, standalone included.
    const liveOutside = await listOutsidePlanUpcomingPosts({
      projectId: world.projectId,
      strategyId: world.baseId,
      planIds,
    });
    expect(liveOutside.incomplete).toBeUndefined();
    expect(liveOutside.items.map((item) => item.id)).toEqual([standalone.id]);
    expect(liveOutside.items.map((item) => item.id)).not.toContain(
      activeCandDraft.id,
    );

    // Against null or an unapproved strategy while an approved strategy has primary posts:
    // MUST fail closed (incomplete: true, items: []) instead of exposing approved primary posts!
    const staleNull = await listOutsidePlanUpcomingPosts({
      projectId: world.projectId,
      strategyId: null,
      planIds: new Set(),
    });
    expect(staleNull).toEqual({ items: [], more: 0, incomplete: true });

    const stalePending = await listOutsidePlanUpcomingPosts({
      projectId: world.projectId,
      strategyId: world.candidateId,
      planIds: new Set(),
    });
    expect(stalePending).toEqual({ items: [], more: 0, incomplete: true });
  });

  it("loads completed source-read tool calls in order and marks truncation over budget (Finding 4)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        clientTurnId: `turn-${randomUUID()}`,
        source: "CHAT",
        status: "RUNNING",
        versionId: "cmo-v28-apply",
        userMessage: "Use the attached price list and pricing page.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotToolCall.createMany({
      data: [
        {
          turnId: turn.id,
          toolCallId: "tc-file-1",
          capability: "read_file",
          inputHash: "hash-file-1",
          status: "COMPLETED",
          input: jsonInput({ fileId: "file-price-1" }),
          result: jsonInput({
            name: "price-list.pdf",
            text: "Starter plan is $19/month.",
          }),
        },
        {
          turnId: turn.id,
          toolCallId: "tc-web-2",
          capability: "web_fetch",
          inputHash: "hash-web-2",
          status: "COMPLETED",
          input: jsonInput({ url: "https://example.test/pricing" }),
          result: jsonInput({
            output: "Pro plan is $49/month with unlimited seats.",
            sources: ["https://example.test/pricing"],
          }),
        },
        {
          turnId: turn.id,
          toolCallId: "tc-failed-3",
          capability: "web_fetch",
          inputHash: "hash-failed-3",
          status: "FAILED",
          input: jsonInput({ url: "https://example.test/404" }),
          result: jsonInput({ output: "Not found" }),
        },
        {
          turnId: turn.id,
          toolCallId: "tc-other-4",
          capability: "save_strategy",
          inputHash: "hash-other-4",
          status: "COMPLETED",
          input: jsonInput({ part: "patch" }),
          result: jsonInput({ versionId: world.candidateId }),
        },
      ],
    });

    const loaded = await loadTurnSourceExcerpts(turn.id);
    expect(loaded.truncated).toBe(false);
    expect(loaded.excerpts).toHaveLength(2);
    expect(loaded.excerpts[0]).toMatchObject({
      tool: "read_file",
      target: "file-price-1",
      content: expect.stringContaining("$19/month"),
    });
    expect(loaded.excerpts[1]).toEqual({
      tool: "web_fetch",
      target: "https://example.test/pricing",
      content: "Pro plan is $49/month with unlimited seats.",
    });

    // Adding an oversized source read marks truncated: true (fail closed).
    await prisma.sokoBotToolCall.create({
      data: {
        turnId: turn.id,
        toolCallId: "tc-huge-5",
        capability: "read_file",
        inputHash: "hash-huge-5",
        status: "COMPLETED",
        input: jsonInput({ fileId: "file-huge" }),
        result: jsonInput({ text: "x".repeat(25_000) }),
      },
    });
    const overBudget = await loadTurnSourceExcerpts(turn.id);
    expect(overBudget.truncated).toBe(true);
  });

  it("refuses late production saveCmoStrategy(part: 'pieces') after an approved move or same-version revision bump (Gap 1)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    // Capture post revision BEFORE owner's 3-day move (day(2) -> day(5)).
    const basePostsBefore = await listMarketingStrategyPosts({
      id: world.baseId,
      projectId: world.projectId,
    });
    const moveRevBefore = basePostsBefore.find(
      (post) => post.entry.id === world.posts.move.id,
    )?.revision;
    expect(moveRevBefore).toBeTypeOf("number");

    // Owner applies a 3-day move (day(2) -> day(5)), approving a new strategy version.
    const movedCand = await saveCmoStrategy(
      { sokoBotId: bot.id },
      { calendar: [entry("move", 5, "x")] },
      { part: "patch", baseVersionId: world.baseId },
    );
    const movedOutcome = await applyCmoChange({
      candidateId: movedCand.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
    });
    expect(movedOutcome.applied).toBe(true);

    // Late production write carrying the old strategy version MUST reject under lock!
    const staleEntry: CmoCalendarEntry = {
      ...entry("move", 2, "x"),
      id: world.posts.move.id,
      visual: "Old production scene",
    };
    await expect(
      saveCmoStrategy(
        { sokoBotId: bot.id },
        { calendar: [staleEntry] },
        {
          part: "pieces",
          baseVersionId: world.baseId,
          expectedPostRevisions: { [world.posts.move.id]: moveRevBefore! },
        },
      ),
    ).rejects.toBeInstanceOf(CmoConflictError);

    // Post stays on its moved date (day(5)), never reversed back to day(2).
    const movedPost = await prisma.socialPost.findUniqueOrThrow({
      where: { id: world.posts.move.id },
      select: { scheduledAt: true, revision: true, marketingStrategyId: true },
    });
    expect(movedPost.marketingStrategyId).toBe(movedCand.id);
    expect(movedPost.scheduledAt?.toISOString().slice(0, 10)).toBe(day(5));

    // Even on the SAME approved strategy version, a stale post revision MUST reject!
    const bumped = await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: world.posts.move.id,
      revision: movedPost.revision,
      scheduledAt: new Date(`${day(6)}T09:00:00Z`),
    });
    await expect(
      saveCmoStrategy(
        { sokoBotId: bot.id },
        {
          calendar: [
            {
              ...entry("move", 5, "x"),
              id: world.posts.move.id,
              visual: "Late",
            },
          ],
        },
        {
          part: "pieces",
          baseVersionId: movedCand.id,
          expectedPostRevisions: { [world.posts.move.id]: movedPost.revision },
        },
      ),
    ).rejects.toBeInstanceOf(CmoConflictError);

    const stillOnDay6 = await prisma.socialPost.findUniqueOrThrow({
      where: { id: world.posts.move.id },
      select: { scheduledAt: true, revision: true },
    });
    expect(stillOnDay6.revision).toBe(bumped.revision);
    expect(stillOnDay6.scheduledAt?.toISOString().slice(0, 10)).toBe(day(6));
  });

  it("marks persistedToolResult-truncated price-sheet receipts as truncated and fails closed in applyCmoChange (Gap 5)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        clientTurnId: `chat:gap5:${randomUUID()}`,
        source: "CHAT",
        status: "RUNNING",
        versionId: "cmo-v28-apply",
        userMessage:
          "Update our wholesale price from the attached price sheet.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    const sharedCatalog = `Retail price: $99/month. ${"product-row ".repeat(2_200)}`;
    const persistedA = persistedToolResult(
      { text: `${sharedCatalog} Wholesale price: $19/month.` },
      "read_file",
    );
    const persistedB = persistedToolResult(
      { text: `${sharedCatalog} Wholesale price: $49/month.` },
      "read_file",
    );
    expect(persistedA).toEqual(persistedB);
    expect((persistedA as { truncated?: boolean }).truncated).toBe(true);

    await prisma.sokoBotToolCall.create({
      data: {
        turnId: turn.id,
        toolCallId: "tc-price-sheet-trunc",
        capability: "read_file",
        inputHash: "hash-price-sheet-trunc",
        status: "COMPLETED",
        input: jsonInput({ fileId: "price-sheet-2026" }),
        result: persistedA,
      },
    });

    const loaded = await loadTurnSourceExcerpts(turn.id);
    expect(loaded.truncated).toBe(false);
    expect(loaded.excerpts).toHaveLength(1);
    expect(loaded.excerpts[0]).toMatchObject({
      tool: "read_file",
      target: "price-sheet-2026",
      truncated: true,
    });

    // Candidate copies the visible $99 retail price as wholesale while the real wholesale
    // section was clipped by persistedToolResult. Even with TWO POSITIVE stub scores (0.95/0.95),
    // Core MUST deterministically reject (zero Jev calls) and leave the candidate unapproved!
    await prisma.marketingStrategy.update({
      where: { id: world.candidateId },
      data: {
        plan: jsonInput(
          plan([
            ...BASE.filter((item) => item.id !== "price"),
            entry("price", 3, "x", "Wholesale price: $99/month."),
          ]),
        ),
      },
    });
    let evaluateCalls = 0;
    const outcome = await applyCmoChange({
      candidateId: world.candidateId,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
      ownerAuthorization: {
        ownerMessage:
          "Update our wholesale price from the attached price sheet.",
        sourceExcerpts: loaded.excerpts,
        sourceExcerptsTruncated: loaded.truncated,
        verify: (verifyInput) =>
          ownerChatAuthorizesCandidate(verifyInput, (async () => {
            evaluateCalls += 1;
            return {
              answers: new Map([
                [
                  "candidateMatchesOwnerRequest",
                  { type: "boolean" as const, probability: 0.95 },
                ],
                [
                  "candidateFactsGrounded",
                  { type: "boolean" as const, probability: 0.95 },
                ],
              ]),
              costUsd: 0.00001,
            };
          }) as never),
      },
    });
    expect(evaluateCalls).toBe(0);
    expect(outcome).toMatchObject({
      applied: false,
      reason: expect.stringContaining("facts or prices"),
    });
    const cand = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.candidateId },
      select: { approvedAt: true },
    });
    expect(cand.approvedAt).toBeNull();
  });

  it("enforces atomic revision checks inside planMarketingStrategyPosts (rolling back the batch) and guards direct production save_strategy calls (Finding 1)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const baseRow = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { id: true, approvedAt: true },
    });
    const keepBefore = await prisma.socialPost.findUniqueOrThrow({
      where: { id: world.posts.keep.id },
      select: { id: true, revision: true, text: true },
    });
    const moveBefore = await prisma.socialPost.findUniqueOrThrow({
      where: { id: world.posts.move.id },
      select: { id: true, revision: true, text: true, scheduledAt: true },
    });

    // 1a: Concurrent owner caption edit commits AFTER planMarketingStrategyPosts reads
    // revision 0 and BEFORE the second post's Social write: conditional updateMany
    // fails and rolls back the FIRST post's write in the same transaction too.
    let ownerEdited = false;
    await expect(
      prisma.$transaction(async (tx) => {
        const origUpdateMany = tx.socialPost.updateMany.bind(tx.socialPost);
        const wrappedSocialPost = new Proxy(tx.socialPost, {
          get(target, prop, receiver) {
            if (prop === "updateMany") {
              return async (
                args: Parameters<typeof tx.socialPost.updateMany>[0],
              ) => {
                const whereId =
                  args.where &&
                  typeof args.where === "object" &&
                  "id" in args.where
                    ? args.where.id
                    : undefined;
                if (!ownerEdited && whereId === world.posts.move.id) {
                  ownerEdited = true;
                  // Outside the planner tx, owner saves a caption on move (0 -> 1).
                  await updateSocialPost({
                    projectId: world.projectId,
                    workspaceId: world.workspaceId,
                    organizationId: world.organizationId,
                    userId: world.ownerId,
                    postId: world.posts.move.id,
                    revision: moveBefore.revision,
                    text: "Owner's concurrent caption.",
                  });
                }
                return origUpdateMany(args);
              };
            }
            return Reflect.get(target, prop, receiver);
          },
        });
        const proxyTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === "socialPost") return wrappedSocialPost;
            return Reflect.get(target, prop, receiver);
          },
        });
        await planMarketingStrategyPosts(proxyTx, {
          version: { id: world.baseId, projectId: world.projectId },
          workspaceId: world.workspaceId,
          creator: { sokoBotId: bot.id },
          expectedPostRevisions: {
            [world.posts.keep.id]: keepBefore.revision,
            [world.posts.move.id]: moveBefore.revision,
          },
          entries: [
            {
              ...entry("keep", 4, "x"),
              id: world.posts.keep.id,
              draft: "Should roll back when move conflicts.",
            },
            {
              ...entry("move", 2, "x"),
              id: world.posts.move.id,
              draft: "Old generated caption.",
            },
          ],
        });
      }),
    ).rejects.toBeInstanceOf(CmoConflictError);

    const [keepAfter, moveAfter] = await Promise.all([
      prisma.socialPost.findUniqueOrThrow({
        where: { id: world.posts.keep.id },
        select: { text: true, revision: true },
      }),
      prisma.socialPost.findUniqueOrThrow({
        where: { id: world.posts.move.id },
        select: { text: true, revision: true },
      }),
    ]);
    expect(keepAfter.text).toBe(keepBefore.text);
    expect(keepAfter.revision).toBe(keepBefore.revision);
    expect(moveAfter.text).toBe("Owner's concurrent caption.");
    expect(moveAfter.revision).toBe(moveBefore.revision + 1);

    // 1b: Direct production save_strategy(part: "pieces") via saveCmoRecord MUST refuse
    // moving the owner's day(5) post back to day(2) on the SAME approval (both with
    // and without a production snapshot event).
    const approvedAtMs = baseRow.approvedAt!.getTime();
    const makeProdTurn = async (withSnapshot: boolean) => {
      const turn = await prisma.sokoBotTurn.create({
        data: {
          sokoBotId: bot.id,
          workspaceId: world.workspaceId,
          source: "EVENT",
          status: "RUNNING",
          clientTurnId: `cmo:production:${bot.id}:${approvedAtMs}:${withSnapshot ? 1 : 2}:0`,
          userMessage: "Make month pieces.",
          requestedByUserId: world.ownerId,
          capabilityNames: ["save_strategy"],
          deadlineAt: new Date(Date.now() + 60_000),
        },
        select: { id: true, createdAt: true },
      });
      if (withSnapshot) {
        await new RuntimeEventLog(turn.id, randomUUID()).append(
          runtimeEvent(CMO_PRODUCTION_SNAPSHOT_EVENT, {
            versionId: world.baseId,
            approvedAtMs,
            postRevisions: { [world.posts.move.id]: moveAfter.revision },
          }),
        );
      }
      return turn;
    };

    const turnWithSnap = await makeProdTurn(true);
    const turnWithoutSnap = await makeProdTurn(false);
    // Ensure owner edit timestamp is strictly after turnWithoutSnap.createdAt.
    await new Promise((resolve) => setTimeout(resolve, 15));
    const movedByOwner = await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: world.posts.move.id,
      revision: moveAfter.revision,
      scheduledAt: new Date(`${day(5)}T09:00:00Z`),
    });

    const callDirectSave = (turnId: string) =>
      saveCmoRecord(
        {
          requireMutationAuthority: async () => undefined,
          writeCmoPieceFiles: async () => 0,
          reviewCmoPlan: async () => ({ problems: [], notes: [] }),
        } as never,
        {
          provenance: { network: "mainnet" },
          turn: {
            id: turnId,
            sokoBotId: bot.id,
            workspaceId: world.workspaceId,
            versionId: "cmo-v28-apply",
            actingUserId: world.ownerId,
          },
          askedByKind: "OWNER",
        } as never,
        {
          turnId,
          sessionId: randomUUID(),
          toolCallId: `direct-save-${turnId}`,
          capability: "save_strategy",
          input: {
            part: "pieces",
            strategy: {
              calendar: [
                {
                  ...entry("move", 2, "x"),
                  id: world.posts.move.id,
                  visual: "Stale direct production visual",
                },
              ],
            },
          },
        } as never,
      );

    await expect(callDirectSave(turnWithSnap.id)).rejects.toThrow(
      /changed while pieces were being written/i,
    );
    await expect(callDirectSave(turnWithoutSnap.id)).rejects.toThrow(
      /changed while pieces were being written/i,
    );
    const stillDay5 = await prisma.socialPost.findUniqueOrThrow({
      where: { id: world.posts.move.id },
      select: { scheduledAt: true, revision: true },
    });
    expect(stillDay5.scheduledAt?.toISOString().slice(0, 10)).toBe(day(5));
    expect(stillDay5.revision).toBe(movedByOwner.revision);
  });

  it("blocks updateSocialPost across approvals even when an untouched post transferred without a revision bump (Finding 2)", async () => {
    const world = await seed();
    const keepBefore = await prisma.socialPost.findUniqueOrThrow({
      where: { id: world.posts.keep.id },
      select: {
        id: true,
        revision: true,
        text: true,
        marketingStrategyId: true,
      },
    });
    expect(keepBefore.marketingStrategyId).toBe(world.baseId);

    // Approve a replacement strategy that moves `move` only, transferring untouched
    // `keep` to the new strategy without incrementing keep's revision.
    const nextPlan = plan([
      entry("move", 5, "x"),
      BASE[1]!,
      BASE[2]!,
      BASE[3]!,
    ]);
    const replacement = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(nextPlan) },
      select: { id: true },
    });
    const outcome = await applyCmoChange({
      candidateId: replacement.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
    });
    expect(outcome.applied).toBe(true);

    const keepTransferred = await prisma.socialPost.findUniqueOrThrow({
      where: { id: world.posts.keep.id },
      select: { revision: true, marketingStrategyId: true, text: true },
    });
    expect(keepTransferred.marketingStrategyId).toBe(replacement.id);
    expect(keepTransferred.revision).toBe(keepBefore.revision);

    // Writer's old-approval updateSocialPost, scheduleSocialPost, and cancelSocialPost
    // MUST ALL be refused atomically across approvals even without a revision bump.
    const oldApprovedAtMs =
      (
        await prisma.marketingStrategy.findUniqueOrThrow({
          where: { id: replacement.id },
          select: { approvedAt: true },
        })
      ).approvedAt!.getTime() - 60_000;
    await expect(
      updateSocialPost({
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        organizationId: world.organizationId,
        userId: world.ownerId,
        postId: world.posts.keep.id,
        revision: keepBefore.revision,
        text: "Stale caption from old approval.",
        expectedMarketingStrategyId: world.baseId,
        expectedApprovedStrategy: true,
      }),
    ).rejects.toThrow(/modified, reload and retry/i);
    await expect(
      scheduleSocialPost({
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        organizationId: world.organizationId,
        userId: world.ownerId,
        postId: world.posts.keep.id,
        revision: keepBefore.revision,
        scheduledAt: new Date(`${day(8)}T09:00:00Z`),
        expectedApprovedStrategy: true,
        expectedApprovedAtMs: oldApprovedAtMs,
      }),
    ).rejects.toThrow(/modified, reload and retry/i);
    await expect(
      cancelSocialPost({
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        userId: world.ownerId,
        postId: world.posts.keep.id,
        revision: keepBefore.revision,
        expectedApprovedStrategy: true,
        expectedApprovedAtMs: oldApprovedAtMs,
      }),
    ).rejects.toThrow(/modified, reload and retry/i);

    const keepAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: world.posts.keep.id },
      select: { text: true, revision: true },
    });
    expect(keepAfter.text).toBe(keepBefore.text);
    expect(keepAfter.revision).toBe(keepBefore.revision);
  });

  it("marks clipped read_chat messages and fails closed in loadTurnSourceExcerpts on clipped chat, TRUNCATED inbox coverage, and non-null table nextCursor (Finding 7)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const room = await prisma.chatRoom.create({
      data: {
        organizationId: world.organizationId,
        createdByUserId: world.ownerId,
        kind: "direct",
        directKey: `direct:${randomUUID()}`,
        name: "Sales Pricing",
      },
      select: { id: true, name: true },
    });
    await prisma.chatRoomMessage.create({
      data: {
        roomId: room.id,
        senderUserId: world.ownerId,
        content: `${"Sales discussion notes. ".repeat(200)} Wholesale price: $19/month.`,
      },
    });
    const chatRead = await readChat(
      {
        ownerDirectRoom: async () => ({
          id: room.id,
          name: room.name ?? "Sales Pricing",
          sokoBotId: bot.id,
        }),
        requireChatMembership: async () => ({
          id: room.id,
          name: room.name ?? "Sales Pricing",
          sokoBotId: bot.id,
        }),
      } as never,
      {
        turn: {
          id: randomUUID(),
          sokoBotId: bot.id,
          workspaceId: world.workspaceId,
          actingUserId: world.ownerId,
        },
      } as never,
      { roomId: room.id },
    );
    expect(chatRead.truncated).toBe(true);
    expect(chatRead.messages[0]?.truncated).toBe(true);

    const checkTruncatedTurn = async (
      capability: string,
      result: Record<string, unknown>,
      expectedTruncated: boolean,
    ) => {
      const turn = await prisma.sokoBotTurn.create({
        data: {
          sokoBotId: bot.id,
          workspaceId: world.workspaceId,
          source: "CHAT",
          status: "RUNNING",
          clientTurnId: randomUUID(),
          userMessage: "Use the wholesale price from the source.",
          requestedByUserId: world.ownerId,
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
        },
        select: { id: true },
      });
      await prisma.sokoBotToolCall.create({
        data: {
          turnId: turn.id,
          toolCallId: `tc-${capability}-${randomUUID().slice(0, 6)}`,
          capability,
          inputHash: `hash-${randomUUID().slice(0, 8)}`,
          status: "COMPLETED",
          input: jsonInput({}),
          result: persistedToolResult(result, capability),
        },
      });
      const loaded = await loadTurnSourceExcerpts(turn.id);
      expect(loaded.truncated).toBe(false);
      expect(loaded.excerpts).toHaveLength(1);
      expect(Boolean(loaded.excerpts[0]?.truncated)).toBe(expectedTruncated);
    };

    await checkTruncatedTurn("read_chat", chatRead, true);
    await checkTruncatedTurn(
      "search_inbox",
      {
        rows: [{ subject: "Wholesale sheet", snippet: "See details" }],
        coverage: {
          source: "email",
          completeness: "TRUNCATED",
          omittedCount: 0,
        },
      },
      true,
    );
    await checkTruncatedTurn(
      "read_table",
      {
        total: 40,
        rows: [{ id: "row-1", price: "$99" }],
        nextCursor: "row-20",
      },
      true,
    );
    await checkTruncatedTurn(
      "read_table",
      {
        total: 1,
        rows: [{ id: "row-1", price: "$19" }],
        nextCursor: null,
      },
      false,
    );
  });

  it("advances only written post revisions on direct production save_strategy and merges receipts in chronological order (79db44eeb1 #1)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const baseRow = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { approvedAt: true },
    });
    const approvedAtMs = baseRow.approvedAt!.getTime();
    const keepBefore = await prisma.socialPost.findUniqueOrThrow({
      where: { id: world.posts.keep.id },
      select: { id: true, revision: true },
    });
    const moveBefore = await prisma.socialPost.findUniqueOrThrow({
      where: { id: world.posts.move.id },
      select: { id: true, revision: true },
    });

    const makeProdTurn = async (withSnapshot: boolean, attempt: number) => {
      const turn = await prisma.sokoBotTurn.create({
        data: {
          sokoBotId: bot.id,
          workspaceId: world.workspaceId,
          source: "EVENT",
          status: "RUNNING",
          clientTurnId: `cmo:production:${bot.id}:${approvedAtMs}:${attempt}:0`,
          userMessage: "Make month pieces.",
          requestedByUserId: world.ownerId,
          capabilityNames: ["save_strategy"],
          deadlineAt: new Date(Date.now() + 60_000),
        },
        select: { id: true },
      });
      if (withSnapshot) {
        await new RuntimeEventLog(turn.id, randomUUID()).append(
          runtimeEvent(CMO_PRODUCTION_SNAPSHOT_EVENT, {
            versionId: world.baseId,
            approvedAtMs,
            postRevisions: {
              [world.posts.keep.id]: keepBefore.revision,
              [world.posts.move.id]: moveBefore.revision,
            },
          }),
        );
      }
      return turn;
    };

    const turnWithSnap = await makeProdTurn(true, 1);
    const turnWithoutSnap = await makeProdTurn(false, 2);
    // Ensure owner's reschedule on post B (move) happens strictly after turnWithoutSnap.createdAt.
    await new Promise((resolve) => setTimeout(resolve, 15));
    const movedByOwner = await updateSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      postId: world.posts.move.id,
      revision: moveBefore.revision,
      scheduledAt: new Date(`${day(5)}T09:00:00Z`),
    });

    const planReview = await import("@/services/cmo-plan-review.service");
    const draftProblemsSpy = vi
      .spyOn(planReview, "cmoDraftProblems")
      .mockResolvedValue({
        problems: [],
        problemById: new Map(),
        costUsd: 0,
      });
    const callDirectSave = async (
      turnId: string,
      calendarEntry: CmoCalendarEntry,
      sessionId = randomUUID(),
    ) => {
      const toolCallId = `direct-save-${randomUUID().slice(0, 8)}`;
      await prisma.sokoBotToolCall.create({
        data: {
          turnId,
          toolCallId,
          capability: "save_strategy",
          inputHash: `hash-${randomUUID().slice(0, 8)}`,
          status: "PENDING",
          input: jsonInput({
            part: "pieces",
            strategy: { calendar: [calendarEntry] },
          }),
        },
      });
      return saveCmoRecord(
        {
          requireMutationAuthority: async () => undefined,
          writeCmoPieceFiles: async () => 0,
          reviewCmoPlan: async () => ({ problems: [], notes: [] }),
        } as never,
        {
          provenance: { network: "mainnet" },
          turn: {
            id: turnId,
            sokoBotId: bot.id,
            workspaceId: world.workspaceId,
            versionId: "cmo-v28-apply",
            actingUserId: world.ownerId,
          },
          askedByKind: "OWNER",
        } as never,
        {
          turnId,
          sessionId,
          toolCallId,
          capability: "save_strategy",
          input: {
            part: "pieces",
            strategy: { calendar: [calendarEntry] },
          },
        } as never,
      );
    };

    try {
      // 1. With start snapshot: saving unrelated post A (keep) succeeds (rev 0 -> 1)
      // and MUST NOT adopt owner's newer revision for untouched post B (move).
      await callDirectSave(turnWithSnap.id, {
        ...BASE[3]!,
        id: world.posts.keep.id,
        visual: "Production visual for keep A1",
      });
      await expect(
        callDirectSave(turnWithSnap.id, {
          ...BASE[0]!,
          id: world.posts.move.id,
          visual: "Stale direct save trying to revert B",
        }),
      ).rejects.toThrow(/changed while pieces were being written/i);

      // Chronological order: an update_social_post receipt on A (1 -> 2) followed
      // by two direct saves on A (2 -> 3 -> 4) succeeds while B STILL fails.
      await new Promise((resolve) => setTimeout(resolve, 10));
      const keepAfterCaption = await updateSocialPost({
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        organizationId: world.organizationId,
        userId: world.ownerId,
        postId: world.posts.keep.id,
        revision: keepBefore.revision + 1,
        text: "Production caption written on A.",
      });
      await prisma.sokoBotToolCall.create({
        data: {
          turnId: turnWithSnap.id,
          toolCallId: `tc-update-keep-${randomUUID().slice(0, 6)}`,
          capability: "update_social_post",
          inputHash: `hash-${randomUUID().slice(0, 8)}`,
          status: "COMPLETED",
          targetId: world.posts.keep.id,
          observedVersion: String(keepAfterCaption.revision),
          input: jsonInput({ postId: world.posts.keep.id }),
          result: jsonInput({
            id: world.posts.keep.id,
            revision: keepAfterCaption.revision,
            planning: { id: "keep" },
          }),
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      await callDirectSave(turnWithSnap.id, {
        ...BASE[3]!,
        id: world.posts.keep.id,
        visual: "Production visual for keep A2",
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      await callDirectSave(turnWithSnap.id, {
        ...BASE[3]!,
        id: world.posts.keep.id,
        visual: "Production visual for keep A3",
      });
      await expect(
        callDirectSave(turnWithSnap.id, {
          ...BASE[0]!,
          id: world.posts.move.id,
          visual: "Still stale B after chronological A writes",
        }),
      ).rejects.toThrow(/changed while pieces were being written/i);

      // 2. Without start snapshot: saving unrelated post C (price) succeeds and
      // preserves turn.createdAt unchangedSince guard for untouched post B (move).
      await callDirectSave(turnWithoutSnap.id, {
        ...BASE[1]!,
        id: world.posts.price.id,
        visual: "Production visual for price C1",
      });
      await expect(
        callDirectSave(turnWithoutSnap.id, {
          ...BASE[0]!,
          id: world.posts.move.id,
          visual: "Stale direct save on no-snapshot turn",
        }),
      ).rejects.toThrow(/changed while pieces were being written/i);
    } finally {
      draftProblemsSpy.mockRestore();
    }

    const moveAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: world.posts.move.id },
      select: { scheduledAt: true, revision: true },
    });
    expect(moveAfter.scheduledAt?.toISOString().slice(0, 10)).toBe(day(5));
    expect(moveAfter.revision).toBe(movedByOwner.revision);
  });

  it("refuses to overwrite concurrently materialized posts absent from a full production snapshot, while allowing truly absent creates and folded schedule_social_post receipts", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const baseRow = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { approvedAt: true },
    });
    const approvedAtMs = baseRow.approvedAt!.getTime();
    const keepBefore = await prisma.socialPost.findUniqueOrThrow({
      where: { id: world.posts.keep.id },
      select: { id: true, revision: true, status: true },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        source: "EVENT",
        status: "RUNNING",
        clientTurnId: `cmo:production:${bot.id}:${approvedAtMs}:1:0`,
        userMessage: "Make month pieces.",
        requestedByUserId: world.ownerId,
        capabilityNames: ["save_strategy", "schedule_social_post"],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    // Full start snapshot contains ONLY keep (neither "late-owner-entry" nor "truly-new-entry" existed yet).
    await new RuntimeEventLog(turn.id, randomUUID()).append(
      runtimeEvent(CMO_PRODUCTION_SNAPSHOT_EVENT, {
        versionId: world.baseId,
        approvedAtMs,
        postRevisions: {
          [world.posts.keep.id]: keepBefore.revision,
          keep: keepBefore.revision,
        },
      }),
    );

    // Concurrent owner materializes "late-owner-entry" after snapshot was taken.
    const ownerCreated = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "x",
        text: "Owner handcrafted text for late entry.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T10:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "late-owner-entry",
          title: "Late owner entry",
          format: "post",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });

    const planReview = await import("@/services/cmo-plan-review.service");
    const draftProblemsSpy = vi
      .spyOn(planReview, "cmoDraftProblems")
      .mockResolvedValue({
        problems: [],
        problemById: new Map(),
        costUsd: 0,
      });
    const callDirectSave = async (calendarEntry: CmoCalendarEntry) => {
      const toolCallId = `direct-save-${randomUUID().slice(0, 8)}`;
      await prisma.sokoBotToolCall.create({
        data: {
          turnId: turn.id,
          toolCallId,
          capability: "save_strategy",
          inputHash: `hash-${randomUUID().slice(0, 8)}`,
          status: "PENDING",
          input: jsonInput({
            part: "pieces",
            strategy: { calendar: [calendarEntry] },
          }),
        },
      });
      return saveCmoRecord(
        {
          requireMutationAuthority: async () => undefined,
          writeCmoPieceFiles: async () => 0,
          reviewCmoPlan: async () => ({ problems: [], notes: [] }),
        } as never,
        {
          provenance: { network: "mainnet" },
          turn: {
            id: turn.id,
            sokoBotId: bot.id,
            workspaceId: world.workspaceId,
            versionId: "cmo-v28-apply",
            actingUserId: world.ownerId,
          },
          askedByKind: "OWNER",
        } as never,
        {
          turnId: turn.id,
          sessionId: randomUUID(),
          toolCallId,
          capability: "save_strategy",
          input: {
            part: "pieces",
            strategy: { calendar: [calendarEntry] },
          },
        } as never,
      );
    };

    try {
      // 1. Entry absent from full snapshot but materialized concurrently by owner MUST conflict.
      await expect(
        callDirectSave({
          ...entry("late-owner-entry", 6, "x", "Late owner entry"),
          draft: "Stale production overwrite attempt.",
        }),
      ).rejects.toThrow(/changed while pieces were being written/i);
      const ownerRowAfter = await prisma.socialPost.findUniqueOrThrow({
        where: { id: ownerCreated.id },
        select: { text: true, revision: true },
      });
      expect(ownerRowAfter.text).toBe("Owner handcrafted text for late entry.");
      expect(ownerRowAfter.revision).toBe(0);

      // 2. Truly absent entry CAN still be created and updated again in the same turn.
      await callDirectSave({
        ...entry("truly-new-entry", 7, "x", "Truly new entry"),
        draft: "Fresh production draft.",
      });
      const created = await prisma.socialPost.findFirstOrThrow({
        where: {
          marketingStrategyId: world.baseId,
          planning: { path: ["id"], equals: "truly-new-entry" },
        },
        select: { id: true, text: true, revision: true },
      });
      expect(created.text).toBe("Fresh production draft.");
      await callDirectSave({
        ...entry("truly-new-entry", 7, "x", "Truly new entry"),
        draft: "Refined production draft.",
      });
      const refined = await prisma.socialPost.findUniqueOrThrow({
        where: { id: created.id },
        select: { text: true, revision: true },
      });
      expect(refined.text).toBe("Refined production draft.");
      expect(refined.revision).toBe(1);

      // 3. Completed schedule_social_post receipt advances revision 0 -> 1 so the
      // same turn's subsequent save_strategy(part: "pieces") succeeds, while a
      // later external edit (1 -> 2) still conflicts.
      await prisma.socialPost.update({
        where: { id: world.posts.keep.id },
        data: { status: "DRAFT", socialConnectionId: world.xConnectionId },
      });
      const scheduled = await scheduleSocialPost({
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        organizationId: world.organizationId,
        userId: world.ownerId,
        postId: world.posts.keep.id,
        revision: keepBefore.revision,
        scheduledAt: new Date(`${day(5)}T11:00:00Z`),
      });
      await prisma.sokoBotToolCall.create({
        data: {
          turnId: turn.id,
          toolCallId: `tc-sched-keep-${randomUUID().slice(0, 6)}`,
          capability: "schedule_social_post",
          inputHash: `hash-${randomUUID().slice(0, 8)}`,
          status: "COMPLETED",
          targetId: scheduled.id,
          observedVersion: String(scheduled.revision),
          result: jsonInput(
            persistedToolResult({
              id: scheduled.id,
              revision: scheduled.revision,
              planning: scheduled.planning,
            }),
          ),
        },
      });
      await callDirectSave({
        ...BASE[3]!,
        id: world.posts.keep.id,
        visual: "Visual after own schedule_social_post",
      });
      const keepAfterOwnSave = await prisma.socialPost.findUniqueOrThrow({
        where: { id: world.posts.keep.id },
        select: { revision: true, planning: true },
      });
      expect(keepAfterOwnSave.revision).toBe(scheduled.revision + 1);
      expect(keepAfterOwnSave.planning).toMatchObject({
        visual: "Visual after own schedule_social_post",
      });

      // External writer edits keep -> next save_strategy(part: "pieces") fails.
      await updateSocialPost({
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        organizationId: world.organizationId,
        userId: world.ownerId,
        postId: world.posts.keep.id,
        revision: keepAfterOwnSave.revision,
        text: "Owner caption after schedule.",
      });
      await expect(
        callDirectSave({
          ...BASE[3]!,
          id: world.posts.keep.id,
          visual: "Stale visual after owner edit",
        }),
      ).rejects.toThrow(/changed while pieces were being written/i);
    } finally {
      draftProblemsSpy.mockRestore();
    }
  });

  it("reports truncated: true from loadTurnSourceExcerpts when a persisted read_social_profile result was clipped", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        source: "CHAT",
        status: "RUNNING",
        clientTurnId: `chat-profile-trunc-${randomUUID().slice(0, 8)}`,
        userMessage: "Update our bio from our X profile.",
        requestedByUserId: world.ownerId,
        capabilityNames: ["read_social_profile"],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotToolCall.create({
      data: {
        turnId: turn.id,
        toolCallId: `tc-profile-${randomUUID().slice(0, 6)}`,
        capability: "read_social_profile",
        inputHash: `hash-${randomUUID().slice(0, 8)}`,
        status: "COMPLETED",
        input: jsonInput({ url: "https://x.com/acme_hq" }),
        result: jsonInput(
          persistedToolResult({
            network: "x",
            url: "https://x.com/acme_hq",
            followers: "18.3K",
            recent: [],
            text: "A".repeat(3_000),
            truncated: true,
            readable: true,
          }),
        ),
      },
    });
    const loaded = await loadTurnSourceExcerpts(turn.id);
    expect(loaded.truncated).toBe(false);
    expect(loaded.excerpts).toHaveLength(1);
    expect(loaded.excerpts[0]).toMatchObject({
      tool: "read_social_profile",
      target: "https://x.com/acme_hq",
      truncated: true,
    });
  });

  it("creates recurring X posts via applyCmoChange on a new month whether outgoing delivery is on the calendar or only on the Social row", async () => {
    const world = await seed();
    await prisma.socialPost.deleteMany({
      where: { marketingStrategyId: world.baseId },
    });
    // Outgoing month "2026-10" has:
    // - monthly-roundup-cal: calendar status "published" + PUBLISHED Social row
    // - monthly-roundup-row: calendar status "idea" + ONLY Social row PUBLISHED
    // - monthly-failed-old: FAILED Social row from outgoing month
    const outCalEntry: CmoCalendarEntry = {
      ...entry("monthly-roundup-cal", 4, "x", "October roundup"),
      status: "published",
      draft: "October roundup copy.",
    };
    const outRowEntry: CmoCalendarEntry = {
      ...entry("monthly-roundup-row", 5, "x", "October row-only roundup"),
      status: "idea",
      draft: "October row-only copy.",
    };
    const outFailedEntry: CmoCalendarEntry = {
      ...entry("monthly-failed-old", 6, "x", "October failed X post"),
      status: "idea",
      draft: "October failed copy.",
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([outCalEntry, outRowEntry, outFailedEntry]),
          month: "2026-10",
          channels: [{ channel: "x", cadence: "3 a week" }],
        }),
      },
      select: { updatedAt: true },
    });
    await prisma.socialPost.createMany({
      data: [
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "x",
          text: "October roundup copy.",
          status: "PUBLISHED",
          publishedAt: new Date("2026-10-25T09:00:00Z"),
          scheduledAt: new Date("2026-10-25T09:00:00Z"),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "monthly-roundup-cal",
            title: outCalEntry.title,
            format: "post",
            textAuthored: true,
          }),
        },
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "x",
          text: "October row-only copy.",
          status: "PUBLISHED",
          publishedAt: new Date("2026-10-26T09:00:00Z"),
          scheduledAt: new Date("2026-10-26T09:00:00Z"),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "monthly-roundup-row",
            title: outRowEntry.title,
            format: "post",
            textAuthored: true,
          }),
        },
      ],
    });
    const oldFailedPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "x",
        text: "October failed copy.",
        status: "FAILED",
        lastError: "Rate limited in October",
        scheduledAt: new Date("2026-10-27T09:00:00Z"),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "monthly-failed-old",
          title: outFailedEntry.title,
          format: "post",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });

    // New month "2026-11" reuses all three planning IDs on X with new upcoming dates & copy.
    const nextMonthCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([
            {
              ...entry("monthly-roundup-cal", 4, "x", "November roundup"),
              status: "idea",
              draft: "November roundup copy.",
            },
            {
              ...entry("monthly-roundup-row", 5, "x", "November row-only"),
              status: "idea",
              draft: "November row-only copy.",
            },
            {
              ...entry("monthly-failed-old", 6, "x", "November fresh X post"),
              status: "idea",
              draft: "November fresh copy.",
            },
          ]),
          month: "2026-11",
          channels: [{ channel: "x", cadence: "3 a week" }],
        }),
      },
      select: { id: true },
    });

    const applied = await applyCmoChange({
      candidateId: nextMonthCandidate.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: baseRow.updatedAt.toISOString(),
      },
    });
    if (!applied.applied) {
      throw new Error(`applyCmoChange failed: ${applied.reason}`);
    }
    expect(applied.receipts).toHaveLength(3);
    expect(applied.refused).toHaveLength(0);

    // All three new-month X drafts exist on the approved November strategy.
    const nextDrafts = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: nextMonthCandidate.id,
        provider: "x",
        status: "DRAFT",
      },
      select: { planning: true, text: true },
    });
    expect(nextDrafts).toHaveLength(3);
    const createdIds = nextDrafts
      .map((row) => (row.planning as { id?: string } | null)?.id)
      .sort();
    expect(createdIds).toEqual([
      "monthly-failed-old",
      "monthly-roundup-cal",
      "monthly-roundup-row",
    ]);

    // Outgoing month's FAILED row stayed behind on demoted October strategy.
    expect(
      (
        await prisma.socialPost.findUniqueOrThrow({
          where: { id: oldFailedPost.id },
          select: { marketingStrategyId: true },
        })
      ).marketingStrategyId,
    ).toBe(world.baseId);
  });

  it("scopes chat approval by month, entry, destination, and same-month delivered history across all 3 Codex PG cases", async () => {
    // (a) Second same-month edit MUST NOT create a duplicate X draft alongside a PUBLISHED X post on V1.
    const worldA = await seed();
    await prisma.socialPost.deleteMany({
      where: { marketingStrategyId: worldA.baseId },
    });
    const pubEntry = entry("ship-x", 4, "x", "Original X brief");
    const otherEntry = entry("other-x", 5, "x", "Other post brief");
    const v1Row = await prisma.marketingStrategy.update({
      where: { id: worldA.baseId },
      data: {
        plan: jsonInput({
          ...plan([pubEntry, otherEntry]),
          month: "2026-12",
        }),
      },
      select: { updatedAt: true },
    });
    await prisma.socialPost.create({
      data: {
        projectId: worldA.projectId,
        workspaceId: worldA.workspaceId,
        marketingStrategyId: worldA.baseId,
        provider: "x",
        text: "Already shipped on X.",
        status: "PUBLISHED",
        publishedAt: new Date(),
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: worldA.ownerId,
        planning: jsonInput({
          id: "ship-x",
          title: pubEntry.title,
          format: "post",
          textAuthored: true,
        }),
      },
    });
    // First same-month edit touches other-x; PUBLISHED ship-x stays on V1.
    const v2 = await prisma.marketingStrategy.create({
      data: {
        projectId: worldA.projectId,
        plan: jsonInput({
          ...plan([
            pubEntry,
            entry("other-x", 5, "x", "Updated other post brief"),
          ]),
          month: "2026-12",
        }),
      },
      select: { id: true },
    });
    const out1 = await applyCmoChange({
      candidateId: v2.id,
      userId: worldA.ownerId,
      expectedBase: {
        versionId: worldA.baseId,
        updatedAt: v1Row.updatedAt.toISOString(),
      },
    });
    expect(out1.applied).toBe(true);
    const v2Row = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: v2.id },
      select: { updatedAt: true },
    });
    // Second same-month edit changes ship-x brief on X -> MUST NOT duplicate V1's PUBLISHED X post.
    const v3 = await prisma.marketingStrategy.create({
      data: {
        projectId: worldA.projectId,
        plan: jsonInput({
          ...plan([
            entry("ship-x", 4, "x", "Second edit to already-published X brief"),
            entry("other-x", 5, "x", "Updated other post brief"),
          ]),
          month: "2026-12",
        }),
      },
      select: { id: true },
    });
    const out2 = await applyCmoChange({
      candidateId: v3.id,
      userId: worldA.ownerId,
      expectedBase: {
        versionId: v2.id,
        updatedAt: v2Row.updatedAt.toISOString(),
      },
    });
    expect(out2.applied).toBe(true);
    const shipXRows = await prisma.socialPost.findMany({
      where: {
        projectId: worldA.projectId,
        provider: "x",
        planning: { path: ["id"], equals: "ship-x" },
      },
      select: { status: true },
    });
    expect(shipXRows).toEqual([{ status: "PUBLISHED" }]);

    // (b) Moving a FAILED X entry to connected LinkedIn MUST create the LinkedIn draft.
    const worldB = await seed();
    await prisma.socialPost.deleteMany({
      where: { marketingStrategyId: worldB.baseId },
    });
    const liSuffix = randomUUID().slice(0, 8);
    const liConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: worldB.projectId,
        provider: "linkedin",
        externalAccountId: `li-${liSuffix}`,
        externalHandle: `acme_li_${liSuffix}`,
        composioConnectedAccountId: `ca-li-${liSuffix}`,
        status: "active",
        activeExternalAccountKey: `linkedin:li-${liSuffix}`,
        connectorUserId: `sokosumi:user:${worldB.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const failedBase = await prisma.marketingStrategy.update({
      where: { id: worldB.baseId },
      data: {
        plan: jsonInput({
          ...plan([entry("move-fail", 4, "x", "Failed X brief")]),
          month: "2026-12",
        }),
      },
      select: { updatedAt: true },
    });
    const failedXPost = await prisma.socialPost.create({
      data: {
        projectId: worldB.projectId,
        workspaceId: worldB.workspaceId,
        marketingStrategyId: worldB.baseId,
        provider: "x",
        text: "Failed X text",
        status: "FAILED",
        lastError: "503",
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: worldB.ownerId,
        planning: jsonInput({
          id: "move-fail",
          title: "Piece move-fail",
          format: "post",
        }),
      },
      select: { id: true },
    });
    const candLi = await prisma.marketingStrategy.create({
      data: {
        projectId: worldB.projectId,
        plan: jsonInput({
          ...plan([
            entry("move-fail", 4, "linkedin", "Moved to LinkedIn brief"),
          ]),
          month: "2026-12",
        }),
      },
      select: { id: true },
    });
    const outB = await applyCmoChange({
      candidateId: candLi.id,
      userId: worldB.ownerId,
      expectedBase: {
        versionId: worldB.baseId,
        updatedAt: failedBase.updatedAt.toISOString(),
      },
    });
    expect(outB.applied).toBe(true);
    const liDrafts = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: candLi.id,
        provider: "linkedin",
        status: "DRAFT",
      },
      select: { socialConnectionId: true, text: true },
    });
    expect(liDrafts).toHaveLength(1);
    expect(liDrafts[0]?.socialConnectionId).toBe(liConn.id);
    expect(liDrafts[0]?.text).toContain("Moved to LinkedIn brief");
    expect(
      await prisma.socialPost.findUniqueOrThrow({
        where: { id: failedXPost.id },
        select: { status: true, marketingStrategyId: true },
      }),
    ).toEqual({ status: "FAILED", marketingStrategyId: worldB.baseId });

    // (c) Reusing an overdue November draft's ID for January 6 MUST create January's draft
    // with January's date and caption and keep November's overdue draft on November.
    const worldC = await seed();
    await prisma.socialPost.deleteMany({
      where: { marketingStrategyId: worldC.baseId },
    });
    const novBase = await prisma.marketingStrategy.update({
      where: { id: worldC.baseId },
      data: {
        plan: jsonInput({
          ...plan([
            {
              ...entry("monthly-recap", -7, "x", "November recap"),
              date: "2026-11-22",
              draft: "November caption.",
            },
          ]),
          month: "2026-11",
        }),
      },
      select: { updatedAt: true },
    });
    const novOverdueDraft = await prisma.socialPost.create({
      data: {
        projectId: worldC.projectId,
        workspaceId: worldC.workspaceId,
        marketingStrategyId: worldC.baseId,
        provider: "x",
        text: "November caption.",
        status: "DRAFT",
        scheduledAt: new Date("2026-11-22T09:00:00Z"),
        timezone: "UTC",
        creatorUserId: worldC.ownerId,
        planning: jsonInput({
          id: "monthly-recap",
          title: "Piece monthly-recap",
          format: "post",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const janDate = day(38);
    const janMonth = janDate.slice(0, 7);
    const janCand = await prisma.marketingStrategy.create({
      data: {
        projectId: worldC.projectId,
        plan: jsonInput({
          ...plan([
            {
              ...entry("monthly-recap", 38, "x", "January recap"),
              date: janDate,
              draft: "January caption.",
            },
          ]),
          month: janMonth === "2026-11" ? "2027-01" : janMonth,
        }),
      },
      select: { id: true },
    });
    const outC = await applyCmoChange({
      candidateId: janCand.id,
      userId: worldC.ownerId,
      expectedBase: {
        versionId: worldC.baseId,
        updatedAt: novBase.updatedAt.toISOString(),
      },
    });
    expect(outC.applied).toBe(true);
    const janDrafts = await prisma.socialPost.findMany({
      where: { marketingStrategyId: janCand.id, status: "DRAFT" },
      select: { id: true, text: true, scheduledAt: true },
    });
    expect(janDrafts).toHaveLength(1);
    expect(janDrafts[0]?.id).not.toBe(novOverdueDraft.id);
    expect(janDrafts[0]?.text).toBe("January caption.");
    expect(janDrafts[0]?.scheduledAt?.toISOString().slice(0, 10)).toBe(janDate);
    // November's overdue draft stays behind on November with its original date and caption.
    const novAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: novOverdueDraft.id },
      select: { marketingStrategyId: true, text: true, scheduledAt: true },
    });
    expect(novAfter.marketingStrategyId).toBe(worldC.baseId);
    expect(novAfter.text).toBe("November caption.");
    expect(novAfter.scheduledAt?.toISOString().slice(0, 10)).toBe("2026-11-22");
  });

  it("keeps per-source completeness when a paginated read_chat accompanies an owner-supplied price or complete read_file", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        workspaceId: world.workspaceId,
        sokoBotId: bot.id,
        clientTurnId: `chat:paginated-chat:${randomUUID()}`,
        source: "CHAT",
        status: "RUNNING",
        versionId: "cmo-v28-apply",
        userMessage: "Change our price to $39/month.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotToolCall.createMany({
      data: [
        {
          turnId: turn.id,
          toolCallId: "tc-chat-page",
          capability: "read_chat",
          inputHash: "hash-chat-page",
          status: "COMPLETED",
          input: jsonInput({ chatId: "room-31" }),
          result: jsonInput({
            roomId: "room-31",
            hasMore: true,
            messages: [{ id: "m-1", content: "Earlier chat note" }],
          }),
        },
        {
          turnId: turn.id,
          toolCallId: "tc-file-complete",
          capability: "read_file",
          inputHash: "hash-file-complete",
          status: "COMPLETED",
          input: jsonInput({ fileId: "pricing.md" }),
          result: jsonInput({ text: "Starter is $39/month." }),
        },
      ],
    });
    const loaded = await loadTurnSourceExcerpts(turn.id);
    expect(loaded.truncated).toBe(false);
    expect(loaded.excerpts).toHaveLength(2);
    expect(loaded.excerpts[0]).toMatchObject({
      tool: "read_chat",
      target: "room-31",
      truncated: true,
    });
    expect(loaded.excerpts[1]).toMatchObject({
      tool: "read_file",
      target: "pricing.md",
    });
    expect(loaded.excerpts[1]?.truncated).toBeUndefined();

    // applyCmoChange MUST NOT pre-veto before calling the verifier when only an unrelated read_chat is paginated.
    let verifierCalled = false;
    let seenCurrentDate: string | undefined;
    let seenTimeZone: string | undefined;
    const outcome = await applyCmoChange({
      candidateId: world.candidateId,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
      ownerAuthorization: {
        ownerMessage: "Change our price to $39/month.",
        sourceExcerpts: loaded.excerpts,
        sourceExcerptsTruncated: loaded.truncated,
        verify: async (verifyInput) => {
          verifierCalled = true;
          seenCurrentDate = verifyInput.currentDate;
          seenTimeZone = verifyInput.timeZone;
          return { approved: true, costUsd: 0.00001 };
        },
      },
    });
    expect(verifierCalled).toBe(true);
    expect(seenCurrentDate).toMatch(/^\d{4}-\d{2}-\d{2} \([A-Za-z]+\)$/);
    expect(seenTimeZone).toBe("UTC");
    expect(outcome.applied).toBe(true);
  });

  it("captures postRevisions and unpublishedCopyIdsByParent in readCmoProduction and records delta receipts on guarded production saves", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const cuso = await findCusoForBot(bot.id);
    expect(cuso).not.toBeNull();
    const approved = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { approvedAt: true },
    });
    const approvedAtMs = approved.approvedAt!.getTime();

    // Seed an unpublished DRAFT copy and a FAILED copy under `move` to prove
    // readCmoProduction excludes FAILED copies from unpublishedCopyIdsByParent.
    const draftCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "linkedin",
        text: "Draft copy",
        status: "DRAFT",
        scheduledAt: new Date(`${day(2)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "move@linkedin",
          videoOf: "move",
          title: "Piece move",
          format: "video",
        }),
      },
      select: { id: true },
    });
    const failedCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "tiktok",
        text: "Failed copy",
        status: "FAILED",
        lastError: "503",
        scheduledAt: new Date(`${day(2)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "move@tiktok",
          videoOf: "move",
          title: "Piece move",
          format: "video",
        }),
      },
      select: { id: true },
    });

    const prodRead = await readCmoProduction(cuso!, {
      connected: new Set(["x"]),
      subscribed: true,
      now: new Date(),
    });
    expect(prodRead.postRevisions.get(world.posts.move.id)).toBe(0);
    expect(
      prodRead.unpublishedCopyIdsByParent.get(world.posts.move.id),
    ).toEqual([draftCopy.id]);
    expect(
      prodRead.unpublishedCopyIdsByParent.get(world.posts.move.id),
    ).not.toContain(failedCopy.id);

    // Production turn WITHOUT an initial launch snapshot: a guarded save_strategy(part: "pieces")
    // (passing cmoBaseVersionId + cmoExpectedPostRevisions like write_month_pieces) MUST still
    // emit a delta receipt so a subsequent direct save_strategy(part: "pieces") in the same turn succeeds.
    const turn = await prisma.sokoBotTurn.create({
      data: {
        workspaceId: world.workspaceId,
        sokoBotId: bot.id,
        clientTurnId: `cmo:production:${bot.id}:${approvedAtMs}:1:0`,
        source: "EVENT",
        status: "RUNNING",
        versionId: "cmo-v28-apply",
        userMessage: "Make the month.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    const sessionId = randomUUID();
    const auth = {
      provenance: { network: "mainnet" },
      turn: {
        id: turn.id,
        workspaceId: world.workspaceId,
        sokoBotId: bot.id,
        actingUserId: world.ownerId,
        versionId: "cmo-v28-apply",
      },
      askedByKind: "OWNER",
    };
    const runtimeOps = {
      requireMutationAuthority: async () => undefined,
      writeCmoPieceFiles: async () => 0,
      reviewCmoPlan: async () => ({ problems: [], notes: [] }),
    };
    const planReview = await import("@/services/cmo-plan-review.service");
    const draftProblemsSpy = vi
      .spyOn(planReview, "cmoDraftProblems")
      .mockResolvedValue({
        problems: [],
        problemById: new Map(),
        costUsd: 0,
      });
    try {
      const savePieces = async (
        toolCallId: string,
        visual: string,
        extra: {
          cmoBaseVersionId?: string;
          cmoExpectedPostRevisions?: Record<string, number>;
        } = {},
      ) => {
        const calendarEntry: CmoCalendarEntry = {
          ...entry("keep", 7, "x", "Why teams switch."),
          id: world.posts.keep.id,
          visual,
        };
        await prisma.sokoBotToolCall.create({
          data: {
            turnId: turn.id,
            toolCallId,
            capability: "save_strategy",
            inputHash: `hash-${toolCallId}`,
            status: "PENDING",
            input: jsonInput({
              part: "pieces",
              strategy: { calendar: [calendarEntry] },
            }),
          },
        });
        return saveCmoRecord(runtimeOps as never, auth as never, {
          turnId: turn.id,
          sessionId,
          toolCallId,
          capability: "save_strategy",
          ...extra,
          input: {
            part: "pieces",
            strategy: { calendar: [calendarEntry] },
          },
        });
      };

      await savePieces("tc-prod-guarded-1", "First visual scene.", {
        cmoBaseVersionId: world.baseId,
        cmoExpectedPostRevisions: { [world.posts.keep.id]: 0 },
      });
      // Follow-up direct save_strategy(part: "pieces") on the SAME post in the same production turn
      // (without cmoBaseVersionId/cmoExpectedPostRevisions) MUST fold the delta receipt and succeed.
      await expect(
        savePieces("tc-prod-direct-2", "Refined visual scene."),
      ).resolves.toBeDefined();
    } finally {
      draftProblemsSpy.mockRestore();
    }
  });

  it("prevents duplicate drafts across publisher SCHEDULED retries on prior versions, returning to an earlier month, rolling cross-month deliveries, and published format edits", async () => {
    // 1. A has a PUBLISHING X post when B replaces A (same month); transient delivery
    //    error returns A's row to SCHEDULED on A; C edits `price`'s brief -> ZERO duplicate X draft.
    const worldRetry = await seed();
    await prisma.socialPost.update({
      where: { id: worldRetry.posts.price.id },
      data: {
        status: "PUBLISHING",
        leaseToken: "lease-retry-1",
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    const planB = await prisma.marketingStrategy.create({
      data: {
        projectId: worldRetry.projectId,
        plan: jsonInput(
          plan([
            entry("move", 2, "x"),
            entry("price", 3, "x", "Plans from $29 a month."),
            entry("drop", 4, "linkedin"),
            entry("keep", 7, "x", "Updated keep angle on B."),
          ]),
        ),
      },
      select: { id: true },
    });
    const outB = await applyCmoChange({
      candidateId: planB.id,
      userId: worldRetry.ownerId,
      expectedBase: {
        versionId: worldRetry.baseId,
        updatedAt: worldRetry.baseUpdatedAt,
      },
    });
    expect(outB.applied).toBe(true);
    // Transient delivery error returns the original row on A back to SCHEDULED.
    await prisma.socialPost.update({
      where: { id: worldRetry.posts.price.id },
      data: {
        status: "SCHEDULED",
        leaseToken: null,
        leaseExpiresAt: null,
        scheduledAt: new Date(`${day(3)}T09:15:00Z`),
        nextAttemptAt: new Date(`${day(3)}T09:15:00Z`),
      },
    });
    const bRow = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: planB.id },
      select: { updatedAt: true },
    });
    const planC = await prisma.marketingStrategy.create({
      data: {
        projectId: worldRetry.projectId,
        plan: jsonInput(
          plan([
            entry("move", 2, "x"),
            entry("price", 3, "x", "Revised brief on C: $39/month."),
            entry("drop", 4, "linkedin"),
            entry("keep", 7, "x", "Updated keep angle on B."),
          ]),
        ),
      },
      select: { id: true },
    });
    const outC = await applyCmoChange({
      candidateId: planC.id,
      userId: worldRetry.ownerId,
      expectedBase: {
        versionId: planB.id,
        updatedAt: bRow.updatedAt.toISOString(),
      },
    });
    expect(outC.applied).toBe(true);
    const retryPricePosts = await prisma.socialPost.findMany({
      where: {
        projectId: worldRetry.projectId,
        provider: "x",
        planning: { path: ["id"], equals: "price" },
      },
      select: {
        id: true,
        status: true,
        marketingStrategyId: true,
        planning: true,
      },
    });
    // C rewrote the archived SCHEDULED retry in place (zero duplicates, updated to DRAFT
    // with C's new $39 brief, and re-attached to C!).
    expect(retryPricePosts).toHaveLength(1);
    expect(retryPricePosts[0]).toMatchObject({
      id: worldRetry.posts.price.id,
      status: "DRAFT",
      marketingStrategyId: planC.id,
    });
    expect(planningMetaOf(retryPricePosts[0]!.planning)?.brief).toContain(
      "$39/month",
    );

    // 2. Returning to an earlier month (month M V1 with PUBLISHED X post -> month M+1 V2 -> month M V3)
    //    MUST NOT create a duplicate X draft beside V1's PUBLISHED X post.
    const worldReturn = await seed();
    const curMonth = day(0).slice(0, 7);
    const [curYearStr, curMonthStr] = curMonth.split("-");
    const curYear = Number(curYearStr);
    const curMonthNum = Number(curMonthStr);
    const nextMonth =
      curMonthNum === 12
        ? `${curYear + 1}-01`
        : `${curYear}-${String(curMonthNum + 1).padStart(2, "0")}`;
    await prisma.socialPost.update({
      where: { id: worldReturn.posts.price.id },
      data: { status: "PUBLISHED", publishedAt: new Date() },
    });
    const nextMonthPlan = await prisma.marketingStrategy.create({
      data: {
        projectId: worldReturn.projectId,
        plan: jsonInput(
          marketingStrategyPlanSchema.parse({
            ...plan([{ ...entry("next-1", 3, "x"), date: `${nextMonth}-05` }]),
            month: nextMonth,
          }),
        ),
      },
      select: { id: true },
    });
    const outNext = await applyCmoChange({
      candidateId: nextMonthPlan.id,
      userId: worldReturn.ownerId,
      expectedBase: {
        versionId: worldReturn.baseId,
        updatedAt: worldReturn.baseUpdatedAt,
      },
    });
    expect(outNext.applied).toBe(true);
    const v2Row = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: nextMonthPlan.id },
      select: { updatedAt: true },
    });
    const returnPlan = await prisma.marketingStrategy.create({
      data: {
        projectId: worldReturn.projectId,
        plan: jsonInput(
          plan([
            entry(
              "price",
              3,
              "x",
              "Edited brief after returning to original month.",
            ),
            entry("keep", 7, "x", "Why teams switch."),
          ]),
        ),
      },
      select: { id: true },
    });
    const outReturn = await applyCmoChange({
      candidateId: returnPlan.id,
      userId: worldReturn.ownerId,
      expectedBase: {
        versionId: nextMonthPlan.id,
        updatedAt: v2Row.updatedAt.toISOString(),
      },
    });
    expect(outReturn.applied).toBe(true);
    const returnPricePosts = await prisma.socialPost.findMany({
      where: {
        projectId: worldReturn.projectId,
        provider: "x",
        planning: { path: ["id"], equals: "price" },
      },
      select: { id: true, status: true },
    });
    expect(returnPricePosts).toHaveLength(1);
    expect(returnPricePosts[0]?.status).toBe("PUBLISHED");

    // 3. Rolling cross-month strategy (month M carrying a PUBLISHED post whose local
    //    publish/schedule date falls in month M+1) followed by applying month M+1
    //    MUST NOT duplicate the already-published M+1 post.
    const worldRolling = await seed();
    await prisma.socialPost.update({
      where: { id: worldRolling.posts.price.id },
      data: {
        status: "PUBLISHED",
        scheduledAt: new Date(`${nextMonth}-04T12:00:00Z`),
        publishedAt: new Date(`${nextMonth}-04T12:05:00Z`),
      },
    });
    const rollingNextPlan = await prisma.marketingStrategy.create({
      data: {
        projectId: worldRolling.projectId,
        plan: jsonInput(
          marketingStrategyPlanSchema.parse({
            ...plan([
              {
                ...entry(
                  "price",
                  3,
                  "x",
                  "Edited rolling brief in next month.",
                ),
                date: `${nextMonth}-04`,
              },
            ]),
            month: nextMonth,
          }),
        ),
      },
      select: { id: true },
    });
    const outRolling = await applyCmoChange({
      candidateId: rollingNextPlan.id,
      userId: worldRolling.ownerId,
      expectedBase: {
        versionId: worldRolling.baseId,
        updatedAt: worldRolling.baseUpdatedAt,
      },
    });
    expect(outRolling.applied).toBe(true);
    const rollingPricePosts = await prisma.socialPost.findMany({
      where: {
        projectId: worldRolling.projectId,
        provider: "x",
        planning: { path: ["id"], equals: "price" },
      },
      select: { id: true, status: true },
    });
    expect(rollingPricePosts).toHaveLength(1);
    expect(rollingPricePosts[0]?.status).toBe("PUBLISHED");

    // 4. Editing format of an already-PUBLISHED main X "post" to "image" (same entryId + provider)
    //    MUST NOT create a duplicate X draft.
    const worldFormat = await seed();
    await prisma.socialPost.update({
      where: { id: worldFormat.posts.price.id },
      data: { status: "PUBLISHED", publishedAt: new Date() },
    });
    const formatCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: worldFormat.projectId,
        plan: jsonInput(
          plan([
            entry("move", 2, "x"),
            {
              ...entry(
                "price",
                3,
                "x",
                "New visual brief on published X post.",
              ),
              format: "image",
            },
            entry("drop", 4, "linkedin"),
            entry("keep", 7, "x", "Why teams switch."),
          ]),
        ),
      },
      select: { id: true },
    });
    const outFormat = await applyCmoChange({
      candidateId: formatCandidate.id,
      userId: worldFormat.ownerId,
      expectedBase: {
        versionId: worldFormat.baseId,
        updatedAt: worldFormat.baseUpdatedAt,
      },
    });
    expect(outFormat.applied).toBe(true);
    const formatPricePosts = await prisma.socialPost.findMany({
      where: {
        projectId: worldFormat.projectId,
        provider: "x",
        planning: { path: ["id"], equals: "price" },
      },
      select: { id: true, status: true },
    });
    expect(formatPricePosts).toHaveLength(1);
    expect(formatPricePosts[0]?.status).toBe("PUBLISHED");
  });

  it("blocks guarded month-writer save_strategy and Social update_social_post after the same strategy version is re-approved at a newer timestamp", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const baseBefore = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { approvedAt: true },
    });
    const t1Ms = baseBefore.approvedAt!.getTime();
    const staleTurn = await prisma.sokoBotTurn.create({
      data: {
        workspaceId: world.workspaceId,
        sokoBotId: bot.id,
        clientTurnId: `cmo:production:${bot.id}:${t1Ms}:1:0`,
        source: "EVENT",
        status: "RUNNING",
        versionId: "cmo-v28-apply",
        userMessage: "Make the month.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });

    // Re-approve the SAME strategy ID V1 at a newer timestamp t2 while keep stays at revision 0.
    const t2 = new Date(t1Ms + 60_000);
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { approvedAt: t2 },
    });

    const sessionId = randomUUID();
    const auth = {
      provenance: { network: "mainnet" },
      turn: {
        id: staleTurn.id,
        workspaceId: world.workspaceId,
        sokoBotId: bot.id,
        actingUserId: world.ownerId,
        versionId: "cmo-v28-apply",
      },
      askedByKind: "OWNER",
    };
    const runtimeOps = {
      requireMutationAuthority: async () => undefined,
      requireSocialAccess: async () => ({
        id: world.workspaceId,
        organizationId: world.organizationId,
      }),
      resolveSocialPostMedia: async () => ({
        media: undefined,
        threadParts: undefined,
      }),
      writeCmoPieceFiles: async () => 0,
      reviewCmoPlan: async () => ({ problems: [], notes: [] }),
    };
    const planReview = await import("@/services/cmo-plan-review.service");
    const socialPostsSvc = await import("@/services/social-posts.service");
    const draftProblemsSpy = vi
      .spyOn(planReview, "cmoDraftProblems")
      .mockResolvedValue({
        problems: [],
        problemById: new Map(),
        costUsd: 0,
      });
    const ownMessageSpy = vi
      .spyOn(socialPostsSvc, "ownMessageProblem")
      .mockResolvedValue({ problem: null, costUsd: 0 });
    try {
      const calendarEntry: CmoCalendarEntry = {
        ...entry("keep", 7, "x", "Why teams switch."),
        id: world.posts.keep.id,
        visual: "Stale visual from t1 turn.",
      };
      await prisma.sokoBotToolCall.create({
        data: {
          turnId: staleTurn.id,
          toolCallId: "tc-reapprove-pieces",
          capability: "save_strategy",
          inputHash: "hash-reapprove-pieces",
          status: "PENDING",
          input: jsonInput({
            part: "pieces",
            strategy: { calendar: [calendarEntry] },
          }),
        },
      });
      await expect(
        saveCmoRecord(runtimeOps as never, auth as never, {
          turnId: staleTurn.id,
          sessionId,
          toolCallId: "tc-reapprove-pieces",
          capability: "save_strategy",
          cmoBaseVersionId: world.baseId,
          cmoExpectedPostRevisions: { [world.posts.keep.id]: 0 },
          input: {
            part: "pieces",
            strategy: { calendar: [calendarEntry] },
          },
        }),
      ).rejects.toThrow(/approved|changed|conflict/i);

      await prisma.sokoBotToolCall.create({
        data: {
          turnId: staleTurn.id,
          toolCallId: "tc-reapprove-social",
          capability: "update_social_post",
          inputHash: "hash-reapprove-social",
          status: "PENDING",
          input: jsonInput({
            projectId: world.projectId,
            postId: world.posts.keep.id,
            revision: 0,
            text: "Stale caption from t1 turn.",
          }),
        },
      });
      await expect(
        executeSocialTool(
          runtimeOps as never,
          {
            turnId: staleTurn.id,
            sessionId,
            toolCallId: "tc-reapprove-social",
            capability: "update_social_post",
            cmoBaseVersionId: world.baseId,
            input: {
              projectId: world.projectId,
              postId: world.posts.keep.id,
              revision: 0,
              text: "Stale caption from t1 turn.",
            },
          },
          auth as never,
        ),
      ).rejects.toThrow(/modified|approved|changed|conflict/i);

      const untouched = await read(world.posts.keep.id);
      expect(untouched.revision).toBe(0);
      expect(untouched.text).not.toBe("Stale caption from t1 turn.");
    } finally {
      draftProblemsSpy.mockRestore();
      ownMessageSpy.mockRestore();
    }
  });

  it("uses project-local timezone for production eligibility and originating ownerMessageAt for relative-date verification", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    await createNetworkScope("mainnet").networkDb.sokoBotSchedule.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        systemKey: "cmo-weekly-review",
        name: "Weekly review",
        prompt: "Review the week",
        cronExpression: "0 9 * * 1",
        timezone: "America/Los_Angeles",
        enabled: true,
        nextRunAt: new Date("2026-12-07T17:00:00Z"),
      },
    });

    // At 18:00 America/Los_Angeles on 2026-11-29 (02:00 UTC on 2026-11-30),
    // a 20:00 local draft on 2026-11-29 MUST be included in readCmoProduction's pending list.
    const laEveningNow = new Date("2026-11-30T02:00:00Z");
    const eveningDraft = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "x",
        text: "Draft brief for LA evening",
        status: "DRAFT",
        scheduledAt: new Date("2026-11-30T04:00:00Z"),
        timezone: "America/Los_Angeles",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "la-evening-post",
          title: "LA evening post",
          format: "post",
          date: "2026-11-29",
          time: "20:00",
          brief: "Tonight at 8pm Pacific.",
        }),
      },
      select: { id: true },
    });
    const cuso = await findCusoForBot(bot.id);
    expect(cuso).not.toBeNull();
    const prodRead = await readCmoProduction(cuso!, {
      connected: new Set(["x"]),
      subscribed: true,
      now: laEveningNow,
    });
    expect(
      prodRead.pending.some((piece) => piece.socialPostId === eveningDraft.id),
    ).toBe(true);

    // Originating owner message sent Sunday 2026-11-29 23:59 LA (2026-11-30T07:59:00Z),
    // evaluated Monday 2026-11-30 00:02 LA (2026-11-30T08:02:00Z):
    // verifier MUST receive currentDate = "2026-11-29 (Sunday)" so "tomorrow" resolves to Monday.
    let seenCurrentDate: string | undefined;
    let seenTimeZone: string | undefined;
    const outcome = await applyCmoChange({
      candidateId: world.candidateId,
      userId: world.ownerId,
      now: new Date("2026-11-30T08:02:00Z"),
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
      ownerAuthorization: {
        ownerMessage: "Move the post to tomorrow.",
        ownerMessageAt: new Date("2026-11-30T07:59:00Z"),
        verify: async (verifyInput) => {
          seenCurrentDate = verifyInput.currentDate;
          seenTimeZone = verifyInput.timeZone;
          return { approved: true, costUsd: 0 };
        },
      },
    });
    expect(outcome.applied).toBe(true);
    expect(seenCurrentDate).toBe("2026-11-29 (Sunday)");
    expect(seenTimeZone).toBe("America/Los_Angeles");
  });

  it("cancels or reports refusal on an archived SCHEDULED retry when removed on C, and uses intended occurrence for late cross-month deliveries (Codex #1/#2)", async () => {
    // 1a. Archived SCHEDULED retry on A removed on C -> C MUST cancel that row on its X account!
    const worldCancel = await seed();
    await prisma.socialPost.update({
      where: { id: worldCancel.posts.price.id },
      data: {
        socialConnectionId: worldCancel.xConnectionId,
        status: "PUBLISHING",
        leaseToken: "lease-cancel-1",
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    const planB = await prisma.marketingStrategy.create({
      data: {
        projectId: worldCancel.projectId,
        plan: jsonInput(
          plan([
            entry("move", 2, "x"),
            entry("price", 3, "x", "Plans from $29 a month."),
            entry("drop", 4, "linkedin"),
            entry("keep", 7, "x", "Updated angle on B."),
          ]),
        ),
      },
      select: { id: true },
    });
    expect(
      (
        await applyCmoChange({
          candidateId: planB.id,
          userId: worldCancel.ownerId,
          expectedBase: {
            versionId: worldCancel.baseId,
            updatedAt: worldCancel.baseUpdatedAt,
          },
        })
      ).applied,
    ).toBe(true);
    // Publisher returns the row to SCHEDULED on A.
    await prisma.socialPost.update({
      where: { id: worldCancel.posts.price.id },
      data: {
        status: "SCHEDULED",
        leaseToken: null,
        leaseExpiresAt: null,
        scheduledAt: new Date(`${day(3)}T09:15:00Z`),
        nextAttemptAt: new Date(`${day(3)}T09:15:00Z`),
      },
    });
    const bRow = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: planB.id },
      select: { updatedAt: true },
    });
    // C removes `price` from the calendar.
    const planC = await prisma.marketingStrategy.create({
      data: {
        projectId: worldCancel.projectId,
        plan: jsonInput(
          plan([
            entry("move", 2, "x"),
            entry("drop", 4, "linkedin"),
            entry("keep", 7, "x", "Updated angle on B."),
          ]),
        ),
      },
      select: { id: true },
    });
    const outCancel = await applyCmoChange({
      candidateId: planC.id,
      userId: worldCancel.ownerId,
      expectedBase: {
        versionId: planB.id,
        updatedAt: bRow.updatedAt.toISOString(),
      },
    });
    expect(outCancel.applied).toBe(true);
    if (outCancel.applied) {
      expect(outCancel.refused).toEqual([]);
    }
    expect((await read(worldCancel.posts.price.id)).status).toBe("CANCELED");

    // 1b. If the archived SCHEDULED retry transitions back to PUBLISHING right before
    //     C cancels it, C MUST report a refusal instead of silently ignoring it.
    const worldRefuse = await seed();
    await prisma.socialPost.update({
      where: { id: worldRefuse.posts.price.id },
      data: {
        socialConnectionId: worldRefuse.xConnectionId,
        status: "PUBLISHING",
        leaseToken: "lease-refuse-1",
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    const planB2 = await prisma.marketingStrategy.create({
      data: {
        projectId: worldRefuse.projectId,
        plan: jsonInput(
          plan([
            entry("move", 2, "x"),
            entry("price", 3, "x", "Plans from $29 a month."),
            entry("drop", 4, "linkedin"),
            entry("keep", 7, "x", "Updated angle on B2."),
          ]),
        ),
      },
      select: { id: true },
    });
    expect(
      (
        await applyCmoChange({
          candidateId: planB2.id,
          userId: worldRefuse.ownerId,
          expectedBase: {
            versionId: worldRefuse.baseId,
            updatedAt: worldRefuse.baseUpdatedAt,
          },
        })
      ).applied,
    ).toBe(true);
    await prisma.socialPost.update({
      where: { id: worldRefuse.posts.price.id },
      data: {
        status: "SCHEDULED",
        leaseToken: null,
        leaseExpiresAt: null,
        scheduledAt: new Date(`${day(3)}T09:15:00Z`),
      },
    });
    const b2Row = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: planB2.id },
      select: { updatedAt: true },
    });
    const planC2 = await prisma.marketingStrategy.create({
      data: {
        projectId: worldRefuse.projectId,
        plan: jsonInput(
          plan([
            entry("move", 2, "x"),
            entry("drop", 4, "linkedin"),
            entry("keep", 7, "x", "Updated angle on B2."),
          ]),
        ),
      },
      select: { id: true },
    });
    const outRefuse = await applyCmoChange({
      candidateId: planC2.id,
      userId: worldRefuse.ownerId,
      expectedBase: {
        versionId: planB2.id,
        updatedAt: b2Row.updatedAt.toISOString(),
      },
      ownerAuthorization: {
        ownerMessage: "Remove the price post from the calendar.",
        verify: async () => {
          // Row starts publishing again right before cancel runs!
          await prisma.socialPost.update({
            where: { id: worldRefuse.posts.price.id },
            data: {
              status: "PUBLISHING",
              leaseToken: "lease-refuse-2",
              leaseExpiresAt: new Date(Date.now() + 60_000),
            },
          });
          return { approved: true, costUsd: 0 };
        },
      },
    });
    // Because the post left SCHEDULED during verification, op-set drift stops apply cleanly.
    expect(outRefuse.applied).toBe(false);

    // 2. Codex #2: Late delivery crossing midnight (scheduled last day of month M at 23:59 UTC,
    //    published M+1-01 at 00:00:15 UTC) belongs to month M, NOT M+1, so month M+1's recurring
    //    entry on day 28 MUST still be created!
    const worldLate = await seed();
    const curMonth = day(0).slice(0, 7);
    const [yearStr, monthStr] = curMonth.split("-");
    const year = Number(yearStr);
    const month = Number(monthStr);
    const lastDayNum = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const lastDayIso = `${curMonth}-${String(lastDayNum).padStart(2, "0")}`;
    const nextMonth =
      month === 12
        ? `${year + 1}-01`
        : `${year}-${String(month + 1).padStart(2, "0")}`;
    await prisma.socialPost.update({
      where: { id: worldLate.posts.price.id },
      data: {
        status: "PUBLISHED",
        scheduledAt: new Date(`${lastDayIso}T23:59:00Z`),
        publishedAt: new Date(`${nextMonth}-01T00:00:15Z`),
      },
    });
    const nextMonthRecurrence = await prisma.marketingStrategy.create({
      data: {
        projectId: worldLate.projectId,
        plan: jsonInput(
          marketingStrategyPlanSchema.parse({
            ...plan([
              {
                ...entry("price", 3, "x", "Next month recurring price post."),
                date: `${nextMonth}-28`,
              },
            ]),
            month: nextMonth,
          }),
        ),
      },
      select: { id: true },
    });
    const outLate = await applyCmoChange({
      candidateId: nextMonthRecurrence.id,
      userId: worldLate.ownerId,
      expectedBase: {
        versionId: worldLate.baseId,
        updatedAt: worldLate.baseUpdatedAt,
      },
    });
    expect(outLate.applied).toBe(true);
    const latePricePosts = await prisma.socialPost.findMany({
      where: {
        projectId: worldLate.projectId,
        provider: "x",
        planning: { path: ["id"], equals: "price" },
      },
      orderBy: [{ createdAt: "asc" }],
      select: {
        id: true,
        status: true,
        marketingStrategyId: true,
        scheduledAt: true,
      },
    });
    expect(latePricePosts).toHaveLength(2);
    expect(latePricePosts[0]?.status).toBe("PUBLISHED");
    expect(latePricePosts[1]).toMatchObject({
      status: "DRAFT",
      marketingStrategyId: nextMonthRecurrence.id,
    });
    expect(latePricePosts[1]?.scheduledAt?.toISOString().slice(0, 10)).toBe(
      `${nextMonth}-28`,
    );
  });

  it("enforces strict unit/arithmetic grounding, matched incomplete receipts, and day-21 read_calendar reread ranges on PG17 (Codex #3/#4/#5)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const turn = await prisma.sokoBotTurn.create({
      data: {
        workspaceId: world.workspaceId,
        sokoBotId: bot.id,
        clientTurnId: `chat:codex345:${randomUUID()}`,
        source: "CHAT",
        status: "RUNNING",
        versionId: "cmo-v28-apply",
        userMessage: "Check prices and calendar.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });

    // Codex #3: $19 sheet + "10% discount" MUST reject $999 under 0.99 stub scores,
    // and "Page 49" MUST reject $49 under 0.99 stub scores.
    const positiveStub = (async () => ({
      answers: new Map([
        [
          "candidateMatchesOwnerRequest",
          { type: "boolean" as const, probability: 0.99 },
        ],
        [
          "candidateFactsGrounded",
          { type: "boolean" as const, probability: 0.99 },
        ],
      ]),
      costUsd: 0.00001,
    })) as never;

    const cand999 = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            ...BASE.filter((item) => item.id !== "price"),
            entry("price", 3, "x", "Wholesale price: $999/month."),
          ]),
        ),
      },
      select: { id: true },
    });
    const out999 = await applyCmoChange({
      candidateId: cand999.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
      ownerAuthorization: {
        ownerMessage:
          "Use the wholesale price from price-list.pdf with a 10% discount.",
        sourceExcerpts: [
          {
            tool: "read_file",
            target: "price-list.pdf",
            content: "Wholesale price: $19/month.",
          },
        ],
        verify: (v) => ownerChatAuthorizesCandidate(v, positiveStub),
      },
    });
    expect(out999.applied).toBe(false);

    const cand49 = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            ...BASE.filter((item) => item.id !== "price"),
            entry("price", 3, "x", "Wholesale price: $49/month."),
          ]),
        ),
      },
      select: { id: true },
    });
    const out49 = await applyCmoChange({
      candidateId: cand49.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
      ownerAuthorization: {
        ownerMessage: "Update our wholesale price from price-list.pdf.",
        sourceExcerpts: [
          {
            tool: "read_file",
            target: "price-list.pdf",
            content: "Page 49. Wholesale price is pending.",
          },
        ],
        verify: (v) => ownerChatAuthorizesCandidate(v, positiveStub),
      },
    });
    expect(out49.applied).toBe(false);

    // Codex #4: Complete named price-list.pdf ($19) + clipped archive-notes.pdf approves!
    const cand19 = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            ...BASE.filter((item) => item.id !== "price"),
            entry("price", 3, "x", "Wholesale price: $19/month."),
          ]),
        ),
      },
      select: { id: true },
    });
    const out19 = await applyCmoChange({
      candidateId: cand19.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: world.baseUpdatedAt,
      },
      ownerAuthorization: {
        ownerMessage: "Use price-list.pdf to update our wholesale price.",
        sourceExcerpts: [
          {
            tool: "read_file",
            target: "price-list.pdf",
            content: "Wholesale price: $19/month.",
          },
          {
            tool: "read_file",
            target: "archive-notes.pdf",
            content: "Old notes...",
            truncated: true,
          },
        ],
        verify: (v) => ownerChatAuthorizesCandidate(v, positiveStub),
      },
    });
    expect(out19.applied).toBe(true);

    // Codex #4b: Direct owner-supplied "$19" ("Set the newsletter price to $19.")
    // alongside an unrelated clipped read_email approves cleanly on PG17 too!
    const cand19Row = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: cand19.id },
      select: { updatedAt: true },
    });
    const candNewsletter = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            ...BASE.filter((item) => item.id !== "price"),
            entry("price", 3, "x", "Newsletter price: $19/month."),
          ]),
        ),
      },
      select: { id: true },
    });
    const outNewsletter = await applyCmoChange({
      candidateId: candNewsletter.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: cand19.id,
        updatedAt: cand19Row.updatedAt.toISOString(),
      },
      ownerAuthorization: {
        ownerMessage: "Set the newsletter price to $19.",
        sourceExcerpts: [
          {
            tool: "read_email",
            target: "inbox-email-42",
            content: "Unrelated email...",
            truncated: true,
          },
        ],
        verify: (v) => ownerChatAuthorizesCandidate(v, positiveStub),
      },
    });
    expect(outNewsletter.applied).toBe(true);

    // Codex #5: Real read_calendar on an approved version with a plan-only entry 21 days out.
    const day21 = day(21);
    const liveMonth = day21.slice(0, 7);
    const [ly, lm] = liveMonth.split("-").map(Number);
    const liveLastDay = new Date(Date.UTC(ly!, lm!, 0)).getUTCDate();
    const liveRange = {
      from: `${liveMonth}-01`,
      to: `${liveMonth}-${String(liveLastDay).padStart(2, "0")}`,
    };
    const day21Strategy = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          marketingStrategyPlanSchema.parse({
            ...plan([
              {
                ...entry("plan-day-21", 21, "x", "Old $15/mo plan-only entry."),
                date: day21,
              },
            ]),
            month: liveMonth,
          }),
        ),
      },
      select: { id: true },
    });
    await prisma.sokoBotContextSnapshot.create({
      data: {
        turnId: turn.id,
        generatedAt: new Date(),
        schemaVersion: 1,
        hash: `hash-day21-${randomUUID()}`,
        packet: jsonInput({ workspace: { marketing: { core: {} } } }),
        byteSize: 64,
        tokenEstimate: 16,
        counts: jsonInput({}),
        omissions: jsonInput({}),
      },
    });
    const readAuth = {
      turn: {
        id: turn.id,
        workspaceId: world.workspaceId,
        sokoBotId: bot.id,
        actingUserId: world.ownerId,
        versionId: "cmo-v28-apply",
      },
    } as never;

    // Following ids: clippedEntryIds (retained when liveCalendarVersionId === base) finds day 21.
    const byIds = (await executeCmoRead(
      {
        turnId: turn.id,
        sessionId: randomUUID(),
        toolCallId: "tc-day21-ids",
        capability: "read_calendar",
        input: { versionId: day21Strategy.id, ids: ["plan-day-21"] },
      },
      readAuth,
      new Date(`${day(0)}T12:00:00Z`),
    )) as { pieces: Array<{ id: string }> };
    expect(byIds.pieces.map((piece) => piece.id)).toContain("plan-day-21");

    // Following full-month from..to (emitted when approval changed) ALSO finds day 21
    // (unlike bare version-only read_calendar which defaults to 7 days and misses day 21!).
    const byRange = (await executeCmoRead(
      {
        turnId: turn.id,
        sessionId: randomUUID(),
        toolCallId: "tc-day21-range",
        capability: "read_calendar",
        input: {
          versionId: day21Strategy.id,
          from: liveRange.from,
          to: liveRange.to,
        },
      },
      readAuth,
      new Date(`${day(0)}T12:00:00Z`),
    )) as { pieces: Array<{ id: string }> };
    expect(byRange.pieces.map((piece) => piece.id)).toContain("plan-day-21");
  });

  it("cancels midnight-crossing scheduled retries and isolates LinkedIn-only edits from archived X retries on PG17 (Codex #1/#2)", async () => {
    // Codex #1: X post scheduled 23:59 yesterday, nextAttemptAt 00:02 today; at 00:01 owner removes it
    // -> MUST cancel the connected X row (NOT return applied:true with empty refusals leaving it SCHEDULED).
    const worldMidnight = await seed();
    const yesterday = day(-1);
    const todayStr = day(0);
    const midnightBasePlan = marketingStrategyPlanSchema.parse({
      ...plan([
        {
          ...entry("price", -1, "x", "Old $29 midnight post."),
          date: yesterday,
          time: "23:59",
        },
        entry("keep", 7, "x", "Why teams switch."),
      ]),
      month: todayStr.slice(0, 7),
    });
    const updatedBase = await prisma.marketingStrategy.update({
      where: { id: worldMidnight.baseId },
      data: { plan: jsonInput(midnightBasePlan) },
      select: { updatedAt: true },
    });
    await prisma.socialPost.update({
      where: { id: worldMidnight.posts.price.id },
      data: {
        status: "SCHEDULED",
        leaseToken: null,
        leaseExpiresAt: null,
        scheduledAt: new Date(`${yesterday}T23:59:00Z`),
        nextAttemptAt: new Date(`${todayStr}T00:02:00Z`),
        lastError: "429 rate limit",
        planning: jsonInput({
          id: "price",
          title: "Piece price",
          format: "post",
          date: yesterday,
          time: "23:59",
        }),
      },
    });
    const removeMidnightCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: worldMidnight.projectId,
        plan: jsonInput(
          marketingStrategyPlanSchema.parse({
            ...plan([entry("keep", 7, "x", "Why teams switch.")]),
            month: todayStr.slice(0, 7),
          }),
        ),
      },
      select: { id: true },
    });
    const outMidnight = await applyCmoChange({
      candidateId: removeMidnightCandidate.id,
      userId: worldMidnight.ownerId,
      expectedBase: {
        versionId: worldMidnight.baseId,
        updatedAt: updatedBase.updatedAt.toISOString(),
      },
      now: new Date(`${todayStr}T00:01:00Z`),
    });
    expect(outMidnight.applied).toBe(true);
    if (outMidnight.applied) {
      expect(outMidnight.refused).toEqual([]);
      expect(outMidnight.receipts.join("\n")).toContain("Canceled");
    }
    const midnightRowAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: worldMidnight.posts.price.id },
      select: { status: true },
    });
    expect(midnightRowAfter.status).toBe("CANCELED");

    // Codex #2: Approved B moved `price` from X to LinkedIn while X was PUBLISHING on A;
    // when X returns to SCHEDULED retry on A, C's LinkedIn-only edit MUST rewrite ONLY the
    // LinkedIn post and leave the archived X retry untouched on A (same caption + marketingStrategyId A).
    const worldCrossNet = await seed();
    const originalXText = (
      await prisma.socialPost.findUniqueOrThrow({
        where: { id: worldCrossNet.posts.price.id },
        select: { text: true },
      })
    ).text;
    await prisma.socialPost.update({
      where: { id: worldCrossNet.posts.price.id },
      data: {
        status: "PUBLISHING",
        leaseToken: "lease-x-pub",
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    const planMoveToLi = await prisma.marketingStrategy.create({
      data: {
        projectId: worldCrossNet.projectId,
        plan: jsonInput(
          plan([
            entry("move", 2, "x"),
            entry("price", 3, "linkedin", "LinkedIn version v1."),
            entry("drop", 4, "linkedin"),
            entry("keep", 7, "x", "Why teams switch."),
          ]),
        ),
      },
      select: { id: true },
    });
    const outMoveB = await applyCmoChange({
      candidateId: planMoveToLi.id,
      userId: worldCrossNet.ownerId,
      expectedBase: {
        versionId: worldCrossNet.baseId,
        updatedAt: worldCrossNet.baseUpdatedAt,
      },
    });
    expect(outMoveB.applied).toBe(true);
    const liRowOnB = await prisma.socialPost.findFirstOrThrow({
      where: {
        projectId: worldCrossNet.projectId,
        marketingStrategyId: planMoveToLi.id,
        provider: "linkedin",
        planning: { path: ["id"], equals: "price" },
      },
      select: { id: true },
    });
    // Publisher returns archived X post on A back to SCHEDULED for retry.
    const xRetryBefore = await prisma.socialPost.update({
      where: { id: worldCrossNet.posts.price.id },
      data: {
        status: "SCHEDULED",
        leaseToken: null,
        leaseExpiresAt: null,
        scheduledAt: new Date(`${day(3)}T09:15:00Z`),
        nextAttemptAt: new Date(`${day(3)}T09:15:00Z`),
        lastError: "transient x error",
      },
      select: { revision: true, marketingStrategyId: true },
    });
    expect(xRetryBefore.marketingStrategyId).toBe(worldCrossNet.baseId);
    const bUpdated = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: planMoveToLi.id },
      select: { updatedAt: true },
    });
    const planEditLiOnly = await prisma.marketingStrategy.create({
      data: {
        projectId: worldCrossNet.projectId,
        plan: jsonInput(
          plan([
            entry("move", 2, "x"),
            entry("price", 3, "linkedin", "LinkedIn-only updated caption v2."),
            entry("drop", 4, "linkedin"),
            entry("keep", 7, "x", "Why teams switch."),
          ]),
        ),
      },
      select: { id: true },
    });
    const outEditC = await applyCmoChange({
      candidateId: planEditLiOnly.id,
      userId: worldCrossNet.ownerId,
      expectedBase: {
        versionId: planMoveToLi.id,
        updatedAt: bUpdated.updatedAt.toISOString(),
      },
    });
    expect(outEditC.applied).toBe(true);
    const liRowAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: liRowOnB.id },
      select: { marketingStrategyId: true, planning: true, text: true },
    });
    expect(liRowAfter.marketingStrategyId).toBe(planEditLiOnly.id);
    expect(planningMetaOf(liRowAfter.planning)?.brief).toContain(
      "LinkedIn-only updated caption v2.",
    );
    const xRetryAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: worldCrossNet.posts.price.id },
      select: {
        marketingStrategyId: true,
        status: true,
        text: true,
        revision: true,
      },
    });
    expect(xRetryAfter).toEqual({
      marketingStrategyId: worldCrossNet.baseId,
      status: "SCHEDULED",
      text: originalXText,
      revision: xRetryBefore.revision,
    });
  });

  it("enforces discount direction/rounding, named-source scoping, persisted file display names + full URL matching, and 20-ID overflow range rereads on PG17 (Codex #3/#4/#5/#6)", async () => {
    const world = await seed();
    const bot = await prisma.sokoBot.create({
      data: {
        workspaceId: world.workspaceId,
        projectId: world.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const positiveStub = (async () => ({
      answers: new Map([
        [
          "candidateMatchesOwnerRequest",
          { type: "boolean" as const, probability: 0.99 },
        ],
        [
          "candidateFactsGrounded",
          { type: "boolean" as const, probability: 0.99 },
        ],
      ]),
      costUsd: 0.00001,
    })) as never;

    // Codex #3: $19 wholesale + "10% discount" rejects $20.90 and $17 while accepting $17.10.
    const makeCand = (brief: string) =>
      prisma.marketingStrategy.create({
        data: {
          projectId: world.projectId,
          plan: jsonInput(
            plan([
              ...BASE.filter((item) => item.id !== "price"),
              entry("price", 3, "x", brief),
            ]),
          ),
        },
        select: { id: true },
      });

    const discountTurn = await prisma.sokoBotTurn.create({
      data: {
        workspaceId: world.workspaceId,
        sokoBotId: bot.id,
        clientTurnId: `chat:discount:${randomUUID()}`,
        source: "CHAT",
        status: "RUNNING",
        versionId: "cmo-v28-apply",
        userMessage:
          "Apply a 10% discount to the wholesale price in price-list.pdf.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotToolCall.create({
      data: {
        turnId: discountTurn.id,
        toolCallId: "tc-price-19",
        capability: "read_file",
        inputHash: "hash-price-19",
        status: "COMPLETED",
        input: jsonInput({ fileId: "file-uuid-price-19" }),
        result: jsonInput({
          id: "file-uuid-price-19",
          name: "price-list.pdf",
          type: "application/pdf",
          text: "Wholesale price: $19/month.",
          truncated: false,
        }),
      },
    });
    const discountExcerpts = await loadTurnSourceExcerpts(discountTurn.id);
    expect(discountExcerpts.excerpts[0]).toMatchObject({
      tool: "read_file",
      target: "file-uuid-price-19",
      targetName: "price-list.pdf",
    });

    const cand2090 = await makeCand("Wholesale price: $20.90/month.");
    expect(
      (
        await applyCmoChange({
          candidateId: cand2090.id,
          userId: world.ownerId,
          expectedBase: {
            versionId: world.baseId,
            updatedAt: world.baseUpdatedAt,
          },
          ownerAuthorization: {
            ownerMessage:
              "Apply a 10% discount to the wholesale price in price-list.pdf.",
            sourceExcerpts: discountExcerpts.excerpts,
            verify: (v) => ownerChatAuthorizesCandidate(v, positiveStub),
          },
        })
      ).applied,
    ).toBe(false);

    const cand17Whole = await makeCand("Wholesale price: $17/month.");
    expect(
      (
        await applyCmoChange({
          candidateId: cand17Whole.id,
          userId: world.ownerId,
          expectedBase: {
            versionId: world.baseId,
            updatedAt: world.baseUpdatedAt,
          },
          ownerAuthorization: {
            ownerMessage:
              "Apply a 10% discount to the wholesale price in price-list.pdf.",
            sourceExcerpts: discountExcerpts.excerpts,
            verify: (v) => ownerChatAuthorizesCandidate(v, positiveStub),
          },
        })
      ).applied,
    ).toBe(false);

    // Codex #4: Named price-list.pdf (wholesale pending) + separate complete shipping.pdf ($49 fee) -> MUST reject $49 wholesale!
    const shipTurn = await prisma.sokoBotTurn.create({
      data: {
        workspaceId: world.workspaceId,
        sokoBotId: bot.id,
        clientTurnId: `chat:ship:${randomUUID()}`,
        source: "CHAT",
        status: "RUNNING",
        versionId: "cmo-v28-apply",
        userMessage: "Update our wholesale price from price-list.pdf.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotToolCall.createMany({
      data: [
        {
          turnId: shipTurn.id,
          toolCallId: "tc-price-pending",
          capability: "read_file",
          inputHash: "hash-price-pending",
          status: "COMPLETED",
          input: jsonInput({ fileId: "file-uuid-pending" }),
          result: jsonInput({
            id: "file-uuid-pending",
            name: "price-list.pdf",
            type: "application/pdf",
            text: "Wholesale price is pending.",
            truncated: false,
          }),
        },
        {
          turnId: shipTurn.id,
          toolCallId: "tc-shipping-49",
          capability: "read_file",
          inputHash: "hash-shipping-49",
          status: "COMPLETED",
          input: jsonInput({ fileId: "file-uuid-shipping" }),
          result: jsonInput({
            id: "file-uuid-shipping",
            name: "shipping.pdf",
            type: "application/pdf",
            text: "Standard shipping fee: $49.",
            truncated: false,
          }),
        },
      ],
    });
    const shipExcerpts = await loadTurnSourceExcerpts(shipTurn.id);
    const candShip49 = await makeCand("Wholesale price: $49/month.");
    expect(
      (
        await applyCmoChange({
          candidateId: candShip49.id,
          userId: world.ownerId,
          expectedBase: {
            versionId: world.baseId,
            updatedAt: world.baseUpdatedAt,
          },
          ownerAuthorization: {
            ownerMessage: "Update our wholesale price from price-list.pdf.",
            sourceExcerpts: shipExcerpts.excerpts,
            verify: (v) => ownerChatAuthorizesCandidate(v, positiveStub),
          },
        })
      ).applied,
    ).toBe(false);

    // Codex #5a: Persisted clipped read_file({ fileId }) for handbook.md + complete unrelated faq.md -> MUST refuse!
    const hbTurn = await prisma.sokoBotTurn.create({
      data: {
        workspaceId: world.workspaceId,
        sokoBotId: bot.id,
        clientTurnId: `chat:hb:${randomUUID()}`,
        source: "CHAT",
        status: "RUNNING",
        versionId: "cmo-v28-apply",
        userMessage: "Update our return guarantee from handbook.md.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotToolCall.createMany({
      data: [
        {
          turnId: hbTurn.id,
          toolCallId: "tc-hb-clipped",
          capability: "read_file",
          inputHash: "hash-hb-clipped",
          status: "COMPLETED",
          input: jsonInput({ fileId: "file-opaque-hb-99" }),
          result: persistedToolResult(
            {
              id: "file-opaque-hb-99",
              name: "handbook.md",
              type: "text/markdown",
              text: `Chapter 1 intro. ${"policy ".repeat(3_000)}`,
              truncated: true,
            },
            "read_file",
          ),
        },
        {
          turnId: hbTurn.id,
          toolCallId: "tc-faq-complete",
          capability: "read_file",
          inputHash: "hash-faq-complete",
          status: "COMPLETED",
          input: jsonInput({ fileId: "file-opaque-faq-88" }),
          result: jsonInput({
            id: "file-opaque-faq-88",
            name: "faq.md",
            type: "text/markdown",
            text: "We ship globally.",
            truncated: false,
          }),
        },
      ],
    });
    const hbExcerpts = await loadTurnSourceExcerpts(hbTurn.id);
    expect(hbExcerpts.excerpts[0]).toMatchObject({
      tool: "read_file",
      target: "file-opaque-hb-99",
      targetName: "handbook.md",
      truncated: true,
    });
    const candGuarantee = await makeCand("Lifetime return guarantee.");
    expect(
      (
        await applyCmoChange({
          candidateId: candGuarantee.id,
          userId: world.ownerId,
          expectedBase: {
            versionId: world.baseId,
            updatedAt: world.baseUpdatedAt,
          },
          ownerAuthorization: {
            ownerMessage: "Update our return guarantee from handbook.md.",
            sourceExcerpts: hbExcerpts.excerpts,
            verify: (v) => ownerChatAuthorizesCandidate(v, positiveStub),
          },
        })
      ).applied,
    ).toBe(false);

    // Codex #5b: Persisted complete web_fetch(/returns) + clipped web_fetch(/news) on same host -> MUST approve!
    const webTurn = await prisma.sokoBotTurn.create({
      data: {
        workspaceId: world.workspaceId,
        sokoBotId: bot.id,
        clientTurnId: `chat:web:${randomUUID()}`,
        source: "CHAT",
        status: "RUNNING",
        versionId: "cmo-v28-apply",
        userMessage:
          "Add our 30-day return window from https://example.com/returns.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotToolCall.createMany({
      data: [
        {
          turnId: webTurn.id,
          toolCallId: "tc-web-returns",
          capability: "web_fetch",
          inputHash: "hash-web-returns",
          status: "COMPLETED",
          input: jsonInput({ url: "https://example.com/returns" }),
          result: jsonInput({
            url: "https://example.com/returns",
            output: "Every purchase includes a 30-day return window.",
            truncated: false,
          }),
        },
        {
          turnId: webTurn.id,
          toolCallId: "tc-web-news",
          capability: "web_fetch",
          inputHash: "hash-web-news",
          status: "COMPLETED",
          input: jsonInput({ url: "https://example.com/news" }),
          result: jsonInput({
            url: "https://example.com/news",
            output: "Latest news...\n… [500 more characters]",
            truncated: true,
          }),
        },
      ],
    });
    const webExcerpts = await loadTurnSourceExcerpts(webTurn.id);
    const candReturns = await makeCand("Backed by our 30-day return window.");
    expect(
      (
        await applyCmoChange({
          candidateId: candReturns.id,
          userId: world.ownerId,
          expectedBase: {
            versionId: world.baseId,
            updatedAt: world.baseUpdatedAt,
          },
          ownerAuthorization: {
            ownerMessage:
              "Add our 30-day return window from https://example.com/returns.",
            sourceExcerpts: webExcerpts.excerpts,
            verify: (v) => ownerChatAuthorizesCandidate(v, positiveStub),
          },
        })
      ).applied,
    ).toBe(true);

    // Control for Codex #3: $17.10 with 10% discount on $19 approves on the live base!
    const returnsRow = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: candReturns.id },
      select: { updatedAt: true },
    });
    const cand1710 = await makeCand("Wholesale price: $17.10/month.");
    expect(
      (
        await applyCmoChange({
          candidateId: cand1710.id,
          userId: world.ownerId,
          expectedBase: {
            versionId: candReturns.id,
            updatedAt: returnsRow.updatedAt.toISOString(),
          },
          ownerAuthorization: {
            ownerMessage:
              "Apply a 10% discount to the wholesale price in price-list.pdf.",
            sourceExcerpts: discountExcerpts.excerpts,
            verify: (v) => ownerChatAuthorizesCandidate(v, positiveStub),
          },
        })
      ).applied,
    ).toBe(true);

    // Codex #6: 21 clipped plan-only entries -> brief caps clippedEntryIds at 20 + clippedEntryIdsMore: 1,
    // refused-apply answer directs full-month range + nextCursor reread, and executing read_calendar
    // across cursors finds entry #21 on PG17!
    const liveMonth = day(21).slice(0, 7);
    const [oy, om] = liveMonth.split("-").map(Number);
    const overflowLastDay = new Date(Date.UTC(oy!, om!, 0)).getUTCDate();
    const overflowRange = {
      from: `${liveMonth}-01`,
      to: `${liveMonth}-${String(overflowLastDay).padStart(2, "0")}`,
    };
    const twentyOneEntries: CmoCalendarEntry[] = Array.from(
      { length: 21 },
      (_, idx) => ({
        ...entry(
          `plan-overflow-${String(idx + 1).padStart(2, "0")}`,
          idx + 1,
          "x",
          `Plan-only brief #${idx + 1}: ${"detail ".repeat(80)}`,
        ),
        date: `${liveMonth}-${String(idx + 1).padStart(2, "0")}`,
      }),
    );
    const overflowStrategy = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          marketingStrategyPlanSchema.parse({
            ...plan(twentyOneEntries),
            month: liveMonth,
          }),
        ),
      },
      select: { id: true },
    });
    const overflowBrief = buildCmoStrategyChangeBrief(
      "Acme",
      "Update all December pricing.",
      cmoChangeCalendar(twentyOneEntries, []),
    );
    expect(overflowBrief.clippedEntryIds).toHaveLength(20);
    expect(overflowBrief.clippedEntryIdsMore).toBe(1);
    const overflowAnswer = cmoStrategyStepAnswer(
      {
        state: "saved",
        versionId: "proposed-overflow",
        base: {
          versionId: overflowStrategy.id,
          updatedAt: new Date().toISOString(),
        },
        liveCalendarVersionId: overflowStrategy.id,
        liveCalendarRange: overflowRange,
        toOwner: "Updated pricing.",
        fixed: 0,
        left: [],
        ownerRequestedChange: true,
        apply: { applied: false, reason: "waits for owner approval" },
        calendarDetailsTruncated: true,
        clippedEntryIds: overflowBrief.clippedEntryIds,
        clippedEntryIdsMore: overflowBrief.clippedEntryIdsMore,
      },
      false,
      true,
    );
    expect(String(overflowAnswer.next)).toContain(
      `read_calendar({ versionId: ${JSON.stringify(overflowStrategy.id)}, from: ${JSON.stringify(overflowRange.from)}, to: ${JSON.stringify(overflowRange.to)} })`,
    );
    expect(String(overflowAnswer.next)).toContain("nextCursor");

    await prisma.sokoBotContextSnapshot.create({
      data: {
        turnId: webTurn.id,
        generatedAt: new Date(),
        schemaVersion: 1,
        hash: `hash-overflow-${randomUUID()}`,
        packet: jsonInput({ workspace: { marketing: { core: {} } } }),
        byteSize: 64,
        tokenEstimate: 16,
        counts: jsonInput({}),
        omissions: jsonInput({}),
      },
    });
    const readAuth = {
      turn: {
        id: webTurn.id,
        workspaceId: world.workspaceId,
        sokoBotId: bot.id,
        actingUserId: world.ownerId,
        versionId: "cmo-v28-apply",
      },
    } as never;
    // Paginate through every cursor returned by the emitted range directive -> finds entry #21!
    const foundIds = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const res = (await executeCmoRead(
        {
          turnId: webTurn.id,
          sessionId: randomUUID(),
          toolCallId: `tc-overflow-page-${page}`,
          capability: "read_calendar",
          input: {
            versionId: overflowStrategy.id,
            from: overflowRange.from,
            to: overflowRange.to,
            ...(cursor ? { cursor } : {}),
          },
        },
        readAuth,
        new Date(`${day(0)}T12:00:00Z`),
      )) as { pieces: Array<{ id: string }>; nextCursor?: string | null };
      for (const piece of res.pieces) foundIds.add(piece.id);
      if (!res.nextCursor) break;
      cursor = res.nextCursor;
    }
    expect(foundIds.size).toBe(21);
    expect(foundIds.has("plan-overflow-21")).toBe(true);
  });

  it("handles due midnight posts, recovered archived video copies (cancel & respeak), bound source/math verification, and rollover overflow rereads on PG17", async () => {
    const positiveStub = async () => ({
      answers: new Map([
        [
          "candidateMatchesOwnerRequest",
          { type: "boolean" as const, probability: 0.99 },
        ],
        [
          "candidateFactsGrounded",
          { type: "boolean" as const, probability: 0.99 },
        ],
      ]),
      costUsd: 0.00001,
    });

    // 1. Due SCHEDULED posts after midnight (both first-pickup with nextAttemptAt=null
    //    and dependency retry with lastError=null) MUST cancel when removed at 00:01.
    for (const nextAttemptAt of [null, new Date("2027-07-02T00:00:30Z")]) {
      const wDue = await seed();
      const baseDue = await prisma.marketingStrategy.update({
        where: { id: wDue.baseId },
        data: {
          plan: jsonInput({
            ...plan([
              {
                ...entry("late-x", 0, "x", "Late post"),
                date: "2027-07-01",
                time: "23:59",
              },
            ]),
            month: "2027-07",
          }),
        },
      });
      await prisma.socialPost.update({
        where: { id: wDue.posts.price.id },
        data: {
          socialConnectionId: wDue.xConnectionId,
          status: "SCHEDULED",
          scheduledAt: new Date("2027-07-01T23:59:00Z"),
          nextAttemptAt,
          lastError: null,
          leaseToken: null,
          leaseExpiresAt: null,
          planning: jsonInput({
            id: "late-x",
            title: "late-x",
            format: "post",
            brief: "Late post",
          }),
        },
      });
      const candDue = await prisma.marketingStrategy.create({
        data: {
          projectId: wDue.projectId,
          plan: jsonInput({ ...plan([]), month: "2027-07" }),
        },
        select: { id: true },
      });
      const resDue = await applyCmoChange({
        candidateId: candDue.id,
        userId: wDue.ownerId,
        expectedBase: {
          versionId: baseDue.id,
          updatedAt: baseDue.updatedAt.toISOString(),
        },
        now: new Date("2027-07-02T00:01:00Z"),
      });
      expect(resDue.applied).toBe(true);
      if (resDue.applied) expect(resDue.refused).toEqual([]);
      expect((await read(wDue.posts.price.id)).status).toBe("CANCELED");
    }

    // 2. Archived linked video copy on strategy A (recovered to SCHEDULED after
    //    PUBLISHING during A -> B) MUST cancel when video is removed on C AND
    //    respeak cleanly when talking-video script changes on C, without touching
    //    an unrelated archived dropped-channel copy on A.
    const wVid = await seed();
    const mkConn = (provider: string) => {
      const suffix = randomUUID().slice(0, 8);
      return prisma.projectSocialConnection.create({
        data: {
          projectId: wVid.projectId,
          provider,
          externalAccountId: `${provider}-${suffix}`,
          externalHandle: `acme_${provider}_${suffix}`,
          composioConnectedAccountId: `ca-${provider}-${suffix}`,
          status: "active",
          activeExternalAccountKey: `${provider}:${provider}-${suffix}`,
          connectorUserId: `sokosumi:user:${wVid.ownerId}`,
          connectedAt: new Date(),
        },
        select: { id: true },
      });
    };
    const [tiktokConn, youtubeConn, igConn] = await Promise.all([
      mkConn("tiktok"),
      mkConn("youtube"),
      mkConn("instagram"),
    ]);
    const reelBase = {
      ...entry("reel-1", 4, "instagram", "Talking reel"),
      format: "video" as const,
      alsoOn: ["tiktok"],
      script: "Original script words.",
    };
    const aVid = await prisma.marketingStrategy.update({
      where: { id: wVid.baseId },
      data: { plan: jsonInput(plan([reelBase])) },
    });
    const reelVideoMedia = [
      {
        pathname: "drive/users/apply/reel.mp4",
        fileUrl: "https://example.test/reel.mp4",
        name: "reel.mp4",
        size: 2048,
        mimeType: "video/mp4",
        kind: "video",
      },
    ];
    const igPost = await prisma.socialPost.create({
      data: {
        projectId: wVid.projectId,
        workspaceId: wVid.workspaceId,
        creatorUserId: wVid.ownerId,
        marketingStrategyId: aVid.id,
        socialConnectionId: igConn.id,
        provider: "instagram",
        status: "DRAFT",
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        text: "Original script words.",
        media: jsonInput(reelVideoMedia),
        planning: jsonInput({
          id: "reel-1",
          title: "Talking reel",
          format: "video",
          script: "Original script words.",
          brief: "Talking reel",
        }),
      },
      select: { id: true },
    });
    const ttCopy = await prisma.socialPost.create({
      data: {
        projectId: wVid.projectId,
        workspaceId: wVid.workspaceId,
        creatorUserId: wVid.ownerId,
        marketingStrategyId: aVid.id,
        socialConnectionId: tiktokConn.id,
        provider: "tiktok",
        status: "PUBLISHING",
        leaseToken: "lease-tt-1",
        leaseExpiresAt: new Date(Date.now() + 60_000),
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        text: "Original script words.",
        media: jsonInput(reelVideoMedia),
        planning: jsonInput({
          id: "reel-1-copy-tt",
          title: "Talking reel",
          videoOf: "reel-1",
          format: "video",
          script: "Original script words.",
        }),
      },
      select: { id: true },
    });
    // Dropped YouTube copy also left PUBLISHING on A (NOT in B's alsoOn) must stay untouched.
    const ytDroppedCopy = await prisma.socialPost.create({
      data: {
        projectId: wVid.projectId,
        workspaceId: wVid.workspaceId,
        creatorUserId: wVid.ownerId,
        marketingStrategyId: aVid.id,
        socialConnectionId: youtubeConn.id,
        provider: "youtube",
        status: "PUBLISHING",
        leaseToken: "lease-yt-1",
        leaseExpiresAt: new Date(Date.now() + 60_000),
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        text: "Old YouTube copy.",
        planning: jsonInput({
          id: "reel-1-copy-yt",
          title: "Talking reel",
          videoOf: "reel-1",
          format: "video",
          script: "Original script words.",
        }),
      },
      select: { id: true },
    });
    const bVid = await prisma.marketingStrategy.create({
      data: {
        projectId: wVid.projectId,
        plan: jsonInput(
          plan([reelBase, entry("extra", 6, "x", "Extra post on B.")]),
        ),
      },
      select: { id: true },
    });
    expect(
      (
        await applyCmoChange({
          candidateId: bVid.id,
          userId: wVid.ownerId,
          expectedBase: {
            versionId: aVid.id,
            updatedAt: aVid.updatedAt.toISOString(),
          },
        })
      ).applied,
    ).toBe(true);
    // Both archived copies recover to SCHEDULED on A.
    await prisma.socialPost.updateMany({
      where: { id: { in: [ttCopy.id, ytDroppedCopy.id] } },
      data: {
        status: "SCHEDULED",
        leaseToken: null,
        leaseExpiresAt: null,
        nextAttemptAt: new Date(`${day(4)}T09:10:00Z`),
        lastError: "Retry scheduled",
      },
    });
    const ytBefore = await prisma.socialPost.findUniqueOrThrow({
      where: { id: ytDroppedCopy.id },
      select: { status: true, revision: true, marketingStrategyId: true },
    });
    const bVidFresh = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: bVid.id },
      select: { updatedAt: true },
    });
    // Edit talking-video script on C -> respeaks ttCopy and transfers it to C, leaving ytDroppedCopy untouched!
    const cVidEdit = await prisma.marketingStrategy.create({
      data: {
        projectId: wVid.projectId,
        plan: jsonInput(
          plan([
            { ...reelBase, script: "Updated script words." },
            entry("extra", 6, "x", "Extra post on B."),
          ]),
        ),
      },
      select: { id: true },
    });
    const editRes = await applyCmoChange({
      candidateId: cVidEdit.id,
      userId: wVid.ownerId,
      expectedBase: {
        versionId: bVid.id,
        updatedAt: bVidFresh.updatedAt.toISOString(),
      },
    });
    expect(editRes.applied).toBe(true);
    if (editRes.applied) expect(editRes.refused).toEqual([]);
    const ttAfterEdit = await prisma.socialPost.findUniqueOrThrow({
      where: { id: ttCopy.id },
      select: { status: true, marketingStrategyId: true, planning: true },
    });
    expect(ttAfterEdit.status).toBe("DRAFT");
    expect(ttAfterEdit.marketingStrategyId).toBe(cVidEdit.id);
    expect((ttAfterEdit.planning as { script?: string } | null)?.script).toBe(
      "Updated script words.",
    );
    expect(
      await prisma.socialPost.findUniqueOrThrow({
        where: { id: ytDroppedCopy.id },
        select: { status: true, revision: true, marketingStrategyId: true },
      }),
    ).toEqual(ytBefore);
    expect((await read(igPost.id)).marketingStrategyId).toBe(cVidEdit.id);

    // 3. Bound discount rate, cent rounding, same-line conflicting qualifier, and
    //    exact filename / URL query matching end-to-end against persisted receipts.
    const wSrc = await seed();
    const srcBot = await prisma.sokoBot.create({
      data: {
        workspaceId: wSrc.workspaceId,
        projectId: wSrc.projectId,
        versionId: "cmo-v28-apply",
        name: "Cuso",
      },
      select: { id: true },
    });
    const runSourceCheck = async (
      ownerMessage: string,
      candidateBrief: string,
      receipts: Array<{
        tool: "read_file" | "web_fetch";
        target: string;
        targetName?: string;
        content: string;
      }>,
    ): Promise<boolean> => {
      const turn = await prisma.sokoBotTurn.create({
        data: {
          workspaceId: wSrc.workspaceId,
          sokoBotId: srcBot.id,
          clientTurnId: `chat:src:${randomUUID()}`,
          source: "CHAT",
          status: "RUNNING",
          versionId: "cmo-v28-apply",
          userMessage: ownerMessage,
          capabilityNames: ["read_file", "web_fetch"],
          deadlineAt: new Date(Date.now() + 60_000),
        },
        select: { id: true },
      });
      for (const [idx, rec] of receipts.entries()) {
        await prisma.sokoBotToolCall.create({
          data: {
            turnId: turn.id,
            toolCallId: `tc-src-${idx}-${randomUUID().slice(0, 6)}`,
            capability: rec.tool,
            inputHash: `hash-src-${idx}-${randomUUID().slice(0, 6)}`,
            status: "COMPLETED",
            input: jsonInput(
              rec.tool === "web_fetch"
                ? { url: rec.target }
                : { fileId: rec.target },
            ),
            result: jsonInput(
              rec.tool === "web_fetch"
                ? { url: rec.target, text: rec.content, truncated: false }
                : {
                    id: rec.target,
                    ...(rec.targetName ? { name: rec.targetName } : {}),
                    text: rec.content,
                    truncated: false,
                  },
            ),
          },
        });
      }
      const excerpts = await loadTurnSourceExcerpts(turn.id);
      const candSummary = summarizeCandidateChanges({
        basePlan: plan([entry("price", 3, "x", "Current pricing.")]),
        candidatePlan: plan([entry("price", 3, "x", candidateBrief)]),
        ops: [],
        timeZone: "UTC",
      });
      const verdict = await ownerChatAuthorizesCandidate(
        {
          ownerMessage,
          sourceExcerpts: excerpts.excerpts,
          sourceExcerptsTruncated: excerpts.truncated,
          candidateSummary: candSummary,
        },
        positiveStub as never,
      );
      return verdict.approved;
    };

    expect(
      await runSourceCheck(
        "Apply a 10% discount to the wholesale price in tiers.pdf.",
        "Wholesale price: $80.",
        [
          {
            tool: "read_file",
            target: "file-tiers-1",
            targetName: "tiers.pdf",
            content: "Wholesale price: $100. Sales tax 20%.",
          },
        ],
      ),
    ).toBe(false);
    expect(
      await runSourceCheck(
        "Apply a 10% discount to the wholesale price in tiers.pdf.",
        "Wholesale price: $100.",
        [
          {
            tool: "read_file",
            target: "file-tiers-2",
            targetName: "tiers.pdf",
            content: "Wholesale price: $100. Sales tax 20%.",
          },
        ],
      ),
    ).toBe(false);
    expect(
      await runSourceCheck(
        "Apply a 10% discount to the wholesale price in tiers.pdf. Round down to the nearest cent.",
        "Wholesale price: $17.",
        [
          {
            tool: "read_file",
            target: "file-tiers-3",
            targetName: "tiers.pdf",
            content: "Wholesale price: $19.",
          },
        ],
      ),
    ).toBe(false);
    expect(
      await runSourceCheck(
        "Update the wholesale price from tiers.pdf.",
        "Wholesale price: $49.",
        [
          {
            tool: "read_file",
            target: "file-tiers-4",
            targetName: "tiers.pdf",
            content: "Wholesale price pending, shipping fee $49.",
          },
        ],
      ),
    ).toBe(false);
    expect(
      await runSourceCheck(
        "Update the wholesale price from member-tiers.pdf.",
        "Wholesale price: $72.",
        [
          {
            tool: "read_file",
            target: "file-tiers-5",
            targetName: "tiers.pdf",
            content: "Wholesale price: $72.",
          },
        ],
      ),
    ).toBe(false);
    expect(
      await runSourceCheck(
        "Use the wholesale price in https://catalog.example/prices?sku=blue.",
        "Wholesale price: $57.",
        [
          {
            tool: "web_fetch",
            target: "https://catalog.example/prices?sku=red",
            content: "Wholesale price: $57.",
          },
        ],
      ),
    ).toBe(false);

    // 4. Rollover overflow recovery: 21 clipped November carry-over entries +
    //    December month-end entry -> liveCalendarRange reaches BOTH rollover-21
    //    AND month-end within read_calendar's 31-day span limit.
    const rolloverItems = Array.from({ length: 21 }, (_, idx) => ({
      ...entry(
        `rollover-${String(idx + 1).padStart(2, "0")}`,
        0,
        "x",
        "Detailed rollover announcement ".repeat(35),
      ),
      date: `2027-11-${String(24 + Math.floor(idx / 3))}`,
    }));
    const rolloverCalendar = [
      ...rolloverItems,
      {
        ...entry("dec-end", 7, "x", "December closing reminder"),
        date: "2027-12-31",
      },
    ];
    const rolloverBase = await prisma.marketingStrategy.update({
      where: { id: wSrc.baseId },
      data: {
        plan: jsonInput({ ...plan(rolloverCalendar), month: "2027-12" }),
      },
    });
    const rolloverTurn = await prisma.sokoBotTurn.create({
      data: {
        workspaceId: wSrc.workspaceId,
        sokoBotId: srcBot.id,
        clientTurnId: `chat:rollover:${randomUUID()}`,
        source: "CHAT",
        status: "RUNNING",
        versionId: "cmo-v28-apply",
        userMessage: "Check each planned price.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    await prisma.sokoBotContextSnapshot.create({
      data: {
        turnId: rolloverTurn.id,
        generatedAt: new Date(),
        schemaVersion: 1,
        hash: `hash-rollover-${randomUUID()}`,
        packet: jsonInput({ workspace: { marketing: { core: {} } } }),
        byteSize: 64,
        tokenEstimate: 16,
        counts: jsonInput({}),
        omissions: jsonInput({}),
      },
    });
    const rolloverAuth = {
      turn: {
        id: rolloverTurn.id,
        workspaceId: wSrc.workspaceId,
        sokoBotId: srcBot.id,
        actingUserId: wSrc.ownerId,
        versionId: "cmo-v28-apply",
      },
    } as never;
    const rolloverBrief = buildCmoStrategyChangeBrief(
      "Acme",
      "Check all prices",
      cmoChangeCalendar(rolloverCalendar, []),
    );
    expect(rolloverBrief.clippedEntryIds).toHaveLength(20);
    expect(rolloverBrief.clippedEntryIdsMore).toBe(1);
    const { withOwnerApply } = await import(
      "@/services/soko-bot-runtime/cmo-strategy-step"
    );
    const rolloverEnd = await withOwnerApply(
      {
        state: "saved",
        versionId: wSrc.candidateId,
        base: {
          versionId: rolloverBase.id,
          updatedAt: rolloverBase.updatedAt.toISOString(),
        },
        toOwner: "Saved.",
        fixed: 0,
        left: [],
        ...(rolloverBrief.calendarDetailsTruncated
          ? { calendarDetailsTruncated: true as const }
          : {}),
        clippedEntryIds: rolloverBrief.clippedEntryIds,
        clippedEntryIdsMore: rolloverBrief.clippedEntryIdsMore,
      },
      {
        authorized: rolloverAuth,
        toolInput: {} as never,
        strategyTurn: false,
        ownerMessage: "Check all prices",
        gate: { apply: true, costUsd: 0 },
      },
      {
        applyChange: async () => ({
          applied: false,
          reason: "waiting for confirmation",
        }),
      },
    );
    expect(rolloverEnd.state).toBe("saved");
    if (rolloverEnd.state !== "saved" || !rolloverEnd.liveCalendarRange) {
      throw new Error("Expected pinned liveCalendarRange for rollover plan");
    }
    const rolloverCollected = new Set<string>();
    const collectPages = async (initial: Record<string, unknown>) => {
      let currentInput = initial;
      for (let page = 0; page < 40; page += 1) {
        const res = (await executeCmoRead(
          {
            capability: "read_calendar",
            input: currentInput,
            turnId: rolloverTurn.id,
            sessionId: randomUUID(),
            toolCallId: randomUUID(),
          },
          rolloverAuth,
          new Date("2027-11-23T12:00:00Z"),
        )) as { pieces: Array<{ id: string }>; nextCursor?: string };
        for (const piece of res.pieces) rolloverCollected.add(piece.id);
        if (!res.nextCursor) return;
        currentInput = { cursor: res.nextCursor };
      }
      throw new Error("read_calendar cursor did not finish");
    };
    await collectPages({
      versionId: rolloverBase.id,
      ids: rolloverBrief.clippedEntryIds,
    });
    await collectPages({
      versionId: rolloverBase.id,
      ...rolloverEnd.liveCalendarRange,
    });
    for (const item of rolloverCalendar) {
      expect(rolloverCollected.has(item.id)).toBe(true);
    }
  });

  it("revises recovered primary on A with copy on B and enforces named-source base, verbatim promo copy, shipping fee labels, and case-sensitive URLs on PG17", async () => {
    const positiveStub = async () => ({
      answers: new Map([
        [
          "candidateMatchesOwnerRequest",
          { type: "boolean" as const, probability: 0.99 },
        ],
        [
          "candidateFactsGrounded",
          { type: "boolean" as const, probability: 0.99 },
        ],
      ]),
      costUsd: 0.00001,
    });

    // 1. Primary video PUBLISHING on A while linked TikTok copy moves to B; after
    //    primary returns to SCHEDULED on A, revising its script on C (including
    //    ownerAuthorization preview + revision capture + write) updates BOTH rows cleanly.
    const wRev = await seed();
    const mkConn = (provider: string) => {
      const suffix = randomUUID().slice(0, 8);
      return prisma.projectSocialConnection.create({
        data: {
          projectId: wRev.projectId,
          provider,
          externalAccountId: `${provider}-${suffix}`,
          externalHandle: `acme_${provider}_${suffix}`,
          composioConnectedAccountId: `ca-${provider}-${suffix}`,
          status: "active",
          activeExternalAccountKey: `${provider}:${provider}-${suffix}`,
          connectorUserId: `sokosumi:user:${wRev.ownerId}`,
          connectedAt: new Date(),
        },
        select: { id: true },
      });
    };
    const [igConn, ttConn] = await Promise.all([
      mkConn("instagram"),
      mkConn("tiktok"),
    ]);
    const dispatchVideo = {
      ...entry("dispatch", 2, "instagram", "Warehouse walkthrough"),
      format: "video" as const,
      script: "Original warehouse dispatch script.",
      alsoOn: ["tiktok"],
    };
    const aCalendar = [...BASE, dispatchVideo];
    const aRow = await prisma.marketingStrategy.update({
      where: { id: wRev.baseId },
      data: { plan: jsonInput(plan(aCalendar)) },
    });
    const videoMedia = [
      {
        pathname: "drive/users/review/clip.mp4",
        fileUrl: "https://example.test/clip.mp4",
        name: "clip.mp4",
        size: 2048,
        mimeType: "video/mp4",
        kind: "video",
      },
    ];
    const mainPost = await prisma.socialPost.create({
      data: {
        projectId: wRev.projectId,
        workspaceId: wRev.workspaceId,
        creatorUserId: wRev.ownerId,
        marketingStrategyId: aRow.id,
        socialConnectionId: igConn.id,
        provider: "instagram",
        status: "PUBLISHING",
        leaseToken: `lease-ig-${randomUUID()}`,
        leaseExpiresAt: new Date(Date.now() + 60_000),
        scheduledAt: new Date(`${dispatchVideo.date}T09:00:00Z`),
        timezone: "UTC",
        text: dispatchVideo.script,
        media: jsonInput(videoMedia),
        planning: jsonInput({ ...dispatchVideo }),
      },
      select: { id: true },
    });
    const copyPost = await prisma.socialPost.create({
      data: {
        projectId: wRev.projectId,
        workspaceId: wRev.workspaceId,
        creatorUserId: wRev.ownerId,
        marketingStrategyId: aRow.id,
        socialConnectionId: ttConn.id,
        provider: "tiktok",
        status: "DRAFT",
        scheduledAt: new Date(`${dispatchVideo.date}T09:00:00Z`),
        timezone: "UTC",
        text: dispatchVideo.script,
        media: jsonInput(videoMedia),
        planning: jsonInput({
          ...dispatchVideo,
          id: "dispatch-copy",
          videoOf: dispatchVideo.id,
        }),
      },
      select: { id: true },
    });
    const bCalendar = aCalendar.map((item) =>
      item.id === "drop" ? { ...item, brief: "Unrelated change." } : item,
    );
    const bRow = await prisma.marketingStrategy.create({
      data: { projectId: wRev.projectId, plan: jsonInput(plan(bCalendar)) },
      select: { id: true },
    });
    expect(
      (
        await applyCmoChange({
          candidateId: bRow.id,
          userId: wRev.ownerId,
          expectedBase: {
            versionId: aRow.id,
            updatedAt: aRow.updatedAt.toISOString(),
          },
        })
      ).applied,
    ).toBe(true);
    expect((await read(copyPost.id)).marketingStrategyId).toBe(bRow.id);
    expect((await read(mainPost.id)).marketingStrategyId).toBe(aRow.id);
    await prisma.socialPost.update({
      where: { id: mainPost.id },
      data: {
        status: "SCHEDULED",
        leaseToken: null,
        leaseExpiresAt: null,
        nextAttemptAt: new Date(`${dispatchVideo.date}T09:10:00Z`),
        lastError: "Provider retry",
      },
    });
    const updatedScript = "The new dispatch script.";
    const bFresh = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: bRow.id },
      select: { updatedAt: true },
    });
    const cRow = await prisma.marketingStrategy.create({
      data: {
        projectId: wRev.projectId,
        plan: jsonInput(
          plan(
            bCalendar.map((item) =>
              item.id === dispatchVideo.id
                ? { ...item, script: updatedScript }
                : item,
            ),
          ),
        ),
      },
      select: { id: true },
    });
    const revOut = await applyCmoChange({
      candidateId: cRow.id,
      userId: wRev.ownerId,
      expectedBase: {
        versionId: bRow.id,
        updatedAt: bFresh.updatedAt.toISOString(),
      },
      ownerAuthorization: {
        ownerMessage: "Update the warehouse dispatch script.",
        verify: (v) => ownerChatAuthorizesCandidate(v, positiveStub as never),
      },
    });
    expect(revOut.applied).toBe(true);
    if (revOut.applied) expect(revOut.refused).toEqual([]);
    const mainAfter = await read(mainPost.id);
    const copyAfter = await read(copyPost.id);
    expect(mainAfter.status).toBe("DRAFT");
    expect(mainAfter.marketingStrategyId).toBe(cRow.id);
    expect((mainAfter.planning as { script?: string } | null)?.script).toBe(
      updatedScript,
    );
    expect(copyAfter.marketingStrategyId).toBe(cRow.id);
    expect((copyAfter.planning as { script?: string } | null)?.script).toBe(
      updatedScript,
    );

    // 2-5. Named-source arithmetic base (rejects $26.10 from stale $29 caption),
    //      verbatim promo copy ($100 + 10% discount at checkout), compatible
    //      "Shipping fee: $5." label, and case-sensitive URL matching + dedupe.
    const runCase = async (
      ownerMessage: string,
      brief: string,
      receipts: Array<{
        web?: boolean;
        target: string;
        text: string;
        clipped?: boolean;
      }>,
      previousAssistantReply?: string,
    ): Promise<boolean> => {
      const wCase = await seed();
      const bot = await prisma.sokoBot.create({
        data: {
          workspaceId: wCase.workspaceId,
          projectId: wCase.projectId,
          versionId: "cmo-v28-apply",
          name: "Cuso",
        },
        select: { id: true },
      });
      const turn = await prisma.sokoBotTurn.create({
        data: {
          workspaceId: wCase.workspaceId,
          sokoBotId: bot.id,
          clientTurnId: `chat:case:${randomUUID()}`,
          source: "CHAT",
          status: "RUNNING",
          versionId: "cmo-v28-apply",
          userMessage: ownerMessage,
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
        },
        select: { id: true },
      });
      for (const rec of receipts) {
        const id = randomUUID();
        await prisma.sokoBotToolCall.create({
          data: {
            turnId: turn.id,
            toolCallId: id,
            capability: rec.web ? "web_fetch" : "read_file",
            inputHash: id,
            status: "COMPLETED",
            input: jsonInput(rec.web ? { url: rec.target } : { fileId: id }),
            result: jsonInput(
              rec.web
                ? {
                    url: rec.target,
                    output: rec.text,
                    truncated: !!rec.clipped,
                  }
                : {
                    id,
                    name: rec.target,
                    text: rec.text,
                    truncated: !!rec.clipped,
                  },
            ),
          },
        });
      }
      const excerpts = await loadTurnSourceExcerpts(turn.id);
      const nextCand = await prisma.marketingStrategy.create({
        data: {
          projectId: wCase.projectId,
          plan: jsonInput(
            plan(
              BASE.map((item) =>
                item.id === "price" ? { ...item, brief } : item,
              ),
            ),
          ),
        },
        select: { id: true },
      });
      const res = await applyCmoChange({
        candidateId: nextCand.id,
        userId: wCase.ownerId,
        expectedBase: {
          versionId: wCase.baseId,
          updatedAt: wCase.baseUpdatedAt,
        },
        ownerAuthorization: {
          ownerMessage,
          ...(previousAssistantReply ? { previousAssistantReply } : {}),
          sourceExcerpts: excerpts.excerpts,
          verify: (v) => ownerChatAuthorizesCandidate(v, positiveStub as never),
        },
      });
      return res.applied;
    };

    expect(
      await runCase(
        "Apply a 10% discount to the wholesale price in tiers.pdf.",
        "Wholesale price: $26.10.",
        [{ target: "tiers.pdf", text: "Wholesale price: $100." }],
      ),
    ).toBe(false);
    expect(
      await runCase(
        "Change the price post to say exactly: Regular price $100, 10% discount at checkout.",
        "Regular price $100, 10% discount at checkout.",
        [],
      ),
    ).toBe(true);
    expect(
      await runCase(
        "Update shipping to the amount in rates.pdf.",
        "Shipping is $5.",
        [{ target: "rates.pdf", text: "Shipping fee: $5." }],
      ),
    ).toBe(true);
    expect(
      await runCase(
        "Use the wholesale price from https://catalog.example/prices?sku=AbC123.",
        "Wholesale price: $71.",
        [
          {
            web: true,
            target: "https://catalog.example/prices?sku=abc123",
            text: "Wholesale price: $71.",
          },
        ],
      ),
    ).toBe(false);
    expect(
      await runCase(
        "Use the wholesale price from https://catalog.example/prices?sku=AbC123.",
        "Wholesale price: $71.",
        [
          {
            web: true,
            target: "https://catalog.example/prices?sku=AbC123",
            text: "Wholesale price: $71.",
            clipped: true,
          },
          {
            web: true,
            target: "https://catalog.example/prices?sku=abc123",
            text: "Wholesale price: $71.",
            clipped: false,
          },
        ],
      ),
    ).toBe(false);
    expect(
      await runCase(
        "Use the wholesale price from https://catalog.example/prices?sku=AbC123.",
        "Wholesale price: $71.",
        [
          {
            web: true,
            target: "https://catalog.example/prices?sku=AbC123",
            text: "Wholesale price: $71.",
          },
        ],
      ),
    ).toBe(true);

    // 6. Named-source arithmetic beats stale chat/owner historical figures,
    //    direct numeric discount directives require the calculated result, and
    //    URL normalization preserves trailing slashes and repeated query order.
    const namedDiscount =
      "Apply a 10% discount to the wholesale price in tiers.pdf.";
    const citedSheet = [
      { target: "tiers.pdf", text: "Wholesale price: $100." },
    ];
    expect(
      await runCase(
        namedDiscount,
        "Wholesale price: $26.10.",
        citedSheet,
        "Last month’s wholesale caption used $29.",
      ),
    ).toBe(false);
    expect(
      await runCase(
        namedDiscount,
        "Wholesale price: $90.",
        citedSheet,
        "Last month’s wholesale caption used $29.",
      ),
    ).toBe(true);
    expect(
      await runCase(
        `Last month we charged $29. ${namedDiscount}`,
        "Wholesale price: $26.10.",
        citedSheet,
      ),
    ).toBe(false);
    expect(
      await runCase(
        "Take 10% off $100 and use the final amount in the post.",
        "Weekend price: $100.",
        [],
      ),
    ).toBe(false);
    expect(
      await runCase(
        "Take 10% off $100 and use the final amount in the post.",
        "Weekend price: $90.",
        [],
      ),
    ).toBe(true);
    expect(
      await runCase(
        "Use the wholesale price from https://catalog.example/prices/.",
        "Wholesale price: $71.",
        [
          {
            web: true,
            target: "https://catalog.example/prices",
            text: "Wholesale price: $71.",
          },
        ],
      ),
    ).toBe(false);
    expect(
      await runCase(
        "Use the wholesale price from https://catalog.example/prices/.",
        "Wholesale price: $71.",
        [
          {
            web: true,
            target: "https://catalog.example/prices/",
            text: "Wholesale price: $71.",
            clipped: true,
          },
          {
            web: true,
            target: "https://catalog.example/prices",
            text: "Wholesale price: $71.",
            clipped: false,
          },
        ],
      ),
    ).toBe(false);
    expect(
      await runCase(
        "Use the wholesale price from https://catalog.example/prices/.",
        "Wholesale price: $71.",
        [
          {
            web: true,
            target: "https://catalog.example/prices/",
            text: "Wholesale price: $71.",
          },
        ],
      ),
    ).toBe(true);
    expect(
      await runCase(
        "Use the wholesale price from https://catalog.example/item?sku=RED&sku=BLUE.",
        "Wholesale price: $71.",
        [
          {
            web: true,
            target: "https://catalog.example/item?sku=BLUE&sku=RED",
            text: "Wholesale price: $71.",
          },
        ],
      ),
    ).toBe(false);
    expect(
      await runCase(
        "Use the wholesale price from https://catalog.example/item?sku=RED&sku=BLUE.",
        "Wholesale price: $71.",
        [
          {
            web: true,
            target: "https://catalog.example/item?sku=RED&sku=BLUE",
            text: "Wholesale price: $71.",
            clipped: true,
          },
          {
            web: true,
            target: "https://catalog.example/item?sku=BLUE&sku=RED",
            text: "Wholesale price: $71.",
            clipped: false,
          },
        ],
      ),
    ).toBe(false);
    expect(
      await runCase(
        "Use the wholesale price from https://catalog.example/item?sku=RED&sku=BLUE.",
        "Wholesale price: $71.",
        [
          {
            web: true,
            target: "https://catalog.example/item?sku=RED&sku=BLUE",
            text: "Wholesale price: $71.",
          },
        ],
      ),
    ).toBe(true);
  });
});
