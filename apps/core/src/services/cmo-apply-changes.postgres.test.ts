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
  recoverStaleCmoApplies,
} from "@/services/cmo-apply-changes.service";
import {
  beginCmoChangeApply,
  CMO_APPLY_STALE_MS,
  cmoApplyLogOf,
  commitCmoChangeApply,
  recordCmoApplyOp,
  runCmoApplyUndoStep,
  setCmoApplyState,
} from "@/services/cmo-change-apply.service";
import { CmoConflictError, findCusoForBot } from "@/services/cmo-cuso.service";
import {
  advanceCmoMedia,
  cmoVisualKey,
} from "@/services/cmo-media-maker.service";
import {
  CMO_PRODUCTION_SNAPSHOT_EVENT,
  cmoWriterPieces,
  readCmoProduction,
} from "@/services/cmo-production.service";
import { saveCmoStrategy } from "@/services/cmo-strategy.service";
import {
  IMAGE_STUDIO_DRIVE_FOLDER,
  ownerDrivePathname,
  studioAssetFileName,
} from "@/services/image-studio-drive.service";
import {
  answerMarketingStrategyQuestion,
  approveMarketingStrategy,
  cmoStrategyStepTurnId,
  listMarketingStrategyPosts,
  parseMarketingPlan,
  planMarketingStrategyPosts,
  readMarketingPlan,
} from "@/services/marketing-strategy.service";
import {
  cancelSocialPost,
  createPlannedSocialPost,
  planSocialPost,
  scheduleSocialPost,
  updateSocialPost,
} from "@/services/social-posts.service";
import { readChat } from "@/services/soko-bot-runtime/chat-rooms";
import { saveCmoRecord } from "@/services/soko-bot-runtime/cmo";
import {
  CMO_CALENDAR_RESPONSE_CAP_BYTES,
  CMO_READ_CAP_BYTES,
  executeCmoRead,
} from "@/services/soko-bot-runtime/cmo-reads";
import {
  cmoStrategyStepAnswer,
  listOutsidePlanUpcomingPosts,
  replayWriteStrategyResult,
} from "@/services/soko-bot-runtime/cmo-strategy-step";
import { executeTool } from "@/services/soko-bot-runtime/execution";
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
      await tx.socialPost.deleteMany({
        where: { workspaceId: { in: ids }, quotedPostId: { not: null } },
      });
      await tx.socialPost.deleteMany({ where: { workspaceId: { in: ids } } });
      await tx.sokoBotTurn.deleteMany({ where: { workspaceId: { in: ids } } });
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

  it("never drops an approved presenter-only edit when production materializes mid-verify, and updates the materialized video on retry (Finding 2)", async () => {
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
    const vidBase: CmoCalendarEntry = {
      ...entry("vid-pres", 4, "x", "Show our checkout speed."),
      format: "talking_video",
      script: "Watch a checkout finish in two seconds.",
      presenter: "Ada",
      voice: "warm",
    };
    const vidNext: CmoCalendarEntry = {
      ...vidBase,
      presenter: "Ben",
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([vidBase])) },
      select: { updatedAt: true },
    });
    const cand1 = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([vidNext])),
      },
      select: { id: true },
    });

    // Part A: Production materializes the old presenter ("Ada") DURING verification.
    // applyCmoChange MUST reject the op-set drift (create -> update) instead of approving silently.
    const raced = await applyCmoChange({
      candidateId: cand1.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: baseRow.updatedAt.toISOString(),
      },
      ownerAuthorization: {
        ownerMessage: "Switch the presenter on our talking video to Ben.",
        verify: async () => {
          await planMarketingStrategyPosts(prisma, {
            version: { id: world.baseId, projectId: world.projectId },
            workspaceId: world.workspaceId,
            entries: [vidBase],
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

    // Give the materialized post a written caption + recorded video media + linked copy.
    const materialized = await prisma.socialPost.findFirstOrThrow({
      where: {
        projectId: world.projectId,
        marketingStrategyId: world.baseId,
        status: { not: "CANCELED" },
        planning: { path: ["id"], equals: "vid-pres" },
      },
      select: { id: true },
    });
    await prisma.socialPost.update({
      where: { id: materialized.id },
      data: {
        text: "Custom written caption kept across presenter change.",
        status: "SCHEDULED",
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        media: jsonInput([
          {
            fileUrl: "https://cdn.example.test/ada-video.mp4",
            mimeType: "video/mp4",
            kind: "video",
            name: "ada-video.mp4",
            pathname: "drive/users/apply/ada-video.mp4",
            size: 1024,
          },
        ]),
      },
    });
    const copy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "linkedin",
        text: "LinkedIn copy caption.",
        status: "SCHEDULED",
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        media: jsonInput([
          {
            fileUrl: "https://cdn.example.test/ada-video.mp4",
            mimeType: "video/mp4",
            kind: "video",
            name: "ada-video.mp4",
            pathname: "drive/users/apply/ada-video.mp4",
            size: 1024,
          },
        ]),
        planning: jsonInput({
          id: "vid-pres@linkedin",
          title: vidBase.title,
          format: "talking_video",
          script: vidBase.script,
          presenter: "Ada",
          voice: "warm",
          videoOf: "vid-pres",
          videoOfTalking: true,
        }),
      },
      select: { id: true },
    });

    // Part B: Next apply against the materialized post replans as update(rewrite: false),
    // updates presenter to Ben, clears old video recording on main + linked copy,
    // preserves the written caption, and approves cleanly!
    const cand2 = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([vidNext])),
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
        ownerMessage: "Switch the presenter on our talking video to Ben.",
        verify: async () => ({ approved: true, costUsd: 0 }),
      },
    });
    expect(retried.applied).toBe(true);
    if (retried.applied) {
      expect(retried.receipts).toHaveLength(1);
      expect(retried.receipts[0]).toContain("Updated the x post");
    }
    const updatedMain = await prisma.socialPost.findUniqueOrThrow({
      where: { id: materialized.id },
      select: { status: true, text: true, media: true, planning: true },
    });
    expect(
      (updatedMain.planning as { presenter?: string } | null)?.presenter,
    ).toBe("Ben");
    expect(updatedMain.text).toBe(
      "Custom written caption kept across presenter change.",
    );
    expect(updatedMain.status).toBe("DRAFT");
    expect(updatedMain.media).toEqual([]);
    const updatedCopy = await prisma.socialPost.findUniqueOrThrow({
      where: { id: copy.id },
      select: { status: true, media: true, planning: true },
    });
    expect(
      (updatedCopy.planning as { presenter?: string } | null)?.presenter,
    ).toBe("Ben");
    expect(updatedCopy.status).toBe("DRAFT");
    expect(updatedCopy.media).toEqual([]);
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
    const cuso = await findCusoForBot(bot.id);
    expect(cuso).not.toBeNull();

    // Capture production read BEFORE owner's 3-day move (day(2) -> day(5)).
    const prodRead = await readCmoProduction(cuso!, {
      connected: new Set(["x"]),
      subscribed: true,
      now: new Date(),
    });
    expect(prodRead.version?.id).toBe(world.baseId);
    const moveRevBefore = prodRead.postRevisions.get(world.posts.move.id);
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
          baseVersionId: prodRead.version!.id,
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

  it("cancels removed alsoOn video copies, creates added ones, and restores both cleanly on rollback (Gap 2)", async () => {
    const world = await seed();
    const liConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "linkedin",
        externalAccountId: `li-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_li",
        composioConnectedAccountId: `ca-li-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `linkedin:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const ytConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        externalAccountId: `yt-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_yt",
        composioConnectedAccountId: `ca-yt-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `youtube:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const videoMedia = [
      {
        pathname: "drive/users/apply/talk.mp4",
        fileUrl: "https://example.test/talk.mp4",
        name: "talk.mp4",
        size: 4096,
        mimeType: "video/mp4",
        kind: "video" as const,
      },
    ];
    const baseVid: CmoCalendarEntry = {
      ...entry("vid-dest", 4, "youtube", "Walkthrough video"),
      format: "talking_video",
      script: "Three reasons teams upgrade.",
      alsoOn: ["linkedin"],
    };
    const nextVid: CmoCalendarEntry = {
      ...baseVid,
      alsoOn: ["instagram"],
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([baseVid])) },
      select: { updatedAt: true },
    });
    const at = new Date(`${day(4)}T09:00:00Z`);
    const mainPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: ytConn.id,
        provider: "youtube",
        text: "Owner YouTube caption.",
        media: jsonInput(videoMedia),
        status: "SCHEDULED",
        scheduledAt: at,
        nextAttemptAt: at,
        scheduledByUserId: world.ownerId,
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "vid-dest",
          title: baseVid.title,
          format: "talking_video",
          brief: baseVid.brief,
          script: baseVid.script,
          alsoOn: ["linkedin"],
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const liCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: liConn.id,
        provider: "linkedin",
        text: "Owner LinkedIn copy caption.",
        media: jsonInput(videoMedia),
        status: "SCHEDULED",
        scheduledAt: at,
        nextAttemptAt: at,
        scheduledByUserId: world.ownerId,
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "vid-dest@linkedin",
          title: baseVid.title,
          format: "talking_video",
          brief: baseVid.brief,
          script: baseVid.script,
          videoOf: "vid-dest",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });

    // 1. Force rollback on commit (by bumping base.updatedAt during planSocialPost):
    // LinkedIn copy MUST return to SCHEDULED and newly created Instagram copy MUST be canceled.
    const rollbackCand = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(plan([nextVid])) },
      select: { id: true },
    });
    const socialPosts = await import("@/services/social-posts.service");
    const realPlan = socialPosts.planSocialPost;
    const planSpy = vi
      .spyOn(socialPosts, "planSocialPost")
      .mockImplementationOnce(async (...args) => {
        const res = await realPlan(...args);
        await prisma.marketingStrategy.update({
          where: { id: world.baseId },
          data: { updatedAt: new Date(Date.now() + 60_000) },
        });
        return res;
      });
    try {
      const rolled = await applyCmoChange({
        candidateId: rollbackCand.id,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: baseRow.updatedAt.toISOString(),
        },
      });
      expect(rolled.applied).toBe(false);
    } finally {
      planSpy.mockRestore();
    }
    const liRestored = await prisma.socialPost.findUniqueOrThrow({
      where: { id: liCopy.id },
      select: { status: true, scheduledAt: true },
    });
    expect(liRestored.status).toBe("SCHEDULED");
    expect(liRestored.scheduledAt?.toISOString()).toBe(at.toISOString());
    const rolledIg = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: rollbackCand.id,
        provider: "instagram",
      },
      select: { status: true },
    });
    expect(rolledIg.every((row) => row.status === "CANCELED")).toBe(true);

    // 2. Clean apply: cancels LinkedIn copy, keeps main scheduled + media, creates Instagram copy.
    const freshBase = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { updatedAt: true },
    });
    const applyCand = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(plan([nextVid])) },
      select: { id: true },
    });
    const applied = await applyCmoChange({
      candidateId: applyCand.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: freshBase.updatedAt.toISOString(),
      },
      ownerAuthorization: {
        ownerMessage:
          "Drop LinkedIn cross-posting for this video and cross-post it to Instagram instead.",
        verify: async () => ({ approved: true, costUsd: 0 }),
      },
    });
    expect(applied.applied).toBe(true);
    if (applied.applied) {
      expect(applied.refused).toEqual([]);
      expect(applied.receipts.length).toBe(3);
    }
    const liAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: liCopy.id },
      select: { status: true },
    });
    expect(liAfter.status).toBe("CANCELED");
    const mainAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: mainPost.id },
      select: { status: true, text: true, media: true, planning: true },
    });
    expect(mainAfter.status).toBe("SCHEDULED");
    expect(mainAfter.text).toBe("Owner YouTube caption.");
    expect(mainAfter.media).toHaveLength(1);
    expect(
      (mainAfter.planning as { alsoOn?: string[] } | null)?.alsoOn,
    ).toEqual(["instagram"]);
    const igCopies = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: applyCand.id,
        provider: "instagram",
        status: { not: "CANCELED" },
      },
      select: { status: true, planning: true },
    });
    expect(igCopies).toHaveLength(1);
    expect(igCopies[0]?.status).toBe("DRAFT");
    expect(igCopies[0]?.planning).toMatchObject({
      id: "vid-dest@instagram",
      videoOf: "vid-dest",
      format: "talking_video",
    });
  });

  it("invalidates stale Short MP4 and unschedules main + copy when hookLine changes, preserving authored captions and rollback (Gap 3)", async () => {
    const world = await seed();
    const ytConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        externalAccountId: `yt-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_yt",
        composioConnectedAccountId: `ca-yt-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `youtube:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const mp4 = [
      {
        pathname: "drive/users/apply/short.mp4",
        fileUrl: "https://example.test/short.mp4",
        name: "short.mp4",
        size: 8192,
        mimeType: "video/mp4",
        kind: "video" as const,
      },
    ];
    const baseShort: CmoCalendarEntry = {
      ...entry("short-1", 4, "youtube", "Fast onboarding Short"),
      format: "short",
      shortFormat: "voiceover",
      hookLine: "Old 3-second hook",
      script: "Watch how teams launch in one click.",
      alsoOn: ["tiktok"],
    };
    const nextShort: CmoCalendarEntry = {
      ...baseShort,
      hookLine: "New 3-second hook",
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([baseShort])) },
      select: { updatedAt: true },
    });
    const at = new Date(`${day(4)}T09:00:00Z`);
    const mainShort = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: ytConn.id,
        provider: "youtube",
        text: "Owner-authored Short caption kept intact.",
        media: jsonInput(mp4),
        status: "SCHEDULED",
        scheduledAt: at,
        nextAttemptAt: at,
        scheduledByUserId: world.ownerId,
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "short-1",
          title: baseShort.title,
          format: "short",
          brief: baseShort.brief,
          shortFormat: "voiceover",
          hookLine: "Old 3-second hook",
          script: baseShort.script,
          alsoOn: ["tiktok"],
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const ttCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "tiktok",
        text: "Owner-authored TikTok caption kept intact.",
        media: jsonInput(mp4),
        status: "SCHEDULED",
        scheduledAt: at,
        nextAttemptAt: at,
        scheduledByUserId: world.ownerId,
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "short-1@tiktok",
          title: baseShort.title,
          format: "video",
          brief: baseShort.brief,
          shortFormat: "voiceover",
          hookLine: "Old 3-second hook",
          script: baseShort.script,
          videoOf: "short-1",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });

    // 1. Rollback check: stale hookLine + MP4 + SCHEDULED restore on both posts.
    const rollbackCand = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(plan([nextShort])) },
      select: { id: true },
    });
    const socialPosts = await import("@/services/social-posts.service");
    const realPlan = socialPosts.planSocialPost;
    const spy = vi
      .spyOn(socialPosts, "planSocialPost")
      .mockImplementationOnce(async (...args) => {
        const res = await realPlan(...args);
        await prisma.marketingStrategy.update({
          where: { id: world.baseId },
          data: { updatedAt: new Date(Date.now() + 60_000) },
        });
        return res;
      });
    try {
      const rolled = await applyCmoChange({
        candidateId: rollbackCand.id,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: baseRow.updatedAt.toISOString(),
        },
      });
      expect(rolled.applied).toBe(false);
    } finally {
      spy.mockRestore();
    }
    const restoredMain = await prisma.socialPost.findUniqueOrThrow({
      where: { id: mainShort.id },
      select: { status: true, media: true, planning: true },
    });
    expect(restoredMain.status).toBe("SCHEDULED");
    expect(restoredMain.media).toHaveLength(1);
    expect(
      (restoredMain.planning as { hookLine?: string } | null)?.hookLine,
    ).toBe("Old 3-second hook");
    const restoredCopy = await prisma.socialPost.findUniqueOrThrow({
      where: { id: ttCopy.id },
      select: { status: true, media: true, planning: true },
    });
    expect(restoredCopy.status).toBe("SCHEDULED");
    expect(restoredCopy.media).toHaveLength(1);
    expect(
      (restoredCopy.planning as { hookLine?: string } | null)?.hookLine,
    ).toBe("Old 3-second hook");

    // 2. Clean apply: updates hookLine, clears MP4, unschedules for render, preserves authored captions.
    const freshBase = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { updatedAt: true },
    });
    const cand = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(plan([nextShort])) },
      select: { id: true },
    });
    const applied = await applyCmoChange({
      candidateId: cand.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: freshBase.updatedAt.toISOString(),
      },
    });
    expect(applied.applied).toBe(true);
    const afterMain = await prisma.socialPost.findUniqueOrThrow({
      where: { id: mainShort.id },
      select: { status: true, text: true, media: true, planning: true },
    });
    expect(afterMain.status).toBe("DRAFT");
    expect(afterMain.media).toEqual([]);
    expect(afterMain.text).toBe("Owner-authored Short caption kept intact.");
    expect(afterMain.planning).toMatchObject({
      hookLine: "New 3-second hook",
      textAuthored: true,
    });
    const afterCopy = await prisma.socialPost.findUniqueOrThrow({
      where: { id: ttCopy.id },
      select: { status: true, text: true, media: true, planning: true },
    });
    expect(afterCopy.status).toBe("DRAFT");
    expect(afterCopy.media).toEqual([]);
    expect(afterCopy.text).toBe("Owner-authored TikTok caption kept intact.");
    expect(afterCopy.planning).toMatchObject({
      hookLine: "New 3-second hook",
      textAuthored: true,
    });
  });

  it("clears removed presenter from both main post and videoOf copy while keeping Core tracking fields (Gap 4)", async () => {
    const world = await seed();
    const mp4 = [
      {
        pathname: "drive/users/apply/presenter.mp4",
        fileUrl: "https://example.test/presenter.mp4",
        name: "presenter.mp4",
        size: 4096,
        mimeType: "video/mp4",
        kind: "video" as const,
      },
    ];
    const baseTalk: CmoCalendarEntry = {
      ...entry("talk-clear", 4, "youtube", "Founder update"),
      format: "talking_video",
      script: "Here is what shipped this sprint.",
      presenter: "Ada",
      voice: "Nova",
      alsoOn: ["linkedin"],
    };
    const { presenter: _removedPresenter, ...nextTalk } = baseTalk;
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([baseTalk])) },
      select: { updatedAt: true },
    });
    const at = new Date(`${day(4)}T09:00:00Z`);
    const mainTalk = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "youtube",
        text: "Authored founder video caption.",
        media: jsonInput(mp4),
        status: "SCHEDULED",
        scheduledAt: at,
        nextAttemptAt: at,
        scheduledByUserId: world.ownerId,
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "talk-clear",
          title: baseTalk.title,
          format: "talking_video",
          brief: baseTalk.brief,
          script: baseTalk.script,
          presenter: "Ada",
          voice: "Nova",
          alsoOn: ["linkedin"],
          applyCreateOpId: "keep-create-op",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const liCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "linkedin",
        text: "Authored LinkedIn video caption.",
        media: jsonInput(mp4),
        status: "SCHEDULED",
        scheduledAt: at,
        nextAttemptAt: at,
        scheduledByUserId: world.ownerId,
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "talk-clear@linkedin",
          title: baseTalk.title,
          format: "talking_video",
          brief: baseTalk.brief,
          script: baseTalk.script,
          presenter: "Ada",
          voice: "Nova",
          videoOf: "talk-clear",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });

    // 1. Rollback check: clearing presenter then failing commit restores presenter + MP4 + SCHEDULED on both.
    const rollbackCand = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(plan([nextTalk])) },
      select: { id: true },
    });
    const socialPosts = await import("@/services/social-posts.service");
    const realPlan = socialPosts.planSocialPost;
    const spy = vi
      .spyOn(socialPosts, "planSocialPost")
      .mockImplementationOnce(async (...args) => {
        const res = await realPlan(...args);
        await prisma.marketingStrategy.update({
          where: { id: world.baseId },
          data: { updatedAt: new Date(Date.now() + 60_000) },
        });
        return res;
      });
    try {
      const rolled = await applyCmoChange({
        candidateId: rollbackCand.id,
        userId: world.ownerId,
        expectedBase: {
          versionId: world.baseId,
          updatedAt: baseRow.updatedAt.toISOString(),
        },
      });
      expect(rolled.applied).toBe(false);
    } finally {
      spy.mockRestore();
    }
    const restoredMain = await prisma.socialPost.findUniqueOrThrow({
      where: { id: mainTalk.id },
      select: { status: true, media: true, planning: true },
    });
    expect(restoredMain.status).toBe("SCHEDULED");
    expect(restoredMain.media).toHaveLength(1);
    expect(
      (restoredMain.planning as { presenter?: string } | null)?.presenter,
    ).toBe("Ada");
    const restoredCopy = await prisma.socialPost.findUniqueOrThrow({
      where: { id: liCopy.id },
      select: { status: true, media: true, planning: true },
    });
    expect(restoredCopy.status).toBe("SCHEDULED");
    expect(restoredCopy.media).toHaveLength(1);
    expect(
      (restoredCopy.planning as { presenter?: string } | null)?.presenter,
    ).toBe("Ada");

    // 2. Clean apply: presenter is removed on both main post and copy while tracking fields stay.
    const freshBase = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { updatedAt: true },
    });
    const cand = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(plan([nextTalk])) },
      select: { id: true },
    });
    const applied = await applyCmoChange({
      candidateId: cand.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: freshBase.updatedAt.toISOString(),
      },
    });
    expect(applied.applied).toBe(true);

    const afterMain = await prisma.socialPost.findUniqueOrThrow({
      where: { id: mainTalk.id },
      select: { status: true, text: true, media: true, planning: true },
    });
    const mainPlan = afterMain.planning as Record<string, unknown>;
    expect("presenter" in mainPlan).toBe(false);
    expect(mainPlan.voice).toBe("Nova");
    expect(mainPlan.applyCreateOpId).toBe("keep-create-op");
    expect(mainPlan.textAuthored).toBe(true);
    expect(afterMain.status).toBe("DRAFT");
    expect(afterMain.media).toEqual([]);
    expect(afterMain.text).toBe("Authored founder video caption.");

    const afterCopy = await prisma.socialPost.findUniqueOrThrow({
      where: { id: liCopy.id },
      select: { status: true, text: true, media: true, planning: true },
    });
    const copyPlan = afterCopy.planning as Record<string, unknown>;
    expect("presenter" in copyPlan).toBe(false);
    expect(copyPlan.voice).toBe("Nova");
    expect(copyPlan.videoOf).toBe("talk-clear");
    expect(copyPlan.textAuthored).toBe(true);
    expect(afterCopy.status).toBe("DRAFT");
    expect(afterCopy.media).toEqual([]);
    expect(afterCopy.text).toBe("Authored LinkedIn video caption.");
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
    expect(loaded.truncated).toBe(true);

    // Passing the loaded result into applyCmoChange MUST fail closed without auto-applying.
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
      },
    });
    expect(outcome).toMatchObject({
      applied: false,
      reason: expect.stringContaining("referenced source material"),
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

  it("cancels an unsent LinkedIn copy when its parent video is already PUBLISHED while leaving the published parent untouched (Finding 3)", async () => {
    const world = await seed();
    const liConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "linkedin",
        externalAccountId: `li-pub-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_li_pub",
        composioConnectedAccountId: `ca-li-pub-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `linkedin:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const ytConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        externalAccountId: `yt-pub-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_yt_pub",
        composioConnectedAccountId: `ca-yt-pub-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `youtube:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const baseVid: CmoCalendarEntry = {
      id: "vid-pub-parent",
      date: day(2),
      time: "09:00",
      channel: "youtube",
      format: "talking_video",
      title: "Published walkthrough",
      brief: "Walkthrough brief",
      script: "Published walkthrough script.",
      alsoOn: ["linkedin"],
      status: "draft",
    };
    const nextVid: CmoCalendarEntry = {
      ...baseVid,
      alsoOn: undefined,
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([baseVid])) },
    });
    const publishedParent = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: ytConn.id,
        provider: "youtube",
        text: "Published YouTube video.",
        status: "PUBLISHED",
        publishedAt: new Date(Date.now() - 3_600_000),
        publishedExternalId: "yt-ext-1",
        scheduledAt: new Date(`${day(2)}T09:00:00Z`),
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "vid-pub-parent",
          title: "Published walkthrough",
          format: "talking_video",
          script: "Published walkthrough script.",
          alsoOn: ["linkedin"],
        }),
      },
      select: { id: true, revision: true },
    });
    const liCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: liConn.id,
        provider: "linkedin",
        text: "Upcoming LinkedIn copy.",
        status: "SCHEDULED",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        scheduledByUserId: world.ownerId,
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "vid-pub-parent@linkedin",
          videoOf: "vid-pub-parent",
          title: "Published walkthrough",
          format: "talking_video",
          script: "Published walkthrough script.",
        }),
      },
      select: { id: true },
    });

    const baseRow = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { updatedAt: true },
    });
    const cand = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(plan([nextVid])) },
      select: { id: true },
    });
    const outcome = await applyCmoChange({
      candidateId: cand.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: baseRow.updatedAt.toISOString(),
      },
      ownerAuthorization: {
        ownerMessage:
          "Remove the LinkedIn cross-post for the walkthrough video.",
        verify: async () => ({ approved: true, costUsd: 0 }),
      },
    });
    expect(outcome.applied).toBe(true);
    if (outcome.applied) {
      expect(outcome.refused).toEqual([]);
      expect(outcome.receipts).toHaveLength(1);
    }
    const [parentAfter, copyAfter] = await Promise.all([
      prisma.socialPost.findUniqueOrThrow({
        where: { id: publishedParent.id },
        select: { status: true, revision: true },
      }),
      prisma.socialPost.findUniqueOrThrow({
        where: { id: liCopy.id },
        select: { status: true },
      }),
    ]);
    expect(parentAfter.status).toBe("PUBLISHED");
    expect(parentAfter.revision).toBe(publishedParent.revision);
    expect(copyAfter.status).toBe("CANCELED");
  });

  it("preserves production-supplied presenter, voice, MP4, and SCHEDULED status on parent when only alsoOn changes (Finding 4)", async () => {
    const world = await seed();
    const liConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "linkedin",
        externalAccountId: `li-delta-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_li_delta",
        composioConnectedAccountId: `ca-li-delta-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `linkedin:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const ytConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        externalAccountId: `yt-delta-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_yt_delta",
        composioConnectedAccountId: `ca-yt-delta-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `youtube:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const videoMedia = [
      {
        pathname: "drive/users/apply/delta.mp4",
        fileUrl: "https://example.test/delta.mp4",
        name: "delta.mp4",
        size: 2048,
        mimeType: "video/mp4",
        kind: "video" as const,
      },
    ];
    // Neither strategy specifies presenter or voice — production filled both on Social.
    const baseVid: CmoCalendarEntry = {
      id: "vid-delta",
      date: day(3),
      time: "10:00",
      channel: "youtube",
      format: "talking_video",
      title: "Delta video",
      brief: "Delta brief",
      script: "Delta talking script.",
      alsoOn: ["linkedin"],
      status: "draft",
    };
    const nextVid: CmoCalendarEntry = {
      ...baseVid,
      alsoOn: undefined,
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([baseVid])) },
    });
    const at = new Date(`${day(3)}T10:00:00Z`);
    const parentPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: ytConn.id,
        provider: "youtube",
        text: "Finished YouTube caption.",
        media: jsonInput(videoMedia),
        status: "SCHEDULED",
        scheduledAt: at,
        scheduledByUserId: world.ownerId,
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "vid-delta",
          title: "Delta video",
          brief: "Delta brief",
          format: "talking_video",
          script: "Delta talking script.",
          presenter: "maya",
          voice: "Aria",
          alsoOn: ["linkedin"],
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const liCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: liConn.id,
        provider: "linkedin",
        text: "Finished LinkedIn caption.",
        media: jsonInput(videoMedia),
        status: "SCHEDULED",
        scheduledAt: at,
        scheduledByUserId: world.ownerId,
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "vid-delta@linkedin",
          videoOf: "vid-delta",
          title: "Delta video",
          format: "talking_video",
          script: "Delta talking script.",
          presenter: "maya",
          voice: "Aria",
        }),
      },
      select: { id: true },
    });

    const baseRow = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { updatedAt: true },
    });
    const cand = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(plan([nextVid])) },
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

    const [parentAfter, copyAfter] = await Promise.all([
      prisma.socialPost.findUniqueOrThrow({
        where: { id: parentPost.id },
        select: { status: true, media: true, text: true, planning: true },
      }),
      prisma.socialPost.findUniqueOrThrow({
        where: { id: liCopy.id },
        select: { status: true },
      }),
    ]);
    expect(copyAfter.status).toBe("CANCELED");
    expect(parentAfter.status).toBe("SCHEDULED");
    expect(parentAfter.media).toEqual(videoMedia);
    expect(parentAfter.text).toBe("Finished YouTube caption.");
    expect(parentAfter.planning).toMatchObject({
      presenter: "maya",
      voice: "Aria",
      textAuthored: true,
    });
    expect(
      (parentAfter.planning as { alsoOn?: unknown } | null)?.alsoOn,
    ).toBeUndefined();
  });

  it("preserves a retained LinkedIn copy's bound account and authored caption during a video source-network swap (Finding 6)", async () => {
    const world = await seed();
    const ytConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        externalAccountId: `yt-sw-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_yt_sw",
        composioConnectedAccountId: `ca-yt-sw-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `youtube:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(Date.now() - 20_000),
      },
      select: { id: true },
    });
    const igConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "instagram",
        externalAccountId: `ig-sw-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_ig_sw",
        composioConnectedAccountId: `ca-ig-sw-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `instagram:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(Date.now() - 15_000),
      },
      select: { id: true },
    });
    // Two active LinkedIn accounts: older account created first, newer account bound to the copy.
    await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "linkedin",
        externalAccountId: `li-old-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_li_older",
        composioConnectedAccountId: `ca-li-old-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `linkedin:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(Date.now() - 10_000),
        createdAt: new Date(Date.now() - 10_000),
      },
    });
    const liConnNewer = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "linkedin",
        externalAccountId: `li-new-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_li_newer",
        composioConnectedAccountId: `ca-li-new-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `linkedin:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(Date.now() - 5_000),
        createdAt: new Date(Date.now() - 5_000),
      },
      select: { id: true },
    });

    const baseVid: CmoCalendarEntry = {
      id: "vid-swap",
      date: day(4),
      time: "11:00",
      channel: "youtube",
      format: "talking_video",
      title: "Walkthrough video",
      brief: "Walkthrough video",
      script: "Walkthrough video script.",
      alsoOn: ["linkedin"],
      status: "draft",
    };
    const nextVid: CmoCalendarEntry = {
      ...baseVid,
      channel: "instagram",
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([baseVid])) },
    });
    const at = new Date(`${day(4)}T11:00:00Z`);
    const ytPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: ytConn.id,
        provider: "youtube",
        text: "YouTube walkthrough caption.",
        status: "DRAFT",
        scheduledAt: at,
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "vid-swap",
          title: "Walkthrough video",
          brief: "Walkthrough video",
          format: "talking_video",
          script: "Walkthrough video script.",
          alsoOn: ["linkedin"],
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const liCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: liConnNewer.id,
        provider: "linkedin",
        text: "Handcrafted LinkedIn walkthrough.",
        status: "DRAFT",
        scheduledAt: at,
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "vid-swap@linkedin",
          videoOf: "vid-swap",
          title: "Walkthrough video",
          brief: "Walkthrough video",
          format: "talking_video",
          script: "Walkthrough video script.",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });

    const baseRow = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: world.baseId },
      select: { updatedAt: true },
    });
    const cand = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(plan([nextVid])) },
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

    const [ytAfter, liAfter, igPosts] = await Promise.all([
      prisma.socialPost.findUniqueOrThrow({
        where: { id: ytPost.id },
        select: { status: true },
      }),
      prisma.socialPost.findUniqueOrThrow({
        where: { id: liCopy.id },
        select: {
          status: true,
          socialConnectionId: true,
          text: true,
          marketingStrategyId: true,
        },
      }),
      prisma.socialPost.findMany({
        where: {
          marketingStrategyId: cand.id,
          provider: "instagram",
          status: { not: "CANCELED" },
        },
        select: { socialConnectionId: true },
      }),
    ]);
    expect(ytAfter.status).toBe("CANCELED");
    expect(igPosts).toHaveLength(1);
    expect(igPosts[0]?.socialConnectionId).toBe(igConn.id);
    // Retained LinkedIn copy was NEVER canceled/recreated: keeps newer account + authored copy!
    expect(liAfter.status).toBe("DRAFT");
    expect(liAfter.marketingStrategyId).toBe(cand.id);
    expect(liAfter.socialConnectionId).toBe(liConnNewer.id);
    expect(liAfter.text).toBe("Handcrafted LinkedIn walkthrough.");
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
      expect(loaded.truncated).toBe(expectedTruncated);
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
      .mockResolvedValue({ problems: [], costUsd: 0 });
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

  it("preserves published source video identity across approvals when removing and restoring a LinkedIn cross-post (79db44eeb1 #2)", async () => {
    const world = await seed();
    const ytConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        externalAccountId: `yt-r2-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_yt_r2",
        composioConnectedAccountId: `ca-yt-r2-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `youtube:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const liConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "linkedin",
        externalAccountId: `li-r2-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_li_r2",
        composioConnectedAccountId: `ca-li-r2-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `linkedin:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const tvV1: CmoCalendarEntry = {
      ...entry("tv-restore", 4, "youtube", "Product walkthrough"),
      format: "talking_video",
      script: "Show the setup in 30 seconds.",
      presenter: "maya",
      voice: "Sarah",
      alsoOn: ["linkedin"],
    };
    const baseV1 = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([tvV1])) },
      select: { id: true, updatedAt: true },
    });
    const ytPublished = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: baseV1.id,
        socialConnectionId: ytConn.id,
        provider: "youtube",
        text: "Published YouTube walkthrough.",
        status: "PUBLISHED",
        publishedAt: new Date(),
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "tv-restore",
          title: tvV1.title,
          format: "talking_video",
          script: tvV1.script,
          presenter: "maya",
          voice: "Sarah",
          alsoOn: ["linkedin"],
        }),
      },
      select: { id: true },
    });
    const liCopyV1 = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: baseV1.id,
        socialConnectionId: liConn.id,
        provider: "linkedin",
        text: "Upcoming LinkedIn copy.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "tv-restore@linkedin",
          videoOf: "tv-restore",
          title: tvV1.title,
          format: "talking_video",
          script: tvV1.script,
          presenter: "maya",
          voice: "Sarah",
        }),
      },
      select: { id: true },
    });

    // Approval 1: remove the unsent LinkedIn copy while YouTube is already PUBLISHED.
    const tvV2: CmoCalendarEntry = { ...tvV1, alsoOn: undefined };
    const candV2 = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(plan([tvV2])) },
      select: { id: true },
    });
    const res1 = await applyCmoChange({
      candidateId: candV2.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: baseV1.id,
        updatedAt: baseV1.updatedAt.toISOString(),
      },
    });
    expect(res1.applied).toBe(true);
    const [liAfter1, baseV2] = await Promise.all([
      prisma.socialPost.findUniqueOrThrow({
        where: { id: liCopyV1.id },
        select: { status: true },
      }),
      prisma.marketingStrategy.findUniqueOrThrow({
        where: { id: candV2.id },
        select: { id: true, updatedAt: true },
      }),
    ]);
    expect(liAfter1.status).toBe("CANCELED");

    // Approval 2: restore ONLY LinkedIn on v3 (even if v3's static calendar entry
    // says status: "idea"). Core MUST NOT create a second YouTube draft!
    const candV3 = await prisma.marketingStrategy.create({
      data: { projectId: world.projectId, plan: jsonInput(plan([tvV1])) },
      select: { id: true },
    });
    const res2 = await applyCmoChange({
      candidateId: candV3.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: baseV2.id,
        updatedAt: baseV2.updatedAt.toISOString(),
      },
    });
    expect(res2.applied).toBe(true);

    const [ytPosts, liActivePosts] = await Promise.all([
      prisma.socialPost.findMany({
        where: { projectId: world.projectId, provider: "youtube" },
        select: { id: true, status: true, marketingStrategyId: true },
      }),
      prisma.socialPost.findMany({
        where: {
          projectId: world.projectId,
          provider: "linkedin",
          id: { not: world.posts.drop.id },
          status: { not: "CANCELED" },
        },
        select: {
          id: true,
          status: true,
          marketingStrategyId: true,
          planning: true,
        },
      }),
    ]);
    expect(ytPosts).toHaveLength(1);
    expect(ytPosts[0]).toMatchObject({
      id: ytPublished.id,
      status: "PUBLISHED",
      marketingStrategyId: baseV1.id,
    });
    expect(liActivePosts).toHaveLength(1);
    expect(liActivePosts[0]).toMatchObject({
      status: "DRAFT",
      marketingStrategyId: candV3.id,
      planning: expect.objectContaining({
        id: "tv-restore@linkedin",
        videoOf: "tv-restore",
      }),
    });
  });

  it("updates script and invalidates stale recording on a retained SCHEDULED cross-post when its parent is already PUBLISHED (79db44eeb1 #3)", async () => {
    const world = await seed();
    const ytConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        externalAccountId: `yt-r3-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_yt_r3",
        composioConnectedAccountId: `ca-yt-r3-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `youtube:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const liConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "linkedin",
        externalAccountId: `li-r3-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_li_r3",
        composioConnectedAccountId: `ca-li-r3-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `linkedin:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const oldScript = "Old pricing script: starts at $29/month.";
    const newScript = "New pricing script: starts at $19/month.";
    const tvBase: CmoCalendarEntry = {
      ...entry("tv-pub-edit", 4, "youtube", "Pricing video"),
      format: "talking_video",
      script: oldScript,
      presenter: "maya",
      voice: "Sarah",
      alsoOn: ["linkedin"],
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([tvBase])) },
      select: { updatedAt: true },
    });
    const staleMp4 = [
      {
        fileUrl: "https://example.test/old-script.mp4",
        kind: "video",
        mimeType: "video/mp4",
        name: "old-script.mp4",
        pathname: "drive/users/apply/old-script.mp4",
        size: 4096,
      },
    ];
    const ytPublished = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: ytConn.id,
        provider: "youtube",
        text: "Published YouTube video.",
        status: "PUBLISHED",
        publishedAt: new Date(),
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        media: jsonInput(staleMp4),
        planning: jsonInput({
          id: "tv-pub-edit",
          title: tvBase.title,
          format: "talking_video",
          script: oldScript,
          presenter: "maya",
          voice: "Sarah",
          alsoOn: ["linkedin"],
        }),
      },
      select: { id: true },
    });
    const liScheduled = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: liConn.id,
        provider: "linkedin",
        text: "Old LinkedIn caption for $29.",
        status: "SCHEDULED",
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        nextAttemptAt: new Date(`${day(4)}T09:00:00Z`),
        scheduledByUserId: world.ownerId,
        timezone: "UTC",
        creatorUserId: world.ownerId,
        media: jsonInput(staleMp4),
        planning: jsonInput({
          id: "tv-pub-edit@linkedin",
          videoOf: "tv-pub-edit",
          title: tvBase.title,
          format: "talking_video",
          script: oldScript,
          presenter: "maya",
          voice: "Sarah",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const cand = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([{ ...tvBase, script: newScript }])),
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

    const [ytAfter, liAfter] = await Promise.all([
      prisma.socialPost.findUniqueOrThrow({
        where: { id: ytPublished.id },
        select: { status: true, media: true },
      }),
      prisma.socialPost.findUniqueOrThrow({
        where: { id: liScheduled.id },
        select: {
          status: true,
          media: true,
          scheduledByUserId: true,
          nextAttemptAt: true,
          marketingStrategyId: true,
          planning: true,
        },
      }),
    ]);
    expect(ytAfter.status).toBe("PUBLISHED");
    expect(ytAfter.media).toEqual(staleMp4);
    expect(liAfter.status).toBe("DRAFT");
    expect(liAfter.media).toEqual([]);
    expect(liAfter.scheduledByUserId).toBeNull();
    expect(liAfter.nextAttemptAt).toBeNull();
    expect(liAfter.marketingStrategyId).toBe(cand.id);
    expect(liAfter.planning).toMatchObject({
      id: "tv-pub-edit@linkedin",
      videoOf: "tv-pub-edit",
      script: newScript,
    });
  });

  it("carries a promoted cross-post copy's bound Social connection and authored caption into the primary replacement (79db44eeb1 #4)", async () => {
    const world = await seed();
    const ytConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        externalAccountId: `yt-r4-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_yt_r4",
        composioConnectedAccountId: `ca-yt-r4-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `youtube:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const liConnOlder = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "linkedin",
        externalAccountId: `li-old-r4-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_li_old",
        composioConnectedAccountId: `ca-li-old-r4-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `linkedin:old:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date("2026-01-01T00:00:00Z"),
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
      select: { id: true },
    });
    const liConnNewer = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "linkedin",
        externalAccountId: `li-new-r4-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_li_new",
        composioConnectedAccountId: `ca-li-new-r4-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `linkedin:new:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date("2026-06-01T00:00:00Z"),
        createdAt: new Date("2026-06-01T00:00:00Z"),
      },
      select: { id: true },
    });
    const tvBase: CmoCalendarEntry = {
      ...entry("tv-promote", 4, "youtube", "Walkthrough video"),
      format: "talking_video",
      script: "Here is how teams ship faster.",
      presenter: "maya",
      voice: "Sarah",
      alsoOn: ["linkedin"],
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([tvBase])) },
      select: { updatedAt: true },
    });
    const ytParent = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: ytConn.id,
        provider: "youtube",
        text: "YouTube walkthrough caption.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "tv-promote",
          title: tvBase.title,
          format: "talking_video",
          script: tvBase.script,
          presenter: "maya",
          voice: "Sarah",
          alsoOn: ["linkedin"],
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const liCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: liConnNewer.id,
        provider: "linkedin",
        text: "Handcrafted LinkedIn walkthrough.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "tv-promote@linkedin",
          videoOf: "tv-promote",
          title: tvBase.title,
          format: "talking_video",
          script: tvBase.script,
          presenter: "maya",
          voice: "Sarah",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    // Promote existing LinkedIn copy to primary (drop YouTube).
    const cand = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([{ ...tvBase, channel: "linkedin", alsoOn: undefined }]),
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

    const [ytAfter, liCopyAfter, liActive] = await Promise.all([
      prisma.socialPost.findUniqueOrThrow({
        where: { id: ytParent.id },
        select: { status: true },
      }),
      prisma.socialPost.findUniqueOrThrow({
        where: { id: liCopy.id },
        select: { status: true },
      }),
      prisma.socialPost.findMany({
        where: {
          projectId: world.projectId,
          provider: "linkedin",
          id: { not: world.posts.drop.id },
          status: { not: "CANCELED" },
        },
        select: {
          id: true,
          socialConnectionId: true,
          text: true,
          marketingStrategyId: true,
          planning: true,
        },
      }),
    ]);
    expect(ytAfter.status).toBe("CANCELED");
    expect(liCopyAfter.status).toBe("DRAFT");
    expect(liActive).toHaveLength(1);
    expect(liActive[0]?.id).toBe(liCopy.id);
    expect(liActive[0]?.socialConnectionId).toBe(liConnNewer.id);
    expect(liActive[0]?.socialConnectionId).not.toBe(liConnOlder.id);
    expect(liActive[0]?.text).toBe("Handcrafted LinkedIn walkthrough.");
    expect(liActive[0]?.marketingStrategyId).toBe(cand.id);
    expect(liActive[0]?.planning).toMatchObject({
      id: "tv-promote",
      textAuthored: true,
    });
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
      .mockResolvedValue({ problems: [], costUsd: 0 });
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

  it("does not stamp PUBLISHING posts as published on approval and preserves live FAILED, retried SCHEDULED, and confirmed PUBLISHED states across approvals", async () => {
    const world = await seed();
    const ytConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        externalAccountId: `yt-pub-inflight-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_yt_inflight",
        composioConnectedAccountId: `ca-yt-inflight-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `youtube:inflight:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const ytEntry: CmoCalendarEntry = {
      ...entry("yt-inflight", 4, "youtube", "In-flight YouTube video"),
      format: "talking_video",
      script: "Live walkthrough of the release pipeline.",
      presenter: "maya",
      voice: "Sarah",
      status: "scheduled",
    };
    const otherEntry = entry("x-other", 5, "x", "Other post");
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([ytEntry, otherEntry])) },
      select: { updatedAt: true },
    });
    const ytPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: ytConn.id,
        provider: "youtube",
        text: "YouTube in-flight caption.",
        status: "PUBLISHING",
        leaseToken: randomUUID(),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "yt-inflight",
          title: ytEntry.title,
          format: "talking_video",
          script: ytEntry.script,
          presenter: "maya",
          voice: "Sarah",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });

    // Approve v2 while ytPost is PUBLISHING.
    const cand2 = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([ytEntry, { ...otherEntry, title: "Updated other post" }]),
        ),
      },
      select: { id: true },
    });
    const out2 = await applyCmoChange({
      candidateId: cand2.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: baseRow.updatedAt.toISOString(),
      },
    });
    expect(out2.applied).toBe(true);

    // v2 stored plan MUST NOT be stamped "published", and ytPost moved to v2.
    const [v2Row, ytOnV2] = await Promise.all([
      prisma.marketingStrategy.findUniqueOrThrow({ where: { id: cand2.id } }),
      prisma.socialPost.findUniqueOrThrow({
        where: { id: ytPost.id },
        select: { marketingStrategyId: true, status: true, leaseToken: true },
      }),
    ]);
    expect(
      parseMarketingPlan(v2Row.plan)?.calendar.find(
        (item) => item.id === "yt-inflight",
      )?.status,
    ).not.toBe("published");
    expect(ytOnV2.marketingStrategyId).toBe(cand2.id);
    expect(ytOnV2.status).toBe("PUBLISHING");
    expect(ytOnV2.leaseToken).not.toBeNull();

    // Case A: delivery settles as FAILED -> readMarketingPlan(v2) reports draft + notSent (never published).
    await prisma.socialPost.update({
      where: { id: ytPost.id },
      data: {
        status: "FAILED",
        leaseToken: null,
        leaseExpiresAt: null,
        lastError: "YouTube upload rejected",
      },
    });
    const failedPlan = await readMarketingPlan(v2Row);
    const failedEntry = failedPlan?.calendar.find(
      (item) => item.socialPostId === ytPost.id,
    );
    expect(failedEntry?.status).toBe("draft");
    expect(failedEntry?.notSent).toBeTruthy();

    // Case B: delivery retries as SCHEDULED -> readMarketingPlan(v2) reports scheduled (never published).
    await prisma.socialPost.update({
      where: { id: ytPost.id },
      data: {
        status: "SCHEDULED",
        lastError: null,
      },
    });
    const retriedPlan = await readMarketingPlan(v2Row);
    const retriedEntry = retriedPlan?.calendar.find(
      (item) => item.socialPostId === ytPost.id,
    );
    expect(retriedEntry?.status).toBe("scheduled");

    // Case C: delivery confirms PUBLISHED -> readMarketingPlan(v2) reports published,
    // and subsequent v2 -> v3 stamps published on v3 while keeping ytPost on v2.
    await prisma.socialPost.update({
      where: { id: ytPost.id },
      data: {
        status: "PUBLISHED",
        publishedAt: new Date(),
        publishedExternalId: "yt-ext-1",
      },
    });
    const publishedPlan = await readMarketingPlan(v2Row);
    expect(
      publishedPlan?.calendar.find((item) => item.socialPostId === ytPost.id)
        ?.status,
    ).toBe("published");

    const cand3 = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([ytEntry, { ...otherEntry, title: "Updated other post v3" }]),
        ),
      },
      select: { id: true },
    });
    const out3 = await applyCmoChange({
      candidateId: cand3.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: cand2.id,
        updatedAt: v2Row.updatedAt.toISOString(),
      },
    });
    expect(out3.applied).toBe(true);
    const [v3Row, ytAfterV3, allYtPosts] = await Promise.all([
      prisma.marketingStrategy.findUniqueOrThrow({ where: { id: cand3.id } }),
      prisma.socialPost.findUniqueOrThrow({
        where: { id: ytPost.id },
        select: { marketingStrategyId: true, status: true },
      }),
      prisma.socialPost.findMany({
        where: {
          projectId: world.projectId,
          provider: "youtube",
          status: { not: "CANCELED" },
        },
        select: { id: true },
      }),
    ]);
    expect(
      parseMarketingPlan(v3Row.plan)?.calendar.find(
        (item) => item.id === "yt-inflight",
      )?.status,
    ).toBe("published");
    expect(ytAfterV3.marketingStrategyId).toBe(cand2.id);
    expect(allYtPosts.map((row) => row.id)).toEqual([ytPost.id]);
  });

  it("promotes the matching Instagram Reel copy (account and caption) instead of an earlier Instagram feed video copy", async () => {
    const world = await seed();
    const ttConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "tiktok",
        externalAccountId: `tt-shapes-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_tt",
        composioConnectedAccountId: `ca-tt-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `tiktok:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const igFeedConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "instagram",
        externalAccountId: `ig-feed-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_ig_feed",
        composioConnectedAccountId: `ca-ig-feed-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `instagram:feed:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date("2026-01-01T00:00:00Z"),
        createdAt: new Date("2026-01-01T00:00:00Z"),
      },
      select: { id: true },
    });
    const igReelConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "instagram",
        externalAccountId: `ig-reel-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_ig_reel",
        composioConnectedAccountId: `ca-ig-reel-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `instagram:reel:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date("2026-06-01T00:00:00Z"),
        createdAt: new Date("2026-06-01T00:00:00Z"),
      },
      select: { id: true },
    });
    const shortBase: CmoCalendarEntry = {
      ...entry("short-ig-promote", 4, "tiktok", "Fast product walkthrough"),
      format: "video",
      shortFormat: "voiceover",
      script: "See the flow in twenty seconds.",
      alsoOn: ["instagram_feed", "instagram"],
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([shortBase])) },
      select: { updatedAt: true },
    });
    const ttParent = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: ttConn.id,
        provider: "tiktok",
        text: "TikTok walkthrough caption.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "short-ig-promote",
          title: shortBase.title,
          format: "video",
          shortFormat: "voiceover",
          script: shortBase.script,
          alsoOn: ["instagram_feed", "instagram"],
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    // Force feed video copy to sort BEFORE reel copy in scheduledAt/id order.
    const igFeedCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: igFeedConn.id,
        provider: "instagram",
        text: "Instagram feed video authored caption.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(4)}T08:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "short-ig-promote@instagram_feed",
          videoOf: "short-ig-promote",
          title: shortBase.title,
          format: "feed_video",
          shortFormat: "voiceover",
          script: shortBase.script,
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const igReelCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: igReelConn.id,
        provider: "instagram",
        text: "Instagram Reel authored caption.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "short-ig-promote@instagram",
          videoOf: "short-ig-promote",
          title: shortBase.title,
          format: "reel",
          shortFormat: "voiceover",
          script: shortBase.script,
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const cand = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            {
              ...shortBase,
              channel: "instagram",
              format: "reel",
              alsoOn: undefined,
            },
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

    const [ttAfter, feedAfter, reelAfter, igActive] = await Promise.all([
      prisma.socialPost.findUniqueOrThrow({
        where: { id: ttParent.id },
        select: { status: true },
      }),
      prisma.socialPost.findUniqueOrThrow({
        where: { id: igFeedCopy.id },
        select: { status: true },
      }),
      prisma.socialPost.findUniqueOrThrow({
        where: { id: igReelCopy.id },
        select: { status: true },
      }),
      prisma.socialPost.findMany({
        where: {
          projectId: world.projectId,
          provider: "instagram",
          status: { not: "CANCELED" },
        },
        select: {
          id: true,
          socialConnectionId: true,
          text: true,
          marketingStrategyId: true,
          planning: true,
        },
      }),
    ]);
    expect(ttAfter.status).toBe("CANCELED");
    expect(feedAfter.status).toBe("CANCELED");
    expect(reelAfter.status).toBe("DRAFT");
    expect(igActive).toHaveLength(1);
    expect(igActive[0]?.id).toBe(igReelCopy.id);
    expect(igActive[0]?.socialConnectionId).toBe(igReelConn.id);
    expect(igActive[0]?.socialConnectionId).not.toBe(igFeedConn.id);
    expect(igActive[0]?.text).toBe("Instagram Reel authored caption.");
    expect(igActive[0]?.marketingStrategyId).toBe(cand.id);
    expect(igActive[0]?.planning).toMatchObject({
      id: "short-ig-promote",
      format: "reel",
      textAuthored: true,
    });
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
    expect(loaded.truncated).toBe(true);
  });

  it("serializes approval against concurrent publisher settlement (PUBLISHED and FAILED) and carries FAILED posts across unrelated approvals", async () => {
    const runRace = async (outcomeStatus: "PUBLISHED" | "FAILED") => {
      const world = await seed();
      const ytConn = await prisma.projectSocialConnection.create({
        data: {
          projectId: world.projectId,
          provider: "youtube",
          externalAccountId: `yt-race-${outcomeStatus}-${randomUUID().slice(0, 8)}`,
          externalHandle: `acme_yt_${outcomeStatus.toLowerCase()}`,
          composioConnectedAccountId: `ca-yt-race-${randomUUID().slice(0, 8)}`,
          status: "active",
          activeExternalAccountKey: `youtube:race:${randomUUID().slice(0, 8)}`,
          connectorUserId: `sokosumi:user:${world.ownerId}`,
          connectedAt: new Date(),
        },
        select: { id: true },
      });
      const ytEntry: CmoCalendarEntry = {
        ...entry("yt-race", 4, "youtube", "Race YouTube video"),
        format: "talking_video",
        script: "Concurrent settlement walkthrough for release.",
        presenter: "maya",
        voice: "Sarah",
        status: "scheduled",
      };
      const otherEntry = entry("x-other-race", 5, "x", "Other post");
      const baseRow = await prisma.marketingStrategy.update({
        where: { id: world.baseId },
        data: { plan: jsonInput(plan([ytEntry, otherEntry])) },
        select: { updatedAt: true },
      });
      const ytPost = await prisma.socialPost.create({
        data: {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          socialConnectionId: ytConn.id,
          provider: "youtube",
          text: "YouTube race caption.",
          status: "PUBLISHING",
          leaseToken: randomUUID(),
          leaseExpiresAt: new Date(Date.now() + 60_000),
          scheduledAt: new Date(`${day(4)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "yt-race",
            title: ytEntry.title,
            format: "talking_video",
            script: ytEntry.script,
            presenter: "maya",
            voice: "Sarah",
            textAuthored: true,
          }),
        },
        select: { id: true },
      });
      const cand2 = await prisma.marketingStrategy.create({
        data: {
          projectId: world.projectId,
          plan: jsonInput(
            plan([ytEntry, { ...otherEntry, title: "Updated other post" }]),
          ),
        },
        select: { id: true },
      });
      expect(
        await beginCmoChangeApply({
          candidateId: cand2.id,
          baseVersionId: world.baseId,
          baseUpdatedAt: baseRow.updatedAt.toISOString(),
          actorUserId: world.ownerId,
        }),
      ).toEqual({ started: true });

      let markLocked!: () => void;
      const pubLocked = new Promise<void>((resolve) => {
        markLocked = resolve;
      });
      let releasePub!: () => void;
      const waitReleasePub = new Promise<void>((resolve) => {
        releasePub = resolve;
      });

      const pubTx = prisma.$transaction(
        async (tx) => {
          await tx.socialPost.update({
            where: { id: ytPost.id },
            data:
              outcomeStatus === "PUBLISHED"
                ? {
                    status: "PUBLISHED",
                    leaseToken: null,
                    leaseExpiresAt: null,
                    publishedAt: new Date(),
                    publishedExternalId: "yt-race-ext",
                    revision: { increment: 1 },
                  }
                : {
                    status: "FAILED",
                    leaseToken: null,
                    leaseExpiresAt: null,
                    lastError: "YouTube quota rejected",
                    revision: { increment: 1 },
                  },
          });
          markLocked();
          await waitReleasePub;
        },
        { timeout: 15_000 },
      );

      await pubLocked;
      let commitFinished = false;
      const commitPromise = commitCmoChangeApply({
        candidateId: cand2.id,
        approverUserId: world.ownerId,
      }).then((res) => {
        commitFinished = true;
        return res;
      });

      // Confirm commitCmoChangeApply waits on the locked base post row before classifying.
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(commitFinished).toBe(false);

      releasePub();
      const [, committed] = await Promise.all([pubTx, commitPromise]);
      expect(committed).toBe("applied");

      const [v2Row, ytAfterV2] = await Promise.all([
        prisma.marketingStrategy.findUniqueOrThrow({ where: { id: cand2.id } }),
        prisma.socialPost.findUniqueOrThrow({
          where: { id: ytPost.id },
          select: {
            id: true,
            marketingStrategyId: true,
            status: true,
            lastError: true,
          },
        }),
      ]);
      if (outcomeStatus === "PUBLISHED") {
        expect(ytAfterV2.status).toBe("PUBLISHED");
        expect(ytAfterV2.marketingStrategyId).toBe(world.baseId);
        expect(
          parseMarketingPlan(v2Row.plan)?.calendar.find(
            (item) => item.id === "yt-race",
          )?.status,
        ).toBe("published");
        expect(
          (await readMarketingPlan(v2Row))?.calendar.find(
            (item) => item.id === "yt-race",
          )?.status,
        ).toBe("published");
      } else {
        expect(ytAfterV2.status).toBe("FAILED");
        expect(ytAfterV2.marketingStrategyId).toBe(cand2.id);
        expect(
          parseMarketingPlan(v2Row.plan)?.calendar.find(
            (item) => item.id === "yt-race",
          )?.status,
        ).not.toBe("published");
        const v2Plan = await readMarketingPlan(v2Row);
        const failedOnV2 = v2Plan?.calendar.find(
          (item) => item.socialPostId === ytPost.id,
        );
        expect(failedOnV2?.status).toBe("draft");
        expect(failedOnV2?.notSent).toBeTruthy();

        // Unrelated v3 approval MUST carry the FAILED row forward with its post ID & failure notice intact.
        const cand3 = await prisma.marketingStrategy.create({
          data: {
            projectId: world.projectId,
            plan: jsonInput(
              plan([
                ytEntry,
                { ...otherEntry, title: "Updated other post v3" },
              ]),
            ),
          },
          select: { id: true },
        });
        const out3 = await applyCmoChange({
          candidateId: cand3.id,
          userId: world.ownerId,
          expectedBase: {
            versionId: cand2.id,
            updatedAt: v2Row.updatedAt.toISOString(),
          },
        });
        expect(out3.applied).toBe(true);
        const [v3Row, ytAfterV3, allYt] = await Promise.all([
          prisma.marketingStrategy.findUniqueOrThrow({
            where: { id: cand3.id },
          }),
          prisma.socialPost.findUniqueOrThrow({
            where: { id: ytPost.id },
            select: {
              marketingStrategyId: true,
              status: true,
              lastError: true,
            },
          }),
          prisma.socialPost.findMany({
            where: {
              projectId: world.projectId,
              provider: "youtube",
              status: { not: "CANCELED" },
            },
            select: { id: true },
          }),
        ]);
        expect(ytAfterV3.marketingStrategyId).toBe(cand3.id);
        expect(ytAfterV3.status).toBe("FAILED");
        expect(ytAfterV3.lastError).toBe("YouTube quota rejected");
        expect(allYt.map((row) => row.id)).toEqual([ytPost.id]);
        const v3Plan = await readMarketingPlan(v3Row);
        const failedOnV3 = v3Plan?.calendar.find(
          (item) => item.socialPostId === ytPost.id,
        );
        expect(failedOnV3?.status).toBe("draft");
        expect(failedOnV3?.notSent).toBeTruthy();
      }
    };

    await runRace("PUBLISHED");
    await runRace("FAILED");
  });

  it("carries a leased PUBLISHING post through manual re-approval / revert without duplicating it or mutating its lease", async () => {
    const world = await seed();
    const ytConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        externalAccountId: `yt-revert-${randomUUID().slice(0, 8)}`,
        externalHandle: "acme_yt_revert",
        composioConnectedAccountId: `ca-yt-revert-${randomUUID().slice(0, 8)}`,
        status: "active",
        activeExternalAccountKey: `youtube:revert:${randomUUID().slice(0, 8)}`,
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const ytEntry: CmoCalendarEntry = {
      ...entry("yt-revert", 4, "youtube", "Original YouTube video"),
      format: "talking_video",
      script: "Reverting while publishing keeps one leased post.",
      presenter: "maya",
      voice: "Sarah",
      status: "scheduled",
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([ytEntry])) },
      select: { updatedAt: true },
    });
    const leaseToken = randomUUID();
    const leaseExpiresAt = new Date(Date.now() + 120_000);
    const ytPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        socialConnectionId: ytConn.id,
        provider: "youtube",
        text: "YouTube revert caption.",
        status: "PUBLISHING",
        leaseToken,
        leaseExpiresAt,
        revision: 3,
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "yt-revert",
          title: ytEntry.title,
          format: "talking_video",
          script: ytEntry.script,
          presenter: "maya",
          voice: "Sarah",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const cand2 = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(
          plan([
            { ...ytEntry, title: "Updated YouTube video" },
            entry("x-extra-revert", 5, "x", "Extra post"),
          ]),
        ),
      },
      select: { id: true },
    });
    const applied = await applyCmoChange({
      candidateId: cand2.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: baseRow.updatedAt.toISOString(),
      },
    });
    expect(applied.applied).toBe(true);
    expect(
      (
        await prisma.socialPost.findUniqueOrThrow({
          where: { id: ytPost.id },
          select: { marketingStrategyId: true },
        })
      ).marketingStrategyId,
    ).toBe(cand2.id);

    // Re-approve the original strategy (same call made by revertCmoUpdate).
    await approveMarketingStrategy({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      userId: world.ownerId,
      strategyId: world.baseId,
    });

    const ytPosts = await prisma.socialPost.findMany({
      where: {
        projectId: world.projectId,
        provider: "youtube",
        status: { not: "CANCELED" },
      },
      select: {
        id: true,
        marketingStrategyId: true,
        status: true,
        leaseToken: true,
        leaseExpiresAt: true,
        revision: true,
      },
    });
    expect(ytPosts).toHaveLength(1);
    expect(ytPosts[0]).toMatchObject({
      id: ytPost.id,
      marketingStrategyId: world.baseId,
      status: "PUBLISHING",
      leaseToken,
      revision: 3,
    });
    expect(ytPosts[0]?.leaseExpiresAt?.getTime()).toBe(
      leaseExpiresAt.getTime(),
    );
  });

  it("refuses stale production save after owner creates and cancels an absent entry, and never hijacks a standalone owner draft when adding alsoOn", async () => {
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
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: bot.id,
        workspaceId: world.workspaceId,
        source: "EVENT",
        status: "RUNNING",
        clientTurnId: `cmo:production:${bot.id}:${approvedAtMs}:1:0`,
        userMessage: "Make month pieces.",
        requestedByUserId: world.ownerId,
        capabilityNames: ["save_strategy"],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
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

    const planReview = await import("@/services/cmo-plan-review.service");
    const draftProblemsSpy = vi
      .spyOn(planReview, "cmoDraftProblems")
      .mockResolvedValue({ problems: [], costUsd: 0 });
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
      // Finding 3: owner creates and cancels a post for an entry absent at snapshot -> stale save MUST conflict.
      const ownerDraft = await prisma.socialPost.create({
        data: {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "x",
          text: "Owner draft that owner later canceled.",
          status: "DRAFT",
          scheduledAt: new Date(`${day(6)}T10:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "owner-canceled-entry",
            title: "Owner canceled entry",
            format: "post",
            textAuthored: true,
          }),
        },
        select: { id: true, revision: true },
      });
      await cancelSocialPost({
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        userId: world.ownerId,
        postId: ownerDraft.id,
        revision: ownerDraft.revision,
      });
      await expect(
        callDirectSave({
          ...entry("owner-canceled-entry", 6, "x", "Owner canceled entry"),
          draft: "Stale production recreation attempt.",
        }),
      ).rejects.toThrow(/changed while pieces were being written/i);
      const activeForCanceled = await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: world.baseId,
          planning: { path: ["id"], equals: "owner-canceled-entry" },
          status: { not: "CANCELED" },
        },
      });
      expect(activeForCanceled).toHaveLength(0);

      // Finding 4: production writes Reel `launch`, owner creates an independent standalone
      // TikTok draft with planning id `launch@tiktok` (no videoOf), then production adds
      // `alsoOn: ["tiktok"]` to `launch`. Owner's standalone row MUST NOT be hijacked.
      const reelEntry: CmoCalendarEntry = {
        ...entry("launch", 7, "instagram", "Launch Reel"),
        format: "reel",
        shortFormat: "voiceover",
        script: "Watch our product launch reel in twenty seconds.",
        draft: "Launch Reel caption.",
      };
      await callDirectSave(reelEntry);

      const ownerStandaloneTiktok = await prisma.socialPost.create({
        data: {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "tiktok",
          text: "Owner independent TikTok draft.",
          status: "DRAFT",
          scheduledAt: new Date(`${day(7)}T12:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "launch@tiktok",
            title: "Owner independent TikTok",
            format: "video",
            textAuthored: true,
          }),
        },
        select: { id: true },
      });

      await callDirectSave({
        ...reelEntry,
        alsoOn: ["tiktok"],
      });

      const ownerStandaloneAfter = await prisma.socialPost.findUniqueOrThrow({
        where: { id: ownerStandaloneTiktok.id },
        select: { id: true, revision: true, text: true, planning: true },
      });
      expect(ownerStandaloneAfter.id).toBe(ownerStandaloneTiktok.id);
      expect(ownerStandaloneAfter.revision).toBe(0);
      expect(ownerStandaloneAfter.text).toBe("Owner independent TikTok draft.");
      expect(
        (ownerStandaloneAfter.planning as Record<string, unknown> | null)
          ?.videoOf,
      ).toBeUndefined();

      const derivedCopies = await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: world.baseId,
          provider: "tiktok",
          planning: { path: ["videoOf"], equals: "launch" },
        },
        select: { id: true, planning: true },
      });
      expect(derivedCopies).toHaveLength(1);
      expect(derivedCopies[0]?.id).not.toBe(ownerStandaloneTiktok.id);

      // Finding 4 (ea648d5725): readMarketingPlan preserves BOTH distinct UUIDs
      // (owner's standalone TikTok draft AND the Reel's linked TikTok copy) even
      // though both carry planning id "launch@tiktok".
      const projectedPlan = await readMarketingPlan(
        await prisma.marketingStrategy.findUniqueOrThrow({
          where: { id: world.baseId },
        }),
      );
      const projectedIds = new Set(
        (projectedPlan?.calendar ?? []).map((item) => item.id),
      );
      expect(projectedIds.has(ownerStandaloneTiktok.id)).toBe(true);
      expect(projectedIds.has(derivedCopies[0]!.id)).toBe(true);

      // Direct stale save targeting `"launch@tiktok"` still refuses to overwrite owner's standalone row.
      await expect(
        callDirectSave({
          ...entry("launch@tiktok", 7, "tiktok", "Stale standalone overwrite"),
          format: "video",
          draft: "Stale overwrite of owner standalone TikTok.",
        }),
      ).rejects.toThrow(/changed while pieces were being written/i);
    } finally {
      draftProblemsSpy.mockRestore();
    }
  });

  it("blocks stale blue file-backed Meta ad art from attaching after the approved plan brief changes to red", async () => {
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
    const blueAdEntry: CmoCalendarEntry = {
      id: "meta-ad-brief",
      date: day(4),
      time: "10:00",
      channel: "meta_ads",
      format: "image_ad",
      title: "Launch Meta ad",
      visual: "Blue geometric cover",
      draft: "Try our faster workflow today.",
      status: "draft",
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([blueAdEntry]),
          channels: [{ channel: "meta_ads", cadence: "2 a week" }],
        }),
      },
    });
    const fileRes = await prisma.fileResource.create({
      data: {
        workspaceId: world.workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "ORGANIZATION",
        sourceId: `marketing/${randomUUID()}.md`,
        ownerUserId: world.ownerId,
        displayName: "meta-ad-brief.md",
        normalizedName: "meta-ad-brief.md",
        mimeType: "text/markdown",
        lifecycle: "ACTIVE",
      },
      select: { id: true },
    });
    const fileLinkBefore = await prisma.marketingStrategyFile.create({
      data: {
        marketingStrategyId: world.baseId,
        entryId: "meta-ad-brief",
        fileResourceId: fileRes.id,
        mediaFileIds: [],
      },
      select: { mediaFileIds: true, updatedAt: true },
    });

    const cuso = await findCusoForBot(bot.id);
    expect(cuso).not.toBeNull();
    const prodBefore = await readCmoProduction(cuso!, {
      connected: new Set(["x"]),
      subscribed: true,
      now: new Date(),
    });
    const staleBluePiece = prodBefore.pieces.find(
      (piece) => piece.id === "meta-ad-brief",
    );
    expect(staleBluePiece).toBeDefined();
    expect(staleBluePiece?.visual).toBe("Blue geometric cover");

    // Seed a completed Studio job + asset for the blue cover.
    const blueKey = cmoVisualKey(staleBluePiece!);
    const blueJob = await prisma.projectImageJob.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        requestedByUserId: world.ownerId,
        kind: "GENERATE",
        model: "test-model",
        prompt: "Blue geometric cover",
        settings: jsonInput({ aspectRatio: "4:5" }),
        referenceAssetIds: [],
        status: "SUCCEEDED",
        idempotencyKey: `cmo-media:${world.baseId}:meta-ad-brief:0:image:${blueKey}:1`,
      },
      select: { id: true },
    });
    await prisma.projectImageAsset.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        jobId: blueJob.id,
        rootId: randomUUID(),
        version: 1,
        model: "test-model",
        prompt: "Blue geometric cover",
        settings: jsonInput({ aspectRatio: "4:5" }),
        blobPathname: `studio/${randomUUID()}.png`,
        contentType: "image/png",
        width: 1024,
        height: 1280,
        bytes: 1234,
        checksum: "abc123",
      },
    });

    // Owner updates the approved Meta ad visual brief from blue -> red via saveCmoStrategy.
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      { calendar: [{ ...blueAdEntry, visual: "Red geometric cover" }] },
      { part: "pieces" },
    );

    // Confirm MarketingStrategyFile row kept identical mediaFileIds and updatedAt.
    const fileLinkAfterEdit =
      await prisma.marketingStrategyFile.findUniqueOrThrow({
        where: {
          marketingStrategyId_entryId: {
            marketingStrategyId: world.baseId,
            entryId: "meta-ad-brief",
          },
        },
        select: { mediaFileIds: true, updatedAt: true },
      });
    expect(fileLinkAfterEdit.mediaFileIds).toEqual(fileLinkBefore.mediaFileIds);
    expect(fileLinkAfterEdit.updatedAt.getTime()).toBe(
      fileLinkBefore.updatedAt.getTime(),
    );

    const driveSvc = await import("@/services/image-studio-drive.service");
    const cusoFilesSvc = await import("@/services/cuso-project-files.service");
    const driveSpy = vi
      .spyOn(driveSvc, "ensureStudioAssetDriveFile")
      .mockResolvedValue({
        id: randomUUID(),
        pathname: "drive/blue-cover.png",
        name: "blue-cover.png",
        size: 1234,
        mimeType: "image/png",
      });
    const cusoDriveSpy = vi.spyOn(cusoFilesSvc, "cusoDrive").mockResolvedValue({
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      projectId: world.projectId,
    });

    try {
      await advanceCmoMedia(
        {
          cuso: cuso!,
          versionId: world.baseId,
          connected: new Set(["x"]),
        },
        [staleBluePiece!],
      );
      const fileLinkAfterStaleAttach =
        await prisma.marketingStrategyFile.findUniqueOrThrow({
          where: {
            marketingStrategyId_entryId: {
              marketingStrategyId: world.baseId,
              entryId: "meta-ad-brief",
            },
          },
          select: { mediaFileIds: true },
        });
      expect(fileLinkAfterStaleAttach.mediaFileIds).toEqual([]);

      // Fresh read sees red cover; a completed red render DOES attach cleanly.
      const prodRed = await readCmoProduction(cuso!, {
        connected: new Set(["x"]),
        subscribed: true,
        now: new Date(),
      });
      const redPiece = prodRed.pieces.find(
        (piece) => piece.id === "meta-ad-brief",
      );
      expect(redPiece?.visual).toBe("Red geometric cover");
      const redKey = cmoVisualKey(redPiece!);
      const redJob = await prisma.projectImageJob.create({
        data: {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          requestedByUserId: world.ownerId,
          kind: "GENERATE",
          model: "test-model",
          prompt: "Red geometric cover",
          settings: jsonInput({ aspectRatio: "4:5" }),
          referenceAssetIds: [],
          status: "SUCCEEDED",
          idempotencyKey: `cmo-media:${world.baseId}:meta-ad-brief:0:image:${redKey}:1`,
        },
        select: { id: true },
      });
      await prisma.projectImageAsset.create({
        data: {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          jobId: redJob.id,
          rootId: randomUUID(),
          version: 1,
          model: "test-model",
          prompt: "Red geometric cover",
          settings: jsonInput({ aspectRatio: "4:5" }),
          blobPathname: `studio/${randomUUID()}.png`,
          contentType: "image/png",
          width: 1024,
          height: 1280,
          bytes: 1234,
          checksum: "def456",
        },
      });
      const redFileId = randomUUID();
      driveSpy.mockResolvedValueOnce({
        id: redFileId,
        pathname: "drive/red-cover.png",
        name: "red-cover.png",
        size: 1234,
        mimeType: "image/png",
      });
      await advanceCmoMedia(
        {
          cuso: cuso!,
          versionId: world.baseId,
          connected: new Set(["x"]),
        },
        [redPiece!],
      );
      const fileLinkAfterRedAttach =
        await prisma.marketingStrategyFile.findUniqueOrThrow({
          where: {
            marketingStrategyId_entryId: {
              marketingStrategyId: world.baseId,
              entryId: "meta-ad-brief",
            },
          },
          select: { mediaFileIds: true },
        });
      expect(fileLinkAfterRedAttach.mediaFileIds).toEqual([redFileId]);
    } finally {
      driveSpy.mockRestore();
      cusoDriveSpy.mockRestore();
    }
  });

  it("preserves a concurrent owner answer and note during manual approveMarketingStrategy while an outgoing post row is locked", async () => {
    const world = await seed();
    const xEntry = entry("delivered-x", 3, "x", "Delivered X launch");
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: { plan: jsonInput(plan([xEntry])) },
    });
    const outgoingPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "x",
        text: "Delivered X launch.",
        status: "PUBLISHING",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "delivered-x",
          title: xEntry.title,
          format: "post",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const candidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([xEntry, entry("next-x", 5, "x", "Next X post")]),
          questions: [
            {
              id: "q-partner",
              question: "Mention partner logos in launch posts?",
              statement: "Launch posts may mention partner logos.",
            },
          ],
        }),
      },
      select: { id: true },
    });

    let markLocked!: () => void;
    const postLocked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    let releasePost!: () => void;
    const waitReleasePost = new Promise<void>((resolve) => {
      releasePost = resolve;
    });

    // Hold a row lock on the outgoing post and settle it to PUBLISHED so
    // approveMarketingStrategy must update candidate.plan when the lock clears.
    const pubTx = prisma.$transaction(
      async (tx) => {
        await tx.socialPost.update({
          where: { id: outgoingPost.id },
          data: {
            status: "PUBLISHED",
            publishedAt: new Date(),
            publishedExternalId: "x-delivered-ext",
            revision: { increment: 1 },
          },
        });
        markLocked();
        await waitReleasePost;
      },
      { timeout: 15_000 },
    );

    await postLocked;
    let approvalDone = false;
    const approvePromise = approveMarketingStrategy({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      userId: world.ownerId,
      strategyId: candidate.id,
    }).then((res) => {
      approvalDone = true;
      return res;
    });

    // Let approveMarketingStrategy acquire project + candidate locks and wait on outgoingPost.
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(approvalDone).toBe(false);

    // Concurrently save the owner's "no" answer + note on the candidate strategy.
    const answerPromise = answerMarketingStrategyQuestion({
      projectId: world.projectId,
      strategyId: candidate.id,
      questionId: "q-partner",
      answer: "no",
      note: "Only mention Acme Corp",
    });

    await new Promise((resolve) => setTimeout(resolve, 80));
    releasePost();
    await Promise.all([pubTx, approvePromise, answerPromise]);

    const finalCandidate = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: candidate.id },
      select: { approvedAt: true, plan: true },
    });
    expect(finalCandidate.approvedAt).not.toBeNull();
    const finalPlan = parseMarketingPlan(finalCandidate.plan);
    expect(
      finalPlan?.calendar.find((item) => item.id === "delivered-x")?.status,
    ).toBe("published");
    expect(
      finalPlan?.questions.find((question) => question.id === "q-partner"),
    ).toMatchObject({
      answer: "no",
      note: "Only mention Acme Corp",
    });
  });

  it("carries published delivery evidence across multi-hop manual approvals (A -> B -> C) and skips recreating already-published linked alsoOn copies", async () => {
    const world = await seed();
    const primaryEntry = entry("multi-hop-x", 3, "x", "Multi-hop X launch");
    const reelEntry: CmoCalendarEntry = {
      ...entry("reel-pub-copy", 4, "instagram", "Reel with delivered TikTok"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Show the instant onboarding flow in twenty seconds.",
      alsoOn: ["tiktok"],
    };

    // Version A (world.baseId) has a PUBLISHED primary and a PUBLISHED TikTok copy of an unpublished Reel.
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([primaryEntry, reelEntry]),
          channels: [
            { channel: "x", cadence: "2 a week" },
            { channel: "instagram", cadence: "2 a week" },
            { channel: "tiktok", cadence: "2 a week" },
          ],
        }),
      },
    });
    await prisma.socialPost.createMany({
      data: [
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "x",
          text: "Primary already published on A.",
          status: "PUBLISHED",
          publishedAt: new Date(),
          scheduledAt: new Date(`${day(3)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "multi-hop-x",
            title: primaryEntry.title,
            format: "post",
            textAuthored: true,
          }),
        },
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "instagram",
          text: "Reel still draft on A.",
          status: "DRAFT",
          scheduledAt: new Date(`${day(4)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "reel-pub-copy",
            title: reelEntry.title,
            format: "reel",
            shortFormat: "voiceover",
            script: reelEntry.script,
            alsoOn: ["tiktok"],
            textAuthored: true,
          }),
        },
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "tiktok",
          text: "TikTok copy already published on A.",
          status: "PUBLISHED",
          publishedAt: new Date(),
          scheduledAt: new Date(`${day(4)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "reel-pub-copy@tiktok",
            videoOf: "reel-pub-copy",
            title: reelEntry.title,
            format: "video",
            shortFormat: "voiceover",
            script: reelEntry.script,
            textAuthored: true,
          }),
        },
      ],
    });

    // Approve Version B (replaces A): primary marked published, zero duplicate TikTok copy draft created.
    const versionB = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([primaryEntry, reelEntry])),
      },
      select: { id: true },
    });
    const approvedB = await approveMarketingStrategy({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      userId: world.ownerId,
      strategyId: versionB.id,
    });
    expect(
      parseMarketingPlan(approvedB.plan)?.calendar.find(
        (item) => item.id === "multi-hop-x",
      )?.status,
    ).toBe("published");
    expect(
      await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: versionB.id,
          provider: "tiktok",
          status: { not: "CANCELED" },
        },
      }),
    ).toHaveLength(0);

    // Approve Version C (replaces B, while PUBLISHED rows remain on A):
    // C MUST still mark primary published and create ZERO fresh drafts for primary or TikTok copy.
    const versionC = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput(plan([primaryEntry, reelEntry])),
      },
      select: { id: true },
    });
    const approvedC = await approveMarketingStrategy({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      userId: world.ownerId,
      strategyId: versionC.id,
    });
    expect(
      parseMarketingPlan(approvedC.plan)?.calendar.find(
        (item) => item.id === "multi-hop-x",
      )?.status,
    ).toBe("published");
    expect(
      await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: versionC.id,
          planning: { path: ["id"], equals: "multi-hop-x" },
          status: { not: "CANCELED" },
        },
      }),
    ).toHaveLength(0);
    expect(
      await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: versionC.id,
          provider: "tiktok",
          status: { not: "CANCELED" },
        },
      }),
    ).toHaveLength(0);

    // Direct planMarketingStrategyPosts on C editing the Reel also never recreates the published TikTok copy.
    await planMarketingStrategyPosts(prisma, {
      version: approvedC,
      workspaceId: world.workspaceId,
      creator: { userId: world.ownerId },
      entries: [{ ...reelEntry, draft: "Updated Reel caption on C." }],
    });
    expect(
      await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: versionC.id,
          provider: "tiktok",
          status: { not: "CANCELED" },
        },
      }),
    ).toHaveLength(0);
  });

  it("does not carry a FAILED X post onto a LinkedIn entry sharing the same planning ID on manual approval or applyCmoChange", async () => {
    const world = await seed();
    const failedMoveX = entry("move-failed", 4, "x", "Launch announcement");
    const failedKeepX = entry("keep-failed", 5, "x", "Stay on X");
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([failedMoveX, failedKeepX]),
          channels: [
            { channel: "x", cadence: "2 a week" },
            { channel: "linkedin", cadence: "2 a week" },
          ],
        }),
      },
    });
    const failedMovedPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "x",
        text: "Failed X text.",
        status: "FAILED",
        lastError: "X rate limit",
        scheduledAt: new Date(`${day(4)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "move-failed",
          title: failedMoveX.title,
          format: "post",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const failedKeptPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "x",
        text: "Still failed on X.",
        status: "FAILED",
        lastError: "X rejected",
        scheduledAt: new Date(`${day(5)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "keep-failed",
          title: failedKeepX.title,
          format: "post",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });

    // Manual approval moves "move-failed" from X to LinkedIn while keeping "keep-failed" on X.
    const nextLinkedinEntry = entry(
      "move-failed",
      4,
      "linkedin",
      "Launch announcement",
    );
    const versionB = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([nextLinkedinEntry, failedKeepX]),
          channels: [
            { channel: "x", cadence: "2 a week" },
            { channel: "linkedin", cadence: "2 a week" },
          ],
        }),
      },
      select: { id: true },
    });
    const approvedB = await approveMarketingStrategy({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      userId: world.ownerId,
      strategyId: versionB.id,
    });

    // Old X failure stays on demoted base; new LinkedIn draft is created on B; matching X failure carries to B.
    expect(
      (
        await prisma.socialPost.findUniqueOrThrow({
          where: { id: failedMovedPost.id },
          select: { marketingStrategyId: true },
        })
      ).marketingStrategyId,
    ).toBe(world.baseId);
    expect(
      (
        await prisma.socialPost.findUniqueOrThrow({
          where: { id: failedKeptPost.id },
          select: { marketingStrategyId: true },
        })
      ).marketingStrategyId,
    ).toBe(versionB.id);
    const bLinkedinPosts = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: versionB.id,
        provider: "linkedin",
        status: "DRAFT",
      },
      select: { id: true, planning: true },
    });
    expect(bLinkedinPosts).toHaveLength(1);
    const projectedB = await readMarketingPlan(approvedB);
    expect(
      projectedB?.calendar.find((item) => item.id === bLinkedinPosts[0]!.id)
        ?.channel,
    ).toBe("linkedin");
    expect(
      projectedB?.calendar.find((item) => item.id === failedMovedPost.id),
    ).toBeUndefined();

    // Now test commitCmoChangeApply: moving "keep-failed" from X to LinkedIn also leaves the old X failure behind.
    const bFresh = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: versionB.id },
      select: { updatedAt: true },
    });
    const versionC = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([
            nextLinkedinEntry,
            entry("keep-failed", 5, "linkedin", "Stay on X"),
          ]),
          channels: [
            { channel: "x", cadence: "2 a week" },
            { channel: "linkedin", cadence: "2 a week" },
          ],
        }),
      },
      select: { id: true },
    });
    const applied = await applyCmoChange({
      candidateId: versionC.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: versionB.id,
        updatedAt: bFresh.updatedAt.toISOString(),
      },
    });
    if (!applied.applied) {
      throw new Error(`applyCmoChange failed: ${applied.reason}`);
    }
    expect(applied.applied).toBe(true);
    expect(
      (
        await prisma.socialPost.findUniqueOrThrow({
          where: { id: failedKeptPost.id },
          select: { marketingStrategyId: true },
        })
      ).marketingStrategyId,
    ).toBe(versionB.id);
    expect(
      await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: versionC.id,
          provider: "linkedin",
          planning: { path: ["id"], equals: "keep-failed" },
          status: "DRAFT",
        },
      }),
    ).toHaveLength(1);
  });

  it("keeps an owner-supplied replacement image on a styled Meta ad during a fresh media sweep while still clearing superseded Studio output", async () => {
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
    const styleRef = "01a1e700-0000-7000-8000-000000000001";
    const oldAdEntry: CmoCalendarEntry = {
      id: "meta-ad-replace",
      date: day(5),
      time: "10:00",
      channel: "meta_ads",
      format: "image_ad",
      title: "Launch Meta ad",
      styleReferenceId: styleRef,
      headline: "Old headline",
      visual: "Blue geometric cover",
      draft: "Try our faster workflow today.",
      status: "draft",
    };
    const newAdEntry: CmoCalendarEntry = {
      ...oldAdEntry,
      headline: "New headline",
      visual: "Green minimal cover",
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([newAdEntry]),
          channels: [{ channel: "meta_ads", cadence: "2 a week" }],
        }),
      },
    });
    const copyFile = await prisma.fileResource.create({
      data: {
        workspaceId: world.workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "ORGANIZATION",
        sourceId: `marketing/${randomUUID()}.md`,
        ownerUserId: world.ownerId,
        displayName: "meta-ad-replace.md",
        normalizedName: "meta-ad-replace.md",
        mimeType: "text/markdown",
        lifecycle: "ACTIVE",
      },
      select: { id: true },
    });
    const ownerReplacementFile = await prisma.fileResource.create({
      data: {
        workspaceId: world.workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "ORGANIZATION",
        sourceId: `drive/organizations/${world.organizationId}/owner-uploads/${randomUUID()}.png`,
        ownerUserId: world.ownerId,
        displayName: "custom-ad.png",
        normalizedName: "custom-ad.png",
        mimeType: "image/png",
        lifecycle: "ACTIVE",
      },
      select: { id: true },
    });
    await prisma.marketingStrategyFile.create({
      data: {
        marketingStrategyId: world.baseId,
        entryId: "meta-ad-replace",
        fileResourceId: copyFile.id,
        mediaFileIds: [ownerReplacementFile.id],
      },
    });

    // Seed an older completed Studio image job for oldAdEntry.
    const oldKey = cmoVisualKey(oldAdEntry);
    const oldJob = await prisma.projectImageJob.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        requestedByUserId: world.ownerId,
        kind: "GENERATE",
        model: "test-model",
        prompt: "Blue geometric cover",
        settings: jsonInput({ aspectRatio: "4:5" }),
        referenceAssetIds: [],
        status: "SUCCEEDED",
        idempotencyKey: `cmo-media:${world.baseId}:meta-ad-replace:0:image:${oldKey}:1`,
      },
      select: { id: true },
    });
    await prisma.projectImageAsset.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        jobId: oldJob.id,
        rootId: randomUUID(),
        version: 1,
        model: "test-model",
        prompt: "Blue geometric cover",
        settings: jsonInput({ aspectRatio: "4:5" }),
        blobPathname: `studio/${randomUUID()}.png`,
        contentType: "image/png",
        width: 1024,
        height: 1280,
        bytes: 1234,
        checksum: "old123",
      },
    });

    const cuso = await findCusoForBot(bot.id);
    expect(cuso).not.toBeNull();
    const cusoFilesSvc = await import("@/services/cuso-project-files.service");
    const jobsSvc = await import("@/services/image-studio-jobs.service");
    const catalogSvc = await import("@/lib/image-studio/fal-catalog-refresh");
    const cusoDriveSpy = vi.spyOn(cusoFilesSvc, "cusoDrive").mockResolvedValue({
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      projectId: world.projectId,
    });
    const createImageJobSpy = vi
      .spyOn(jobsSvc, "createImageJob")
      .mockResolvedValue({ id: randomUUID() } as never);
    const catalogSpy = vi
      .spyOn(catalogSvc, "ensureImageCatalogFresh")
      .mockResolvedValue(undefined);

    try {
      // Fresh read sees new brief + owner's explicit replacement file -> sweep MUST preserve it.
      const prodOwner = await readCmoProduction(cuso!, {
        connected: new Set(["x"]),
        subscribed: true,
        now: new Date(),
      });
      const pieceOwner = prodOwner.pieces.find(
        (piece) => piece.id === "meta-ad-replace",
      );
      expect(pieceOwner?.media).toEqual([ownerReplacementFile.id]);
      await advanceCmoMedia(
        {
          cuso: cuso!,
          versionId: world.baseId,
          connected: new Set(["x"]),
        },
        [pieceOwner!],
      );
      const afterOwnerSweep =
        await prisma.marketingStrategyFile.findUniqueOrThrow({
          where: {
            marketingStrategyId_entryId: {
              marketingStrategyId: world.baseId,
              entryId: "meta-ad-replace",
            },
          },
          select: { mediaFileIds: true },
        });
      expect(afterOwnerSweep.mediaFileIds).toEqual([ownerReplacementFile.id]);
      expect(createImageJobSpy).not.toHaveBeenCalled();

      // Contrast: when the attached file IS the superseded Studio Drive output, sweep clears & remakes it.
      const oldStudioFile = await prisma.fileResource.create({
        data: {
          workspaceId: world.workspaceId,
          sourceKind: "DRIVE_UPLOAD",
          sourceScope: "ORGANIZATION",
          sourceId: ownerDrivePathname({
            organizationId: world.organizationId,
            userId: world.ownerId,
            folder: IMAGE_STUDIO_DRIVE_FOLDER,
            name: studioAssetFileName(
              "Blue geometric cover",
              oldJob.id,
              "image/png",
            ),
          }),
          ownerUserId: world.ownerId,
          displayName: studioAssetFileName(
            "Blue geometric cover",
            oldJob.id,
            "image/png",
          ),
          normalizedName: studioAssetFileName(
            "Blue geometric cover",
            oldJob.id,
            "image/png",
          ),
          mimeType: "image/png",
          lifecycle: "ACTIVE",
        },
        select: { id: true },
      });
      await prisma.marketingStrategyFile.update({
        where: {
          marketingStrategyId_entryId: {
            marketingStrategyId: world.baseId,
            entryId: "meta-ad-replace",
          },
        },
        data: { mediaFileIds: [oldStudioFile.id] },
      });
      const prodStudio = await readCmoProduction(cuso!, {
        connected: new Set(["x"]),
        subscribed: true,
        now: new Date(),
      });
      const pieceStudio = prodStudio.pieces.find(
        (piece) => piece.id === "meta-ad-replace",
      );
      await advanceCmoMedia(
        {
          cuso: cuso!,
          versionId: world.baseId,
          connected: new Set(["x"]),
        },
        [pieceStudio!],
      );
      const afterStudioSweep =
        await prisma.marketingStrategyFile.findUniqueOrThrow({
          where: {
            marketingStrategyId_entryId: {
              marketingStrategyId: world.baseId,
              entryId: "meta-ad-replace",
            },
          },
          select: { mediaFileIds: true },
        });
      expect(afterStudioSweep.mediaFileIds).toEqual([]);
      expect(createImageJobSpy).toHaveBeenCalledTimes(1);
    } finally {
      cusoDriveSpy.mockRestore();
      createImageJobSpy.mockRestore();
      catalogSpy.mockRestore();
    }
  });

  it("keeps video, SCHEDULED status, and scheduledByUserId when only voice, hookLine, or languageCode changes on a scheduled text-only slideshow", async () => {
    const world = await seed();
    const slideshowEntry: CmoCalendarEntry = {
      ...entry("slide-sched", 5, "tiktok", "Fast setup slideshow"),
      format: "video",
      shortFormat: "slideshow",
      visual: "Clean workspace desk",
      script: "Fast setup\nClear metrics\nZero guesswork",
      hookLine: "Old unused hook",
      voice: "Sarah",
      languageCode: "en",
      status: "scheduled",
    };
    const strategy = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([slideshowEntry]),
          channels: [{ channel: "tiktok", cadence: "2 a week" }],
        }),
      },
    });
    const mediaPayload = [
      {
        pathname: "drive/organizations/test/Content Studio/slideshow.mp4",
        fileUrl: "https://blob.example/slideshow.mp4",
        name: "slideshow.mp4",
        size: 4096,
        mimeType: "video/mp4",
        kind: "video",
      },
    ];
    const post = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "tiktok",
        text: "Scheduled slideshow caption.",
        status: "SCHEDULED",
        scheduledByUserId: world.ownerId,
        scheduledAt: new Date(`${day(5)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        media: jsonInput(mediaPayload),
        planning: jsonInput({
          id: "slide-sched",
          title: slideshowEntry.title,
          format: "video",
          shortFormat: "slideshow",
          visual: slideshowEntry.visual,
          script: slideshowEntry.script,
          hookLine: "Old unused hook",
          voice: "Sarah",
          languageCode: "en",
          textAuthored: true,
        }),
      },
      select: { id: true, revision: true },
    });

    // 1. Direct planMarketingStrategyPosts editing only voice/hookLine/languageCode.
    await planMarketingStrategyPosts(prisma, {
      version: strategy,
      workspaceId: world.workspaceId,
      creator: { userId: world.ownerId },
      entries: [
        {
          ...slideshowEntry,
          voice: "Roger",
          hookLine: "New unused hook",
          languageCode: "de",
        },
      ],
    });
    const afterPlanPosts = await prisma.socialPost.findUniqueOrThrow({
      where: { id: post.id },
      select: {
        status: true,
        media: true,
        scheduledByUserId: true,
        revision: true,
      },
    });
    expect(afterPlanPosts.status).toBe("SCHEDULED");
    expect(afterPlanPosts.scheduledByUserId).toBe(world.ownerId);
    expect(afterPlanPosts.media).toEqual(mediaPayload);

    // 2. planSocialPost editing only voice/hookLine/languageCode also preserves media + schedule.
    await planSocialPost({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      postId: post.id,
      revision: afterPlanPosts.revision,
      applyOpId: `op-${randomUUID()}`,
      planning: {
        id: "slide-sched",
        title: slideshowEntry.title,
        format: "video",
        shortFormat: "slideshow",
        visual: slideshowEntry.visual,
        script: slideshowEntry.script,
        hookLine: "Third unused hook",
        voice: "Liam",
        languageCode: "fr",
      },
    });
    const afterPlanSocial = await prisma.socialPost.findUniqueOrThrow({
      where: { id: post.id },
      select: { status: true, media: true, scheduledByUserId: true },
    });
    expect(afterPlanSocial.status).toBe("SCHEDULED");
    expect(afterPlanSocial.scheduledByUserId).toBe(world.ownerId);
    expect(afterPlanSocial.media).toEqual(mediaPayload);
  });

  it("scopes published delivery evidence to the same piece so an older month's published X post never suppresses a brand-new LinkedIn entry on manual approval or applyCmoChange", async () => {
    const world = await seed();
    // Older month strategy with a PUBLISHED X post using planning id "monthly-update".
    const olderMonthStrategy = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([
            {
              ...entry("monthly-update", 2, "x", "October X recap"),
              date: "2026-10-15",
              status: "published",
            },
          ]),
          month: "2026-10",
        }),
      },
      select: { id: true },
    });
    await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: olderMonthStrategy.id,
        provider: "x",
        text: "October X recap.",
        status: "PUBLISHED",
        publishedAt: new Date("2026-10-15T09:00:00Z"),
        scheduledAt: new Date("2026-10-15T09:00:00Z"),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "monthly-update",
          title: "October X recap",
          format: "post",
          textAuthored: true,
        }),
      },
    });

    // 1. Manual approval of a new strategy with a LinkedIn "monthly-update" entry
    // MUST NOT mark it published and MUST create a LinkedIn draft.
    const newLinkedinEntry: CmoCalendarEntry = {
      ...entry("monthly-update", 6, "linkedin", "New LinkedIn monthly update"),
      status: "idea",
      draft: "Brand-new LinkedIn update for this month.",
    };
    const manualCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([newLinkedinEntry]),
          channels: [{ channel: "linkedin", cadence: "2 a week" }],
        }),
      },
      select: { id: true },
    });
    const approvedManual = await approveMarketingStrategy({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      userId: world.ownerId,
      strategyId: manualCandidate.id,
    });
    expect(
      parseMarketingPlan(approvedManual.plan)?.calendar.find(
        (item) => item.id === "monthly-update",
      )?.status,
    ).not.toBe("published");
    expect(
      await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: manualCandidate.id,
          provider: "linkedin",
          planning: { path: ["id"], equals: "monthly-update" },
          status: "DRAFT",
        },
      }),
    ).toHaveLength(1);

    // 2. applyCmoChange adding a new LinkedIn entry whose planning ID was published
    // on X in an older month MUST create the LinkedIn draft and not mark it published.
    const secondOlderX = "monthly-update-apply";
    await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: olderMonthStrategy.id,
        provider: "x",
        text: "Earlier X post.",
        status: "PUBLISHED",
        publishedAt: new Date("2026-10-18T09:00:00Z"),
        scheduledAt: new Date("2026-10-18T09:00:00Z"),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: secondOlderX,
          title: "Earlier X post",
          format: "post",
          textAuthored: true,
        }),
      },
    });
    const baseFresh = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: manualCandidate.id },
      select: { updatedAt: true },
    });
    const applyCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([
            newLinkedinEntry,
            {
              ...entry(secondOlderX, 7, "linkedin", "New LinkedIn via apply"),
              status: "idea",
              draft: "LinkedIn draft created by applyCmoChange.",
            },
          ]),
          channels: [{ channel: "linkedin", cadence: "2 a week" }],
        }),
      },
      select: { id: true },
    });
    const applied = await applyCmoChange({
      candidateId: applyCandidate.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: manualCandidate.id,
        updatedAt: baseFresh.updatedAt.toISOString(),
      },
    });
    if (!applied.applied) {
      throw new Error(`applyCmoChange failed: ${applied.reason}`);
    }
    const appliedStrategy = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: applyCandidate.id },
      select: { plan: true },
    });
    expect(
      parseMarketingPlan(appliedStrategy.plan)?.calendar.find(
        (item) => item.id === secondOlderX,
      )?.status,
    ).not.toBe("published");
    expect(
      await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: applyCandidate.id,
          provider: "linkedin",
          planning: { path: ["id"], equals: secondOlderX },
          status: "DRAFT",
        },
      }),
    ).toHaveLength(1);
  });

  it("prevents caption-only saveCmoStrategy(part: 'pieces') omitting alsoOn from recreating already-delivered TikTok copies or published primaries", async () => {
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
    const reelDraftWithPubCopy: CmoCalendarEntry = {
      ...entry("reel-cap-edit", 4, "instagram", "Reel with delivered TikTok"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Show the instant onboarding flow in twenty seconds.",
      alsoOn: ["tiktok"],
    };
    const reelAlreadyPublished: CmoCalendarEntry = {
      ...entry("reel-pub-primary", 5, "instagram", "Already delivered Reel"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Walk through our customer story in twenty seconds.",
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([reelDraftWithPubCopy, reelAlreadyPublished]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "tiktok", cadence: "2 a week" },
          ],
        }),
      },
    });
    await prisma.socialPost.createMany({
      data: [
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "instagram",
          text: "Original Reel caption.",
          status: "DRAFT",
          scheduledAt: new Date(`${day(4)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "reel-cap-edit",
            title: reelDraftWithPubCopy.title,
            format: "reel",
            shortFormat: "voiceover",
            script: reelDraftWithPubCopy.script,
            alsoOn: ["tiktok"],
            textAuthored: true,
          }),
        },
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "tiktok",
          text: "Already published TikTok copy.",
          status: "PUBLISHED",
          publishedAt: new Date(),
          scheduledAt: new Date(`${day(4)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "reel-cap-edit@tiktok",
            videoOf: "reel-cap-edit",
            title: reelDraftWithPubCopy.title,
            format: "video",
            shortFormat: "voiceover",
            script: reelDraftWithPubCopy.script,
            textAuthored: true,
          }),
        },
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "instagram",
          text: "Already published Reel primary.",
          status: "PUBLISHED",
          publishedAt: new Date(),
          scheduledAt: new Date(`${day(5)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "reel-pub-primary",
            title: reelAlreadyPublished.title,
            format: "reel",
            shortFormat: "voiceover",
            script: reelAlreadyPublished.script,
            textAuthored: true,
          }),
        },
      ],
    });

    // Approve Version B (replaces A): keeps reel-cap-edit DRAFT (0 TikTok drafts),
    // stamps reel-pub-primary as published (0 Instagram drafts for it on B).
    const versionB = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([reelDraftWithPubCopy, reelAlreadyPublished]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "tiktok", cadence: "2 a week" },
          ],
        }),
      },
      select: { id: true },
    });
    await approveMarketingStrategy({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      userId: world.ownerId,
      strategyId: versionB.id,
    });

    // Caption-only saveCmoStrategy(part: "pieces") OMITTING optional `alsoOn`!
    const { alsoOn: _omitted, ...captionOnlyReel } = reelDraftWithPubCopy;
    await saveCmoStrategy(
      { sokoBotId: bot.id },
      {
        calendar: [
          {
            ...captionOnlyReel,
            draft: "Updated Instagram Reel caption without alsoOn field.",
          },
          {
            ...reelAlreadyPublished,
            draft: "Attempted caption edit on already-published primary.",
          },
        ],
      },
      { part: "pieces" },
    );

    // 1. Zero duplicate TikTok drafts created on B.
    expect(
      await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: versionB.id,
          provider: "tiktok",
          status: { not: "CANCELED" },
        },
      }),
    ).toHaveLength(0);

    // 2. Zero duplicate Instagram drafts created for the already-published primary.
    expect(
      await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: versionB.id,
          provider: "instagram",
          planning: { path: ["id"], equals: "reel-pub-primary" },
          status: { not: "CANCELED" },
        },
      }),
    ).toHaveLength(0);

    // 3. The live Instagram draft caption WAS updated cleanly.
    const liveReel = await prisma.socialPost.findFirstOrThrow({
      where: {
        marketingStrategyId: versionB.id,
        provider: "instagram",
        planning: { path: ["id"], equals: "reel-cap-edit" },
        status: "DRAFT",
      },
      select: { text: true },
    });
    expect(liveReel.text).toBe(
      "Updated Instagram Reel caption without alsoOn field.",
    );
  });

  it("creates the replacement YouTube primary AND keeps the draft TikTok copy when moving a failed Instagram Reel via applyCmoChange", async () => {
    const world = await seed();
    const ytSuffix = randomUUID().slice(0, 8);
    await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        status: "active",
        externalAccountId: `yt-${ytSuffix}`,
        composioConnectedAccountId: `ca-yt-${ytSuffix}`,
        activeExternalAccountKey: `youtube:yt-${ytSuffix}`,
        displayName: "YouTube Channel",
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
    });
    const reelBaseEntry: CmoCalendarEntry = {
      ...entry("failed-ig-reel", 5, "instagram", "Product walkthrough"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Walk through the setup in twenty seconds flat.",
      alsoOn: ["tiktok"],
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([reelBaseEntry]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "youtube", cadence: "2 a week" },
            { channel: "tiktok", cadence: "2 a week" },
          ],
        }),
      },
      select: { updatedAt: true },
    });
    const failedIgPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "instagram",
        text: "Failed Instagram Reel.",
        status: "FAILED",
        lastError: "Instagram publish failed",
        scheduledAt: new Date(`${day(5)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "failed-ig-reel",
          title: reelBaseEntry.title,
          format: "reel",
          shortFormat: "voiceover",
          script: reelBaseEntry.script,
          alsoOn: ["tiktok"],
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const draftTiktokCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "tiktok",
        text: "Draft TikTok copy.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(5)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "failed-ig-reel@tiktok",
          videoOf: "failed-ig-reel",
          title: reelBaseEntry.title,
          format: "video",
          shortFormat: "voiceover",
          script: reelBaseEntry.script,
          textAuthored: true,
        }),
      },
      select: { id: true },
    });

    const candidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([
            {
              ...reelBaseEntry,
              channel: "youtube",
              format: "short",
              alsoOn: ["tiktok"],
            },
          ]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "youtube", cadence: "2 a week" },
            { channel: "tiktok", cadence: "2 a week" },
          ],
        }),
      },
      select: { id: true },
    });
    const applied = await applyCmoChange({
      candidateId: candidate.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: baseRow.updatedAt.toISOString(),
      },
    });
    if (!applied.applied) {
      throw new Error(`applyCmoChange failed: ${applied.reason}`);
    }

    // Old failed Instagram post stays on demoted base.
    expect(
      (
        await prisma.socialPost.findUniqueOrThrow({
          where: { id: failedIgPost.id },
          select: { marketingStrategyId: true },
        })
      ).marketingStrategyId,
    ).toBe(world.baseId);

    // Approved candidate has BOTH the new YouTube Short primary AND the kept TikTok copy.
    const ytDrafts = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: candidate.id,
        provider: "youtube",
        planning: { path: ["id"], equals: "failed-ig-reel" },
        status: "DRAFT",
      },
    });
    expect(ytDrafts).toHaveLength(1);
    const ttDrafts = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: candidate.id,
        provider: "tiktok",
        status: "DRAFT",
      },
      select: { id: true },
    });
    expect(ttDrafts.map((row) => row.id)).toEqual([draftTiktokCopy.id]);
  });

  it("detaches ONLY the superseded Studio card on a mixed 2-card Meta carousel ad while preserving the owner-uploaded card", async () => {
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
    const styleRef = "01a1e700-0000-7000-8000-000000000001";
    const oldCarouselEntry: CmoCalendarEntry = {
      id: "meta-mixed-pg",
      date: day(5),
      time: "10:00",
      channel: "meta_ads",
      format: "carousel_ad",
      title: "Launch carousel ad",
      styleReferenceId: styleRef,
      visual: "Product showcase carousel",
      slides: ["Slide one", "Slide two"],
      slideHeadlines: ["Old slide 1", "Old slide 2"],
      draft: "Try our faster workflow today.",
      status: "draft",
    };
    const newCarouselEntry: CmoCalendarEntry = {
      ...oldCarouselEntry,
      slideHeadlines: ["New slide 1", "New slide 2"],
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([newCarouselEntry]),
          channels: [{ channel: "meta_ads", cadence: "2 a week" }],
        }),
      },
    });
    const copyFile = await prisma.fileResource.create({
      data: {
        workspaceId: world.workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "ORGANIZATION",
        sourceId: `marketing/${randomUUID()}.md`,
        ownerUserId: world.ownerId,
        displayName: "meta-mixed-pg.md",
        normalizedName: "meta-mixed-pg.md",
        mimeType: "text/markdown",
        lifecycle: "ACTIVE",
      },
      select: { id: true },
    });
    const ownerCardFile = await prisma.fileResource.create({
      data: {
        workspaceId: world.workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "ORGANIZATION",
        sourceId: `drive/organizations/${world.organizationId}/owner-uploads/${randomUUID()}.png`,
        ownerUserId: world.ownerId,
        displayName: "owner-card-0.png",
        normalizedName: "owner-card-0.png",
        mimeType: "image/png",
        lifecycle: "ACTIVE",
      },
      select: { id: true },
    });
    const oldKey = cmoVisualKey(oldCarouselEntry);
    const oldStudioJob = await prisma.projectImageJob.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        requestedByUserId: world.ownerId,
        kind: "GENERATE",
        model: "test-model",
        prompt: "Old slide 2 studio render",
        settings: jsonInput({ aspectRatio: "1:1" }),
        referenceAssetIds: [],
        status: "SUCCEEDED",
        idempotencyKey: `cmo-media:${world.baseId}:meta-mixed-pg:1:image:${oldKey}:1`,
      },
      select: { id: true },
    });
    await prisma.projectImageAsset.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        jobId: oldStudioJob.id,
        rootId: randomUUID(),
        version: 1,
        model: "test-model",
        prompt: "Old slide 2 studio render",
        settings: jsonInput({ aspectRatio: "1:1" }),
        blobPathname: `studio/${randomUUID()}.png`,
        contentType: "image/png",
        width: 1024,
        height: 1024,
        bytes: 1234,
        checksum: "oldcard2",
      },
    });
    const studioFileName = studioAssetFileName(
      "Old slide 2 studio render",
      oldStudioJob.id,
      "image/png",
    );
    const oldStudioCardFile = await prisma.fileResource.create({
      data: {
        workspaceId: world.workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "ORGANIZATION",
        sourceId: ownerDrivePathname({
          organizationId: world.organizationId,
          userId: world.ownerId,
          folder: IMAGE_STUDIO_DRIVE_FOLDER,
          name: studioFileName,
        }),
        ownerUserId: world.ownerId,
        displayName: studioFileName,
        normalizedName: studioFileName,
        mimeType: "image/png",
        lifecycle: "ACTIVE",
      },
      select: { id: true },
    });
    await prisma.marketingStrategyFile.create({
      data: {
        marketingStrategyId: world.baseId,
        entryId: "meta-mixed-pg",
        fileResourceId: copyFile.id,
        mediaFileIds: [ownerCardFile.id, oldStudioCardFile.id],
      },
    });

    const cuso = await findCusoForBot(bot.id);
    expect(cuso).not.toBeNull();
    const cusoFilesSvc = await import("@/services/cuso-project-files.service");
    const jobsSvc = await import("@/services/image-studio-jobs.service");
    const catalogSvc = await import("@/lib/image-studio/fal-catalog-refresh");
    const cusoDriveSpy = vi.spyOn(cusoFilesSvc, "cusoDrive").mockResolvedValue({
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      projectId: world.projectId,
    });
    const createImageJobSpy = vi
      .spyOn(jobsSvc, "createImageJob")
      .mockResolvedValue({ id: randomUUID() } as never);
    const catalogSpy = vi
      .spyOn(catalogSvc, "ensureImageCatalogFresh")
      .mockResolvedValue(undefined);

    try {
      const prod = await readCmoProduction(cuso!, {
        connected: new Set(["x"]),
        subscribed: true,
        now: new Date(),
      });
      const piece = prod.pieces.find((item) => item.id === "meta-mixed-pg");
      expect(piece?.media).toEqual([ownerCardFile.id, oldStudioCardFile.id]);
      await advanceCmoMedia(
        {
          cuso: cuso!,
          versionId: world.baseId,
          connected: new Set(["x"]),
        },
        [piece!],
      );
      const afterSweep = await prisma.marketingStrategyFile.findUniqueOrThrow({
        where: {
          marketingStrategyId_entryId: {
            marketingStrategyId: world.baseId,
            entryId: "meta-mixed-pg",
          },
        },
        select: { mediaFileIds: true },
      });
      expect(afterSweep.mediaFileIds).toEqual([ownerCardFile.id]);
      expect(createImageJobSpy).toHaveBeenCalledTimes(1);
      expect(createImageJobSpy.mock.calls[0]?.[0]).toMatchObject({
        idempotencyKey: `cmo-media:${world.baseId}:meta-mixed-pg:1:image:${cmoVisualKey(newCarouselEntry)}:1`,
      });
    } finally {
      cusoDriveSpy.mockRestore();
      createImageJobSpy.mockRestore();
      catalogSpy.mockRestore();
    }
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

  it("promotes a YouTube copy cleanly after a failed Instagram Reel: zero dupes when published, preserves caption and 2nd channel when draft", async () => {
    const world = await seed();
    await prisma.socialPost.deleteMany({
      where: { marketingStrategyId: world.baseId },
    });
    const ytSuffix1 = randomUUID().slice(0, 8);
    const ytSuffix2 = randomUUID().slice(0, 8);
    await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        status: "active",
        externalAccountId: `yt1-${ytSuffix1}`,
        composioConnectedAccountId: `ca-yt1-${ytSuffix1}`,
        activeExternalAccountKey: `youtube:yt1-${ytSuffix1}`,
        displayName: "YouTube Primary Channel",
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(Date.now() - 10_000),
      },
    });
    const ytChannel2 = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        status: "active",
        externalAccountId: `yt2-${ytSuffix2}`,
        composioConnectedAccountId: `ca-yt2-${ytSuffix2}`,
        activeExternalAccountKey: `youtube:yt2-${ytSuffix2}`,
        displayName: "YouTube Brand Channel 2",
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });

    const reelPubYt: CmoCalendarEntry = {
      ...entry("reel-promote-pub", 5, "instagram", "Published YT copy demo"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Walk through the setup in twenty seconds flat.",
      alsoOn: ["youtube"],
    };
    const reelDraftYt: CmoCalendarEntry = {
      ...entry("reel-promote-draft", 6, "instagram", "Draft YT copy demo"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Show the faster workflow in twenty seconds.",
      draft: "Inherited Instagram Reel draft caption.",
      alsoOn: ["youtube"],
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([reelPubYt, reelDraftYt]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "youtube", cadence: "2 a week" },
          ],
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
          provider: "instagram",
          text: "Failed IG Reel 1.",
          status: "FAILED",
          lastError: "IG publish failed",
          scheduledAt: new Date(`${day(5)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "reel-promote-pub",
            title: reelPubYt.title,
            format: "reel",
            shortFormat: "voiceover",
            script: reelPubYt.script,
            alsoOn: ["youtube"],
            textAuthored: true,
          }),
        },
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "youtube",
          socialConnectionId: ytChannel2.id,
          text: "Already published YouTube Short.",
          status: "PUBLISHED",
          publishedAt: new Date(),
          scheduledAt: new Date(`${day(5)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "reel-promote-pub@youtube",
            videoOf: "reel-promote-pub",
            title: reelPubYt.title,
            format: "short",
            shortFormat: "voiceover",
            script: reelPubYt.script,
            textAuthored: true,
          }),
        },
        {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "instagram",
          text: "Failed IG Reel 2.",
          status: "FAILED",
          lastError: "IG publish failed",
          scheduledAt: new Date(`${day(6)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "reel-promote-draft",
            title: reelDraftYt.title,
            format: "reel",
            shortFormat: "voiceover",
            script: reelDraftYt.script,
            alsoOn: ["youtube"],
            textAuthored: true,
          }),
        },
      ],
    });
    const ytUploadedMp4 = [
      {
        pathname: `drive/organizations/${world.organizationId}/owner-uploads/short-v2.mp4`,
        fileUrl: "https://blob.example/short-v2.mp4",
        name: "short-v2.mp4",
        size: 4096,
        mimeType: "video/mp4",
        kind: "video",
      },
    ];
    const authoredYtCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "youtube",
        socialConnectionId: ytChannel2.id,
        text: "Owner authored caption for YouTube channel 2.",
        firstComment: "Check the pinned guide in the description!",
        media: jsonInput(ytUploadedMp4),
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "reel-promote-draft@youtube",
          videoOf: "reel-promote-draft",
          title: reelDraftYt.title,
          format: "short",
          shortFormat: "voiceover",
          script: reelDraftYt.script,
          textAuthored: true,
        }),
      },
      select: { id: true },
    });

    const candidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([
            {
              ...reelPubYt,
              channel: "youtube",
              format: "short",
              alsoOn: [],
            },
            {
              ...reelDraftYt,
              channel: "youtube",
              format: "short",
              alsoOn: [],
            },
          ]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "youtube", cadence: "2 a week" },
          ],
        }),
      },
      select: { id: true },
    });
    const applied = await applyCmoChange({
      candidateId: candidate.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: baseRow.updatedAt.toISOString(),
      },
    });
    if (!applied.applied) {
      throw new Error(`applyCmoChange failed: ${applied.reason}`);
    }

    // 2a: Published YouTube copy stamped published on candidate, ZERO duplicate YouTube drafts!
    const approvedStrategy = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: candidate.id },
      select: { plan: true },
    });
    expect(
      parseMarketingPlan(approvedStrategy.plan)?.calendar.find(
        (item) => item.id === "reel-promote-pub",
      )?.status,
    ).toBe("published");
    expect(
      await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: candidate.id,
          provider: "youtube",
          planning: { path: ["id"], equals: "reel-promote-pub" },
          status: { not: "CANCELED" },
        },
      }),
    ).toHaveLength(0);

    // 2b / Finding 3: Draft YouTube copy is promoted IN PLACE — preserving its
    // row ID, selected 2nd YouTube channel, uploaded MP4 media, firstComment,
    // and authored YouTube caption (never replaced by the inherited Instagram draft!).
    const promotedDrafts = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: candidate.id,
        provider: "youtube",
        planning: { path: ["id"], equals: "reel-promote-draft" },
        status: "DRAFT",
      },
      select: {
        id: true,
        socialConnectionId: true,
        text: true,
        firstComment: true,
        media: true,
        planning: true,
      },
    });
    expect(promotedDrafts).toHaveLength(1);
    expect(promotedDrafts[0]?.id).toBe(authoredYtCopy.id);
    expect(promotedDrafts[0]?.socialConnectionId).toBe(ytChannel2.id);
    expect(promotedDrafts[0]?.text).toBe(
      "Owner authored caption for YouTube channel 2.",
    );
    expect(promotedDrafts[0]?.firstComment).toBe(
      "Check the pinned guide in the description!",
    );
    expect(promotedDrafts[0]?.media).toEqual(ytUploadedMp4);
    expect(promotedDrafts[0]?.planning).toMatchObject({
      id: "reel-promote-draft",
      format: "short",
      textAuthored: true,
    });
    expect(
      (promotedDrafts[0]?.planning as { videoOf?: string } | null)?.videoOf,
    ).toBeUndefined();
  });

  it("plans a newly added YouTube alsoOn destination during manual approveMarketingStrategy on an already-published Instagram Reel", async () => {
    const world = await seed();
    await prisma.socialPost.deleteMany({
      where: { marketingStrategyId: world.baseId },
    });
    const reelPublished: CmoCalendarEntry = {
      ...entry("reel-pub-add-yt", 5, "instagram", "Published Reel"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Walk through our onboarding flow in twenty seconds.",
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([reelPublished]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "youtube", cadence: "2 a week" },
          ],
        }),
      },
    });
    await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "instagram",
        text: "Published Instagram Reel.",
        status: "PUBLISHED",
        publishedAt: new Date(),
        scheduledAt: new Date(`${day(5)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "reel-pub-add-yt",
          title: reelPublished.title,
          format: "reel",
          shortFormat: "voiceover",
          script: reelPublished.script,
          textAuthored: true,
        }),
      },
    });

    const candidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([
            {
              ...reelPublished,
              alsoOn: ["youtube"],
            },
          ]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "youtube", cadence: "2 a week" },
          ],
        }),
      },
      select: { id: true },
    });
    await approveMarketingStrategy({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      userId: world.ownerId,
      strategyId: candidate.id,
    });

    const approvedStrategy = await prisma.marketingStrategy.findUniqueOrThrow({
      where: { id: candidate.id },
      select: { plan: true },
    });
    expect(
      parseMarketingPlan(approvedStrategy.plan)?.calendar.find(
        (item) => item.id === "reel-pub-add-yt",
      )?.status,
    ).toBe("published");
    // ZERO duplicate Instagram primary drafts on candidate.
    expect(
      await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: candidate.id,
          provider: "instagram",
          status: { not: "CANCELED" },
        },
      }),
    ).toHaveLength(0);
    // ONE newly created YouTube Short copy draft on candidate!
    const ytCopies = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: candidate.id,
        provider: "youtube",
        status: "DRAFT",
      },
      select: { planning: true },
    });
    expect(ytCopies).toHaveLength(1);
    expect(ytCopies[0]?.planning).toMatchObject({
      id: "reel-pub-add-yt@youtube",
      videoOf: "reel-pub-add-yt",
      format: "short",
    });
  });

  it("persists detached mixed-carousel cover slot across a capacity-limited wake in Postgres so the next wake dispatches slot 0", async () => {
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
    const styleRef = "01a1e700-0000-7000-8000-000000000001";
    const oldCarouselEntry: CmoCalendarEntry = {
      id: "meta-cap-pg",
      date: day(5),
      time: "10:00",
      channel: "meta_ads",
      format: "carousel_ad",
      title: "Launch carousel ad",
      styleReferenceId: styleRef,
      visual: "Product showcase carousel",
      slides: ["Slide one", "Slide two"],
      slideHeadlines: ["Old cover", "Old slide 2"],
      draft: "Try our faster workflow today.",
      status: "draft",
    };
    const newCarouselEntry: CmoCalendarEntry = {
      ...oldCarouselEntry,
      slideHeadlines: ["New cover", "New slide 2"],
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([newCarouselEntry]),
          channels: [{ channel: "meta_ads", cadence: "2 a week" }],
        }),
      },
    });
    const copyFile = await prisma.fileResource.create({
      data: {
        workspaceId: world.workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "ORGANIZATION",
        sourceId: `marketing/${randomUUID()}.md`,
        ownerUserId: world.ownerId,
        displayName: "meta-cap-pg.md",
        normalizedName: "meta-cap-pg.md",
        mimeType: "text/markdown",
        lifecycle: "ACTIVE",
      },
      select: { id: true },
    });
    const ownerCard1 = await prisma.fileResource.create({
      data: {
        workspaceId: world.workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "ORGANIZATION",
        sourceId: `drive/organizations/${world.organizationId}/owner-uploads/${randomUUID()}.png`,
        ownerUserId: world.ownerId,
        displayName: "owner-card-1.png",
        normalizedName: "owner-card-1.png",
        mimeType: "image/png",
        lifecycle: "ACTIVE",
      },
      select: { id: true },
    });
    const oldKey = cmoVisualKey(oldCarouselEntry);
    const oldStudioJob0 = await prisma.projectImageJob.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        requestedByUserId: world.ownerId,
        kind: "GENERATE",
        model: "test-model",
        prompt: "Old cover studio render",
        error: "Style passed: logo top-left",
        settings: jsonInput({ aspectRatio: "1:1" }),
        referenceAssetIds: [],
        status: "SUCCEEDED",
        idempotencyKey: `cmo-media:${world.baseId}:meta-cap-pg:0:image:${oldKey}:1`,
      },
      select: { id: true },
    });
    await prisma.projectImageAsset.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        jobId: oldStudioJob0.id,
        rootId: randomUUID(),
        version: 1,
        model: "test-model",
        prompt: "Old cover studio render",
        settings: jsonInput({ aspectRatio: "1:1" }),
        blobPathname: `studio/${randomUUID()}.png`,
        contentType: "image/png",
        width: 1024,
        height: 1024,
        bytes: 1234,
        checksum: "oldcover0",
      },
    });
    const studioFileName = studioAssetFileName(
      "Old cover studio render",
      oldStudioJob0.id,
      "image/png",
    );
    const oldStudioCard0 = await prisma.fileResource.create({
      data: {
        workspaceId: world.workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "ORGANIZATION",
        sourceId: ownerDrivePathname({
          organizationId: world.organizationId,
          userId: world.ownerId,
          folder: IMAGE_STUDIO_DRIVE_FOLDER,
          name: studioFileName,
        }),
        ownerUserId: world.ownerId,
        displayName: studioFileName,
        normalizedName: studioFileName,
        mimeType: "image/png",
        lifecycle: "ACTIVE",
      },
      select: { id: true },
    });
    await prisma.marketingStrategyFile.create({
      data: {
        marketingStrategyId: world.baseId,
        entryId: "meta-cap-pg",
        fileResourceId: copyFile.id,
        mediaFileIds: [oldStudioCard0.id, ownerCard1.id],
      },
    });
    // Fill project concurrency to capacity (12 RUNNING jobs) for Pass 1.
    const fillerJobs = await prisma.projectImageJob.createManyAndReturn({
      data: Array.from({ length: 12 }, (_, idx) => ({
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        requestedByUserId: world.ownerId,
        kind: "GENERATE" as const,
        model: "test-model",
        prompt: `Busy job ${idx}`,
        settings: jsonInput({ aspectRatio: "1:1" }),
        referenceAssetIds: [],
        status: "RUNNING" as const,
        idempotencyKey: `busy-filler:${world.baseId}:${idx}`,
      })),
      select: { id: true },
    });

    const cuso = await findCusoForBot(bot.id);
    expect(cuso).not.toBeNull();
    const cusoFilesSvc = await import("@/services/cuso-project-files.service");
    const jobsSvc = await import("@/services/image-studio-jobs.service");
    const catalogSvc = await import("@/lib/image-studio/fal-catalog-refresh");
    const cusoDriveSpy = vi.spyOn(cusoFilesSvc, "cusoDrive").mockResolvedValue({
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      projectId: world.projectId,
    });
    const createImageJobSpy = vi
      .spyOn(jobsSvc, "createImageJob")
      .mockResolvedValue({ id: randomUUID() } as never);
    const catalogSpy = vi
      .spyOn(catalogSvc, "ensureImageCatalogFresh")
      .mockResolvedValue(undefined);

    try {
      // Pass 1 (at capacity): detaches old slot 0, keeps ownerCard1, starts 0 jobs.
      const prodPass1 = await readCmoProduction(cuso!, {
        connected: new Set(["x"]),
        subscribed: true,
        now: new Date(),
      });
      const piecePass1 = prodPass1.pieces.find(
        (item) => item.id === "meta-cap-pg",
      );
      await advanceCmoMedia(
        {
          cuso: cuso!,
          versionId: world.baseId,
          connected: new Set(["x"]),
        },
        [piecePass1!],
      );
      expect(
        (
          await prisma.marketingStrategyFile.findUniqueOrThrow({
            where: {
              marketingStrategyId_entryId: {
                marketingStrategyId: world.baseId,
                entryId: "meta-cap-pg",
              },
            },
            select: { mediaFileIds: true },
          })
        ).mediaFileIds,
      ).toEqual([ownerCard1.id]);
      expect(createImageJobSpy).not.toHaveBeenCalled();
      // Finding 6: detachment metadata lives in settings JSON; error verdict stays intact!
      const detachedJobRow = await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: oldStudioJob0.id },
        select: { error: true, settings: true },
      });
      expect(detachedJobRow.error).toBe("Style passed: logo top-left");
      expect(detachedJobRow.settings).toEqual({
        aspectRatio: "1:1",
        cmoDetachedForKey: cmoVisualKey(newCarouselEntry),
        cmoDetachedMedia: [ownerCard1.id],
      });

      // Free Studio capacity; Pass 2 MUST dispatch slot 0 (cover), NOT slot 1!
      await prisma.projectImageJob.deleteMany({
        where: { id: { in: fillerJobs.map((row) => row.id) } },
      });
      const prodPass2 = await readCmoProduction(cuso!, {
        connected: new Set(["x"]),
        subscribed: true,
        now: new Date(),
      });
      const piecePass2 = prodPass2.pieces.find(
        (item) => item.id === "meta-cap-pg",
      );
      await advanceCmoMedia(
        {
          cuso: cuso!,
          versionId: world.baseId,
          connected: new Set(["x"]),
        },
        [piecePass2!],
      );
      expect(createImageJobSpy).toHaveBeenCalledTimes(1);
      expect(createImageJobSpy.mock.calls[0]?.[0]).toMatchObject({
        idempotencyKey: `cmo-media:${world.baseId}:meta-cap-pg:0:image:${cmoVisualKey(newCarouselEntry)}:1`,
      });
    } finally {
      cusoDriveSpy.mockRestore();
      createImageJobSpy.mockRestore();
      catalogSpy.mockRestore();
    }
  });

  it("keeps an outgoing-month PUBLISHING lease on the old month and plans the new month independently (manual + chat)", async () => {
    const world = await seed();
    const nextMonthDate = (dayOfMonth: number) => {
      const now = new Date();
      const target = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, dayOfMonth),
      );
      return {
        month: target.toISOString().slice(0, 7),
        date: target.toISOString().slice(0, 10),
      };
    };
    const nextM = nextMonthDate(10);
    const prevMonth = new Date().toISOString().slice(0, 7);

    // Scenario A: Chat applyCmoChange during outgoing-month PUBLISHING lease.
    await prisma.socialPost.deleteMany({
      where: { marketingStrategyId: world.baseId },
    });
    const oldMonthEntry: CmoCalendarEntry = {
      ...entry("monthly-roundup", 5, "x", "Monthly roundup"),
      draft: "Outgoing month roundup.",
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([oldMonthEntry]),
          month: prevMonth,
        }),
      },
      select: { updatedAt: true },
    });
    const leasedOldPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "x",
        socialConnectionId: world.xConnectionId,
        text: "Outgoing month roundup currently publishing.",
        status: "PUBLISHING",
        leaseToken: randomUUID(),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        scheduledAt: new Date(`${day(5)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "monthly-roundup",
          title: oldMonthEntry.title,
          format: "post",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const newMonthEntry: CmoCalendarEntry = {
      id: "monthly-roundup",
      date: nextM.date,
      time: "09:00",
      channel: "x",
      format: "post",
      title: "Monthly roundup",
      draft: "Brand new next-month roundup caption.",
      status: "idea",
    };
    const chatCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([newMonthEntry]),
          month: nextM.month,
        }),
      },
      select: { id: true },
    });
    const applied = await applyCmoChange({
      candidateId: chatCandidate.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: baseRow.updatedAt.toISOString(),
      },
    });
    if (!applied.applied) {
      throw new Error(`applyCmoChange failed: ${applied.reason}`);
    }
    expect(applied.receipts).toHaveLength(1);
    expect(applied.refused).toHaveLength(0);
    // Outgoing lease stayed on world.baseId!
    expect(
      await prisma.socialPost.findUniqueOrThrow({
        where: { id: leasedOldPost.id },
        select: { marketingStrategyId: true, status: true },
      }),
    ).toEqual({
      marketingStrategyId: world.baseId,
      status: "PUBLISHING",
    });
    // Next month got its own fresh DRAFT!
    const chatNewDrafts = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: chatCandidate.id,
        provider: "x",
        planning: { path: ["id"], equals: "monthly-roundup" },
        status: "DRAFT",
      },
      select: { text: true },
    });
    expect(chatNewDrafts).toHaveLength(1);
    expect(chatNewDrafts[0]?.text).toBe(
      "Brand new next-month roundup caption.",
    );

    // Scenario B: Manual approveMarketingStrategy during outgoing-month PUBLISHING lease.
    const manualWorld = await seed();
    await prisma.socialPost.deleteMany({
      where: { marketingStrategyId: manualWorld.baseId },
    });
    await prisma.marketingStrategy.update({
      where: { id: manualWorld.baseId },
      data: {
        plan: jsonInput({
          ...plan([oldMonthEntry]),
          month: prevMonth,
        }),
      },
    });
    const leasedManualOld = await prisma.socialPost.create({
      data: {
        projectId: manualWorld.projectId,
        workspaceId: manualWorld.workspaceId,
        marketingStrategyId: manualWorld.baseId,
        provider: "x",
        socialConnectionId: manualWorld.xConnectionId,
        text: "Outgoing month roundup currently publishing.",
        status: "PUBLISHING",
        leaseToken: randomUUID(),
        leaseExpiresAt: new Date(Date.now() + 60_000),
        scheduledAt: new Date(`${day(5)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: manualWorld.ownerId,
        planning: jsonInput({
          id: "monthly-roundup",
          title: oldMonthEntry.title,
          format: "post",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const manualCandidate = await prisma.marketingStrategy.create({
      data: {
        projectId: manualWorld.projectId,
        plan: jsonInput({
          ...plan([newMonthEntry]),
          month: nextM.month,
        }),
      },
      select: { id: true },
    });
    await approveMarketingStrategy({
      projectId: manualWorld.projectId,
      workspaceId: manualWorld.workspaceId,
      userId: manualWorld.ownerId,
      strategyId: manualCandidate.id,
    });
    expect(
      await prisma.socialPost.findUniqueOrThrow({
        where: { id: leasedManualOld.id },
        select: { marketingStrategyId: true, status: true },
      }),
    ).toEqual({
      marketingStrategyId: manualWorld.baseId,
      status: "PUBLISHING",
    });
    const manualNewDrafts = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: manualCandidate.id,
        provider: "x",
        planning: { path: ["id"], equals: "monthly-roundup" },
        status: "DRAFT",
      },
      select: { text: true },
    });
    expect(manualNewDrafts).toHaveLength(1);
    expect(manualNewDrafts[0]?.text).toBe(
      "Brand new next-month roundup caption.",
    );
  });

  it("checks published delivery symmetrically across role swaps and never lets a published shaped video copy mask an unsent primary (manual + chat)", async () => {
    // Part A: IG Reel + YT Short both PUBLISHED -> swapping to YT primary + alsoOn: ["instagram"]
    // creates ZERO duplicate Instagram drafts under BOTH chat and manual approval!
    const runSwapPublished = async (mode: "chat" | "manual") => {
      const world = await seed();
      await prisma.socialPost.deleteMany({
        where: { marketingStrategyId: world.baseId },
      });
      const baseEntry: CmoCalendarEntry = {
        ...entry("swap-both-pub", 5, "instagram", "Published video pair"),
        format: "reel",
        shortFormat: "voiceover",
        script: "Show the instant onboarding flow in twenty seconds.",
        alsoOn: ["youtube"],
      };
      const baseRow = await prisma.marketingStrategy.update({
        where: { id: world.baseId },
        data: {
          plan: jsonInput({
            ...plan([baseEntry]),
            channels: [
              { channel: "instagram", cadence: "2 a week" },
              { channel: "youtube", cadence: "2 a week" },
            ],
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
            provider: "instagram",
            text: "Published IG Reel.",
            status: "PUBLISHED",
            publishedAt: new Date(),
            scheduledAt: new Date(`${day(5)}T09:00:00Z`),
            timezone: "UTC",
            creatorUserId: world.ownerId,
            planning: jsonInput({
              id: "swap-both-pub",
              title: baseEntry.title,
              format: "reel",
              shortFormat: "voiceover",
              script: baseEntry.script,
              alsoOn: ["youtube"],
              textAuthored: true,
            }),
          },
          {
            projectId: world.projectId,
            workspaceId: world.workspaceId,
            marketingStrategyId: world.baseId,
            provider: "youtube",
            text: "Published YT Short.",
            status: "PUBLISHED",
            publishedAt: new Date(),
            scheduledAt: new Date(`${day(5)}T09:00:00Z`),
            timezone: "UTC",
            creatorUserId: world.ownerId,
            planning: jsonInput({
              id: "swap-both-pub@youtube",
              videoOf: "swap-both-pub",
              title: baseEntry.title,
              format: "short",
              shortFormat: "voiceover",
              script: baseEntry.script,
              textAuthored: true,
            }),
          },
        ],
      });
      const candidate = await prisma.marketingStrategy.create({
        data: {
          projectId: world.projectId,
          plan: jsonInput({
            ...plan([
              {
                ...baseEntry,
                channel: "youtube",
                format: "short",
                alsoOn: ["instagram"],
              },
            ]),
            channels: [
              { channel: "instagram", cadence: "2 a week" },
              { channel: "youtube", cadence: "2 a week" },
            ],
          }),
        },
        select: { id: true },
      });
      if (mode === "chat") {
        const applied = await applyCmoChange({
          candidateId: candidate.id,
          userId: world.ownerId,
          expectedBase: {
            versionId: world.baseId,
            updatedAt: baseRow.updatedAt.toISOString(),
          },
        });
        if (!applied.applied) {
          throw new Error(`applyCmoChange failed: ${applied.reason}`);
        }
      } else {
        await approveMarketingStrategy({
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          userId: world.ownerId,
          strategyId: candidate.id,
        });
      }
      expect(
        await prisma.socialPost.findMany({
          where: {
            marketingStrategyId: candidate.id,
            status: { not: "CANCELED" },
          },
        }),
      ).toHaveLength(0);
    };
    await runSwapPublished("chat");
    await runSwapPublished("manual");

    // Part B: Published shaped copy (`instagram_feed` / `feed_video`) MUST NOT
    // stamp an unsent primary 9:16 Instagram Reel `"published"` or drop it!
    const runShapedCopyIsolation = async (mode: "chat" | "manual") => {
      const world = await seed();
      await prisma.socialPost.deleteMany({
        where: { marketingStrategyId: world.baseId },
      });
      await prisma.sokoBot.create({
        data: {
          workspaceId: world.workspaceId,
          projectId: world.projectId,
          versionId: "cmo-v28-apply",
          name: "Cuso",
        },
      });
      const baseEntry: CmoCalendarEntry = {
        ...entry("shaped-copy-iso", 5, "instagram", "Walkthrough reel"),
        format: "reel",
        shortFormat: "voiceover",
        script: "Walk through our setup in twenty seconds.",
        alsoOn: ["instagram_feed"],
      };
      const baseRow = await prisma.marketingStrategy.update({
        where: { id: world.baseId },
        data: {
          plan: jsonInput({
            ...plan([baseEntry]),
            channels: [{ channel: "instagram", cadence: "2 a week" }],
          }),
        },
        select: { updatedAt: true },
      });
      const unsentReel = await prisma.socialPost.create({
        data: {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "instagram",
          text: "Unsent 9:16 Reel draft.",
          status: "DRAFT",
          scheduledAt: new Date(`${day(5)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "shaped-copy-iso",
            title: baseEntry.title,
            format: "reel",
            shortFormat: "voiceover",
            script: baseEntry.script,
            alsoOn: ["instagram_feed"],
            textAuthored: true,
          }),
        },
        select: { id: true },
      });
      await prisma.socialPost.create({
        data: {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "instagram",
          text: "Published 4:5 feed video copy.",
          status: "PUBLISHED",
          publishedAt: new Date(),
          scheduledAt: new Date(`${day(5)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "shaped-copy-iso@instagram_feed",
            videoOf: "shaped-copy-iso",
            title: baseEntry.title,
            format: "feed_video",
            shortFormat: "voiceover",
            script: baseEntry.script,
            textAuthored: true,
          }),
        },
      });
      const candidate = await prisma.marketingStrategy.create({
        data: {
          projectId: world.projectId,
          plan: jsonInput({
            ...plan([{ ...baseEntry, time: "11:00" }]),
            channels: [{ channel: "instagram", cadence: "2 a week" }],
          }),
        },
        select: { id: true },
      });
      if (mode === "chat") {
        const applied = await applyCmoChange({
          candidateId: candidate.id,
          userId: world.ownerId,
          expectedBase: {
            versionId: world.baseId,
            updatedAt: baseRow.updatedAt.toISOString(),
          },
        });
        if (!applied.applied) {
          throw new Error(`applyCmoChange failed: ${applied.reason}`);
        }
      } else {
        await approveMarketingStrategy({
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          userId: world.ownerId,
          strategyId: candidate.id,
        });
      }
      const approved = await prisma.marketingStrategy.findUniqueOrThrow({
        where: { id: candidate.id },
        select: { plan: true },
      });
      expect(
        parseMarketingPlan(approved.plan)?.calendar.find(
          (item) => item.id === "shaped-copy-iso",
        )?.status,
      ).not.toBe("published");
      const liveReel = await prisma.socialPost.findUniqueOrThrow({
        where: { id: unsentReel.id },
        select: { marketingStrategyId: true, status: true },
      });
      expect(liveReel).toEqual({
        marketingStrategyId: candidate.id,
        status: "DRAFT",
      });
    };
    await runShapedCopyIsolation("chat");
    await runShapedCopyIsolation("manual");
  });

  it("preserves an editable YouTube Short copy in place during manual approveMarketingStrategy when promoted after Instagram Reel failure", async () => {
    const world = await seed();
    await prisma.socialPost.deleteMany({
      where: { marketingStrategyId: world.baseId },
    });
    const ytSuffix1 = randomUUID().slice(0, 8);
    const ytSuffix2 = randomUUID().slice(0, 8);
    await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        status: "active",
        externalAccountId: `yt1-${ytSuffix1}`,
        composioConnectedAccountId: `ca-yt1-${ytSuffix1}`,
        activeExternalAccountKey: `youtube:yt1-${ytSuffix1}`,
        displayName: "YouTube Default Channel",
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(Date.now() - 10_000),
      },
    });
    const ytChannel2 = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        status: "active",
        externalAccountId: `yt2-${ytSuffix2}`,
        composioConnectedAccountId: `ca-yt2-${ytSuffix2}`,
        activeExternalAccountKey: `youtube:yt2-${ytSuffix2}`,
        displayName: "YouTube Brand Channel 2",
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const baseEntry: CmoCalendarEntry = {
      ...entry("manual-promote-yt", 6, "instagram", "Demo video"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Show the faster workflow in twenty seconds.",
      draft: "Inherited Instagram Reel draft caption.",
      alsoOn: ["youtube"],
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([baseEntry]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "youtube", cadence: "2 a week" },
          ],
        }),
      },
    });
    await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "instagram",
        text: "Failed IG Reel.",
        status: "FAILED",
        lastError: "IG publish failed",
        scheduledAt: new Date(`${day(6)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "manual-promote-yt",
          title: baseEntry.title,
          format: "reel",
          shortFormat: "voiceover",
          script: baseEntry.script,
          alsoOn: ["youtube"],
          textAuthored: true,
        }),
      },
    });
    const ytUploadedMp4 = [
      {
        pathname: `drive/organizations/${world.organizationId}/owner-uploads/manual-short.mp4`,
        fileUrl: "https://blob.example/manual-short.mp4",
        name: "manual-short.mp4",
        size: 8192,
        mimeType: "video/mp4",
        kind: "video",
      },
    ];
    const authoredYtCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "youtube",
        socialConnectionId: ytChannel2.id,
        text: "Owner authored YouTube Short caption.",
        firstComment: "Link to docs in the pinned comment!",
        media: jsonInput(ytUploadedMp4),
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "manual-promote-yt@youtube",
          videoOf: "manual-promote-yt",
          title: baseEntry.title,
          format: "short",
          shortFormat: "voiceover",
          script: baseEntry.script,
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const candidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([
            {
              ...baseEntry,
              channel: "youtube",
              format: "short",
              alsoOn: [],
            },
          ]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "youtube", cadence: "2 a week" },
          ],
        }),
      },
      select: { id: true },
    });
    await approveMarketingStrategy({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      userId: world.ownerId,
      strategyId: candidate.id,
    });
    const promoted = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: candidate.id,
        provider: "youtube",
        status: { not: "CANCELED" },
      },
      select: {
        id: true,
        status: true,
        socialConnectionId: true,
        text: true,
        firstComment: true,
        media: true,
        planning: true,
      },
    });
    expect(promoted).toHaveLength(1);
    expect(promoted[0]?.id).toBe(authoredYtCopy.id);
    expect(promoted[0]?.status).toBe("DRAFT");
    expect(promoted[0]?.socialConnectionId).toBe(ytChannel2.id);
    expect(promoted[0]?.text).toBe("Owner authored YouTube Short caption.");
    expect(promoted[0]?.firstComment).toBe(
      "Link to docs in the pinned comment!",
    );
    expect(promoted[0]?.media).toEqual(ytUploadedMp4);
    expect(promoted[0]?.planning).toMatchObject({
      id: "manual-promote-yt",
      format: "short",
      textAuthored: true,
    });
    expect(
      (promoted[0]?.planning as { videoOf?: string } | null)?.videoOf,
    ).toBeUndefined();
  });

  it("cancels a removed unsent alsoOn copy on an already-published primary during manual approveMarketingStrategy instead of orphaning it", async () => {
    const world = await seed();
    await prisma.socialPost.deleteMany({
      where: { marketingStrategyId: world.baseId },
    });
    const reelWithTikTok: CmoCalendarEntry = {
      ...entry(
        "pub-reel-drop-tt",
        6,
        "instagram",
        "Published Reel with TikTok",
      ),
      format: "reel",
      shortFormat: "voiceover",
      script: "Show the instant onboarding flow in twenty seconds.",
      alsoOn: ["tiktok"],
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([reelWithTikTok]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "tiktok", cadence: "2 a week" },
          ],
        }),
      },
    });
    await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "instagram",
        text: "Published IG Reel.",
        status: "PUBLISHED",
        publishedAt: new Date(),
        scheduledAt: new Date(`${day(6)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "pub-reel-drop-tt",
          title: reelWithTikTok.title,
          format: "reel",
          shortFormat: "voiceover",
          script: reelWithTikTok.script,
          alsoOn: ["tiktok"],
          textAuthored: true,
        }),
      },
    });
    const scheduledTikTokCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "tiktok",
        text: "Scheduled TikTok copy to remove.",
        status: "SCHEDULED",
        scheduledAt: new Date(`${day(6)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "pub-reel-drop-tt@tiktok",
          videoOf: "pub-reel-drop-tt",
          title: reelWithTikTok.title,
          format: "video",
          shortFormat: "voiceover",
          script: reelWithTikTok.script,
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    // Candidate V2 has status: "idea" (unstamped!) and drops alsoOn!
    const candidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([
            {
              ...reelWithTikTok,
              status: "idea",
              alsoOn: undefined,
            },
          ]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "tiktok", cadence: "2 a week" },
          ],
        }),
      },
      select: { id: true },
    });
    await approveMarketingStrategy({
      projectId: world.projectId,
      workspaceId: world.workspaceId,
      userId: world.ownerId,
      strategyId: candidate.id,
    });
    // The removed TikTok copy MUST be CANCELED (NOT carried over and orphaned on V2)!
    const reloadedTikTok = await prisma.socialPost.findUniqueOrThrow({
      where: { id: scheduledTikTokCopy.id },
      select: { status: true, marketingStrategyId: true },
    });
    expect(reloadedTikTok.status).toBe("CANCELED");
    expect(reloadedTikTok.marketingStrategyId).toBe(world.baseId);
    expect(
      await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: candidate.id,
          status: { not: "CANCELED" },
        },
      }),
    ).toHaveLength(0);
  });

  it("refuses and rolls back when promoteToPrimary fails Social validation (2,300-char Instagram caption), leaving source YouTube primary and candidate pending (00dd74394a #1)", async () => {
    const world = await seed();
    await prisma.socialPost.deleteMany({
      where: { marketingStrategyId: world.baseId },
    });
    const baseEntry: CmoCalendarEntry = {
      ...entry("refuse-promote-ig", 6, "youtube", "Walkthrough video"),
      format: "short",
      shortFormat: "voiceover",
      script: "Walk through setup in twenty seconds.",
      alsoOn: ["instagram"],
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([baseEntry]),
          channels: [
            { channel: "youtube", cadence: "2 a week" },
            { channel: "instagram", cadence: "2 a week" },
          ],
        }),
      },
      select: { updatedAt: true },
    });
    const ytPrimary = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "youtube",
        text: "Original YouTube Short caption.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "refuse-promote-ig",
          title: baseEntry.title,
          format: "short",
          shortFormat: "voiceover",
          script: baseEntry.script,
          alsoOn: ["instagram"],
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const igCopy = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "instagram",
        text: "Original Instagram Reel caption.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "refuse-promote-ig@instagram",
          videoOf: "refuse-promote-ig",
          title: baseEntry.title,
          format: "reel",
          shortFormat: "voiceover",
          script: baseEntry.script,
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const overLimitCaption = "a".repeat(2_300);
    const candidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([
            {
              ...baseEntry,
              channel: "instagram",
              format: "reel",
              date: day(8),
              draft: overLimitCaption,
              alsoOn: [],
            },
          ]),
          channels: [
            { channel: "youtube", cadence: "2 a week" },
            { channel: "instagram", cadence: "2 a week" },
          ],
        }),
      },
      select: { id: true },
    });
    const outcome = await applyCmoChange({
      candidateId: candidate.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: baseRow.updatedAt.toISOString(),
      },
    });
    expect(outcome.applied).toBe(false);
    if (!outcome.applied) {
      expect(outcome.reason).toContain("2,200");
    }
    // Candidate remains unapproved/pending; base remains approved!
    const [baseAfter, candAfter, ytAfter, igAfter] = await Promise.all([
      prisma.marketingStrategy.findUniqueOrThrow({
        where: { id: world.baseId },
        select: { approvedAt: true },
      }),
      prisma.marketingStrategy.findUniqueOrThrow({
        where: { id: candidate.id },
        select: { approvedAt: true },
      }),
      prisma.socialPost.findUniqueOrThrow({
        where: { id: ytPrimary.id },
        select: { status: true, marketingStrategyId: true, text: true },
      }),
      prisma.socialPost.findUniqueOrThrow({
        where: { id: igCopy.id },
        select: {
          status: true,
          marketingStrategyId: true,
          text: true,
          scheduledAt: true,
          planning: true,
        },
      }),
    ]);
    expect(baseAfter.approvedAt).not.toBeNull();
    expect(candAfter.approvedAt).toBeNull();
    // YouTube primary was NEVER canceled and stays on base!
    expect(ytAfter).toEqual({
      status: "DRAFT",
      marketingStrategyId: world.baseId,
      text: "Original YouTube Short caption.",
    });
    // Instagram copy stays intact at its original date, caption, and videoOf link!
    expect(igAfter.status).toBe("DRAFT");
    expect(igAfter.marketingStrategyId).toBe(world.baseId);
    expect(igAfter.text).toBe("Original Instagram Reel caption.");
    expect(igAfter.scheduledAt?.toISOString()).toBe(`${day(6)}T09:00:00.000Z`);
    expect(igAfter.planning).toMatchObject({
      id: "refuse-promote-ig@instagram",
      videoOf: "refuse-promote-ig",
    });
  });

  it("demotes an editable Instagram Reel in place via chat applyCmoChange when moving to YouTube with no existing YouTube copy (00dd74394a #2)", async () => {
    const world = await seed();
    await prisma.socialPost.deleteMany({
      where: { marketingStrategyId: world.baseId },
    });
    const igSuffix = randomUUID().slice(0, 8);
    const ytSuffix = randomUUID().slice(0, 8);
    const igConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "instagram",
        status: "active",
        externalAccountId: `ig-${igSuffix}`,
        composioConnectedAccountId: `ca-ig-${igSuffix}`,
        activeExternalAccountKey: `instagram:ig-${igSuffix}`,
        displayName: "Instagram Brand Account",
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const ytConn = await prisma.projectSocialConnection.create({
      data: {
        projectId: world.projectId,
        provider: "youtube",
        status: "active",
        externalAccountId: `yt-${ytSuffix}`,
        composioConnectedAccountId: `ca-yt-${ytSuffix}`,
        activeExternalAccountKey: `youtube:yt-${ytSuffix}`,
        displayName: "YouTube Channel",
        connectorUserId: `sokosumi:user:${world.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const baseEntry: CmoCalendarEntry = {
      ...entry("chat-demote-ig", 6, "instagram", "Product walkthrough"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Walk through setup in twenty seconds.",
    };
    const baseRow = await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([baseEntry]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "youtube", cadence: "2 a week" },
          ],
        }),
      },
      select: { updatedAt: true },
    });
    const igMp4 = [
      {
        pathname: `drive/organizations/${world.organizationId}/owner-uploads/ig-reel.mp4`,
        fileUrl: "https://blob.example/ig-reel.mp4",
        name: "ig-reel.mp4",
        size: 8192,
        mimeType: "video/mp4",
        kind: "video",
      },
    ];
    const igPrimary = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "instagram",
        socialConnectionId: igConn.id,
        text: "Authored Instagram Reel caption.",
        firstComment: "Instagram first comment link!",
        media: jsonInput(igMp4),
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        planning: jsonInput({
          id: "chat-demote-ig",
          title: baseEntry.title,
          format: "reel",
          shortFormat: "voiceover",
          script: baseEntry.script,
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const candidate = await prisma.marketingStrategy.create({
      data: {
        projectId: world.projectId,
        plan: jsonInput({
          ...plan([
            {
              ...baseEntry,
              channel: "youtube",
              format: "short",
              alsoOn: ["instagram"],
            },
          ]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "youtube", cadence: "2 a week" },
          ],
        }),
      },
      select: { id: true },
    });
    const applied = await applyCmoChange({
      candidateId: candidate.id,
      userId: world.ownerId,
      expectedBase: {
        versionId: world.baseId,
        updatedAt: baseRow.updatedAt.toISOString(),
      },
    });
    if (!applied.applied) {
      throw new Error(`applyCmoChange failed: ${applied.reason}`);
    }
    const activePosts = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: candidate.id,
        status: { not: "CANCELED" },
      },
      select: {
        id: true,
        provider: true,
        socialConnectionId: true,
        text: true,
        firstComment: true,
        media: true,
        planning: true,
      },
    });
    expect(activePosts).toHaveLength(2);
    const ytPost = activePosts.find((p) => p.provider === "youtube");
    const igDemoted = activePosts.find((p) => p.provider === "instagram");
    expect(ytPost?.socialConnectionId).toBe(ytConn.id);
    expect(ytPost?.planning).toMatchObject({
      id: "chat-demote-ig",
      format: "short",
      alsoOn: ["instagram"],
    });
    // Instagram Reel was demoted IN PLACE preserving ID, account, caption, MP4, and firstComment!
    expect(igDemoted?.id).toBe(igPrimary.id);
    expect(igDemoted?.socialConnectionId).toBe(igConn.id);
    expect(igDemoted?.text).toBe("Authored Instagram Reel caption.");
    expect(igDemoted?.firstComment).toBe("Instagram first comment link!");
    expect(igDemoted?.media).toEqual(igMp4);
    expect(igDemoted?.planning).toMatchObject({
      id: "chat-demote-ig@instagram",
      videoOf: "chat-demote-ig",
      format: "reel",
      textAuthored: true,
    });
  });

  it("reserves an actively PUBLISHING same-month YouTube copy symmetrically on role change without creating a duplicate draft or stamping published (manual + chat, 00dd74394a #3)", async () => {
    const runPublishingRoleChange = async (mode: "chat" | "manual") => {
      const world = await seed();
      await prisma.socialPost.deleteMany({
        where: { marketingStrategyId: world.baseId },
      });
      const baseEntry: CmoCalendarEntry = {
        ...entry("pub-lease-promote-yt", 6, "instagram", "In-flight video"),
        format: "reel",
        shortFormat: "voiceover",
        script: "Show the instant onboarding flow in twenty seconds.",
        alsoOn: ["youtube"],
      };
      const baseRow = await prisma.marketingStrategy.update({
        where: { id: world.baseId },
        data: {
          plan: jsonInput({
            ...plan([baseEntry]),
            channels: [
              { channel: "instagram", cadence: "2 a week" },
              { channel: "youtube", cadence: "2 a week" },
            ],
          }),
        },
        select: { updatedAt: true },
      });
      await prisma.socialPost.create({
        data: {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "instagram",
          text: "Failed IG Reel.",
          status: "FAILED",
          lastError: "IG publish failed",
          scheduledAt: new Date(`${day(6)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "pub-lease-promote-yt",
            title: baseEntry.title,
            format: "reel",
            shortFormat: "voiceover",
            script: baseEntry.script,
            alsoOn: ["youtube"],
            textAuthored: true,
          }),
        },
      });
      const leasingYt = await prisma.socialPost.create({
        data: {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          marketingStrategyId: world.baseId,
          provider: "youtube",
          text: "Currently publishing YouTube Short.",
          status: "PUBLISHING",
          leaseToken: randomUUID(),
          leaseExpiresAt: new Date(Date.now() + 60_000),
          scheduledAt: new Date(`${day(6)}T09:00:00Z`),
          timezone: "UTC",
          creatorUserId: world.ownerId,
          planning: jsonInput({
            id: "pub-lease-promote-yt@youtube",
            videoOf: "pub-lease-promote-yt",
            title: baseEntry.title,
            format: "short",
            shortFormat: "voiceover",
            script: baseEntry.script,
            textAuthored: true,
          }),
        },
        select: { id: true },
      });
      const candidate = await prisma.marketingStrategy.create({
        data: {
          projectId: world.projectId,
          plan: jsonInput({
            ...plan([
              {
                ...baseEntry,
                channel: "youtube",
                format: "short",
                alsoOn: [],
              },
            ]),
            channels: [
              { channel: "instagram", cadence: "2 a week" },
              { channel: "youtube", cadence: "2 a week" },
            ],
          }),
        },
        select: { id: true },
      });
      if (mode === "chat") {
        const applied = await applyCmoChange({
          candidateId: candidate.id,
          userId: world.ownerId,
          expectedBase: {
            versionId: world.baseId,
            updatedAt: baseRow.updatedAt.toISOString(),
          },
        });
        if (!applied.applied) {
          throw new Error(`applyCmoChange failed: ${applied.reason}`);
        }
      } else {
        await approveMarketingStrategy({
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          userId: world.ownerId,
          strategyId: candidate.id,
        });
      }
      // Exactly ONE active YouTube row (the original PUBLISHING lease), ZERO duplicate drafts!
      const ytPosts = await prisma.socialPost.findMany({
        where: {
          marketingStrategyId: candidate.id,
          provider: "youtube",
          status: { not: "CANCELED" },
        },
        select: { id: true, status: true },
      });
      expect(ytPosts).toEqual([{ id: leasingYt.id, status: "PUBLISHING" }]);
      // And calendar entry is NOT falsely stamped "published" while still PUBLISHING!
      const approved = await prisma.marketingStrategy.findUniqueOrThrow({
        where: { id: candidate.id },
        select: { plan: true },
      });
      expect(
        parseMarketingPlan(approved.plan)?.calendar.find(
          (item) => item.id === "pub-lease-promote-yt",
        )?.status,
      ).not.toBe("published");
    };
    await runPublishingRoleChange("chat");
    await runPublishingRoleChange("manual");
  });

  it("reconciles scheduled caption + date edits AND separates cross-month scheduled recurring posts during manual approveMarketingStrategy (00dd74394a #4a/#4b)", async () => {
    // 4a: Promoting a SCHEDULED YouTube Short with an explicit new caption + new
    // date returns it to DRAFT with the requested caption and new scheduledAt
    // while keeping its ID, 2nd channel, uploaded MP4, and firstComment!
    const worldA = await seed();
    await prisma.socialPost.deleteMany({
      where: { marketingStrategyId: worldA.baseId },
    });
    const ytSuffix = randomUUID().slice(0, 8);
    const ytConn2 = await prisma.projectSocialConnection.create({
      data: {
        projectId: worldA.projectId,
        provider: "youtube",
        status: "active",
        externalAccountId: `yt4a-${ytSuffix}`,
        composioConnectedAccountId: `ca-yt4a-${ytSuffix}`,
        activeExternalAccountKey: `youtube:yt4a-${ytSuffix}`,
        displayName: "YouTube Channel 2",
        connectorUserId: `sokosumi:user:${worldA.ownerId}`,
        connectedAt: new Date(),
      },
      select: { id: true },
    });
    const base4a: CmoCalendarEntry = {
      ...entry("sched-promote-yt", 3, "instagram", "Scheduled promo video"),
      format: "reel",
      shortFormat: "voiceover",
      script: "Show the instant onboarding flow in twenty seconds.",
      alsoOn: ["youtube"],
    };
    await prisma.marketingStrategy.update({
      where: { id: worldA.baseId },
      data: {
        plan: jsonInput({
          ...plan([base4a]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "youtube", cadence: "2 a week" },
          ],
        }),
      },
    });
    const ytMp4 = [
      {
        pathname: `drive/organizations/${worldA.organizationId}/owner-uploads/sched-short.mp4`,
        fileUrl: "https://blob.example/sched-short.mp4",
        name: "sched-short.mp4",
        size: 4096,
        mimeType: "video/mp4",
        kind: "video",
      },
    ];
    const scheduledYtCopy = await prisma.socialPost.create({
      data: {
        projectId: worldA.projectId,
        workspaceId: worldA.workspaceId,
        marketingStrategyId: worldA.baseId,
        provider: "youtube",
        socialConnectionId: ytConn2.id,
        text: "Old scheduled YouTube caption.",
        firstComment: "Pinned docs link!",
        media: jsonInput(ytMp4),
        status: "SCHEDULED",
        scheduledAt: new Date(`${day(3)}T09:00:00Z`),
        scheduledByUserId: worldA.ownerId,
        nextAttemptAt: new Date(`${day(3)}T09:00:00Z`),
        timezone: "UTC",
        creatorUserId: worldA.ownerId,
        planning: jsonInput({
          id: "sched-promote-yt@youtube",
          videoOf: "sched-promote-yt",
          title: base4a.title,
          format: "short",
          shortFormat: "voiceover",
          script: base4a.script,
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const cand4a = await prisma.marketingStrategy.create({
      data: {
        projectId: worldA.projectId,
        plan: jsonInput({
          ...plan([
            {
              ...base4a,
              channel: "youtube",
              format: "short",
              date: day(7),
              time: "14:00",
              draft: "Updated YouTube Short caption for day 7!",
              alsoOn: [],
            },
          ]),
          channels: [
            { channel: "instagram", cadence: "2 a week" },
            { channel: "youtube", cadence: "2 a week" },
          ],
        }),
      },
      select: { id: true },
    });
    await approveMarketingStrategy({
      projectId: worldA.projectId,
      workspaceId: worldA.workspaceId,
      userId: worldA.ownerId,
      strategyId: cand4a.id,
    });
    const promoted4a = await prisma.socialPost.findUniqueOrThrow({
      where: { id: scheduledYtCopy.id },
      select: {
        marketingStrategyId: true,
        status: true,
        text: true,
        scheduledAt: true,
        scheduledByUserId: true,
        nextAttemptAt: true,
        socialConnectionId: true,
        firstComment: true,
        media: true,
        planning: true,
      },
    });
    expect(promoted4a.marketingStrategyId).toBe(cand4a.id);
    expect(promoted4a.status).toBe("DRAFT");
    expect(promoted4a.text).toBe("Updated YouTube Short caption for day 7!");
    expect(promoted4a.scheduledAt?.toISOString()).toBe(
      `${day(7)}T14:00:00.000Z`,
    );
    expect(promoted4a.scheduledByUserId).toBeNull();
    expect(promoted4a.nextAttemptAt).toBeNull();
    expect(promoted4a.socialConnectionId).toBe(ytConn2.id);
    expect(promoted4a.firstComment).toBe("Pinned docs link!");
    expect(promoted4a.media).toEqual(ytMp4);
    expect(promoted4a.planning).toMatchObject({
      id: "sched-promote-yt",
      format: "short",
      textAuthored: true,
    });

    // 4b: Approving next month's recurring X post over outgoing month's SCHEDULED
    // X post with the same planning ID MUST NOT transfer outgoing month's scheduled
    // row; next month gets its own fresh DRAFT with next month's date and caption!
    const worldB = await seed();
    await prisma.socialPost.deleteMany({
      where: { marketingStrategyId: worldB.baseId },
    });
    const now = new Date();
    const prevMonth = now.toISOString().slice(0, 7);
    const nextMonthTarget = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 5),
    );
    const nextMonth = nextMonthTarget.toISOString().slice(0, 7);
    const nextMonthDay5 = nextMonthTarget.toISOString().slice(0, 10);
    const oldXEntry: CmoCalendarEntry = {
      ...entry("monthly-roundup", 2, "x", "Monthly roundup"),
      draft: "Outgoing month X copy.",
    };
    await prisma.marketingStrategy.update({
      where: { id: worldB.baseId },
      data: {
        plan: jsonInput({
          ...plan([oldXEntry]),
          month: prevMonth,
        }),
      },
    });
    const oldScheduledX = await prisma.socialPost.create({
      data: {
        projectId: worldB.projectId,
        workspaceId: worldB.workspaceId,
        marketingStrategyId: worldB.baseId,
        provider: "x",
        socialConnectionId: worldB.xConnectionId,
        text: "Outgoing month scheduled X copy.",
        status: "SCHEDULED",
        scheduledAt: new Date(`${day(2)}T09:00:00Z`),
        scheduledByUserId: worldB.ownerId,
        timezone: "UTC",
        creatorUserId: worldB.ownerId,
        planning: jsonInput({
          id: "monthly-roundup",
          title: oldXEntry.title,
          format: "post",
          textAuthored: true,
        }),
      },
      select: { id: true },
    });
    const cand4b = await prisma.marketingStrategy.create({
      data: {
        projectId: worldB.projectId,
        plan: jsonInput({
          ...plan([
            {
              id: "monthly-roundup",
              date: nextMonthDay5,
              time: "10:00",
              channel: "x",
              format: "post",
              title: "Monthly roundup",
              draft: "Fresh next-month X copy for the 5th.",
              status: "idea",
            },
          ]),
          month: nextMonth,
        }),
      },
      select: { id: true },
    });
    await approveMarketingStrategy({
      projectId: worldB.projectId,
      workspaceId: worldB.workspaceId,
      userId: worldB.ownerId,
      strategyId: cand4b.id,
    });
    const oldAfter = await prisma.socialPost.findUniqueOrThrow({
      where: { id: oldScheduledX.id },
      select: { status: true, marketingStrategyId: true },
    });
    expect(oldAfter).toEqual({
      status: "CANCELED",
      marketingStrategyId: worldB.baseId,
    });
    const nextMonthPosts = await prisma.socialPost.findMany({
      where: {
        marketingStrategyId: cand4b.id,
        status: { not: "CANCELED" },
      },
      select: { id: true, status: true, text: true, scheduledAt: true },
    });
    expect(nextMonthPosts).toHaveLength(1);
    expect(nextMonthPosts[0]?.id).not.toBe(oldScheduledX.id);
    expect(nextMonthPosts[0]?.status).toBe("DRAFT");
    expect(nextMonthPosts[0]?.text).toBe(
      "Fresh next-month X copy for the 5th.",
    );
    expect(nextMonthPosts[0]?.scheduledAt?.toISOString()).toBe(
      `${nextMonthDay5}T10:00:00.000Z`,
    );
  });

  it("rolls back media detachment atomically in Postgres when persisting ProjectImageJob.settings fails on both MarketingStrategyFile and SocialPost (00dd74394a #6)", async () => {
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
    const styleRef = "01a1e700-0000-7000-8000-000000000001";
    const oldFileCarousel: CmoCalendarEntry = {
      id: "meta-tx-rb",
      date: day(5),
      time: "10:00",
      channel: "meta_ads",
      format: "carousel_ad",
      title: "Atomic carousel ad",
      styleReferenceId: styleRef,
      visual: "Product showcase carousel",
      slides: ["Slide one", "Slide two"],
      slideHeadlines: ["Old cover", "Old slide 2"],
      draft: "Try our faster workflow today.",
      status: "draft",
    };
    const newFileCarousel: CmoCalendarEntry = {
      ...oldFileCarousel,
      slideHeadlines: ["New cover", "New slide 2"],
    };
    const oldSocialCarousel: CmoCalendarEntry = {
      id: "ig-tx-rb",
      date: day(6),
      time: "10:00",
      channel: "instagram",
      format: "carousel",
      title: "Atomic social carousel",
      styleReferenceId: styleRef,
      visual: "Instagram carousel",
      slides: ["Slide one", "Slide two"],
      slideHeadlines: ["Old IG cover", "Old IG slide 2"],
      draft: "Instagram caption.",
      status: "draft",
    };
    const newSocialCarousel: CmoCalendarEntry = {
      ...oldSocialCarousel,
      slideHeadlines: ["New IG cover", "New IG slide 2"],
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([newFileCarousel, newSocialCarousel]),
          channels: [
            { channel: "meta_ads", cadence: "2 a week" },
            { channel: "instagram", cadence: "2 a week" },
          ],
        }),
      },
    });
    const copyFile = await prisma.fileResource.create({
      data: {
        workspaceId: world.workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "ORGANIZATION",
        sourceId: `marketing/${randomUUID()}.md`,
        ownerUserId: world.ownerId,
        displayName: "meta-tx-rb.md",
        normalizedName: "meta-tx-rb.md",
        mimeType: "text/markdown",
        lifecycle: "ACTIVE",
      },
      select: { id: true },
    });
    const ownerCard1 = await prisma.fileResource.create({
      data: {
        workspaceId: world.workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "ORGANIZATION",
        sourceId: `drive/organizations/${world.organizationId}/owner-uploads/${randomUUID()}.png`,
        ownerUserId: world.ownerId,
        displayName: "owner-card-1.png",
        normalizedName: "owner-card-1.png",
        mimeType: "image/png",
        lifecycle: "ACTIVE",
      },
      select: { id: true },
    });
    const oldFileJob = await prisma.projectImageJob.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        requestedByUserId: world.ownerId,
        kind: "GENERATE",
        model: "test-model",
        prompt: "Old file cover",
        error: "Style passed: logo top-left",
        settings: jsonInput({ aspectRatio: "1:1" }),
        referenceAssetIds: [],
        status: "SUCCEEDED",
        idempotencyKey: `cmo-media:${world.baseId}:meta-tx-rb:0:image:${cmoVisualKey(oldFileCarousel)}:1`,
      },
      select: { id: true },
    });
    await prisma.projectImageAsset.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        jobId: oldFileJob.id,
        rootId: randomUUID(),
        version: 1,
        model: "test-model",
        prompt: "Old file cover",
        settings: jsonInput({ aspectRatio: "1:1" }),
        blobPathname: `studio/${randomUUID()}.png`,
        contentType: "image/png",
        width: 1024,
        height: 1024,
        bytes: 1024,
        checksum: "oldfile0",
      },
    });
    const oldFileName = studioAssetFileName(
      "Old file cover",
      oldFileJob.id,
      "image/png",
    );
    const oldFileCard0 = await prisma.fileResource.create({
      data: {
        workspaceId: world.workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "ORGANIZATION",
        sourceId: ownerDrivePathname({
          organizationId: world.organizationId,
          userId: world.ownerId,
          folder: IMAGE_STUDIO_DRIVE_FOLDER,
          name: oldFileName,
        }),
        ownerUserId: world.ownerId,
        displayName: oldFileName,
        normalizedName: oldFileName,
        mimeType: "image/png",
        lifecycle: "ACTIVE",
      },
      select: { id: true },
    });
    await prisma.marketingStrategyFile.create({
      data: {
        marketingStrategyId: world.baseId,
        entryId: "meta-tx-rb",
        fileResourceId: copyFile.id,
        mediaFileIds: [oldFileCard0.id, ownerCard1.id],
      },
    });

    const ownerSocialPath1 = `drive/organizations/${world.organizationId}/owner-uploads/${randomUUID()}.png`;
    const socialPost = await prisma.socialPost.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        marketingStrategyId: world.baseId,
        provider: "instagram",
        text: "Instagram caption.",
        status: "DRAFT",
        scheduledAt: new Date(`${day(6)}T10:00:00Z`),
        timezone: "UTC",
        creatorUserId: world.ownerId,
        media: jsonInput([]),
        planning: jsonInput({
          id: "ig-tx-rb",
          title: newSocialCarousel.title,
          format: "carousel",
          styleReferenceId: styleRef,
          visual: newSocialCarousel.visual,
          slides: newSocialCarousel.slides,
          slideHeadlines: newSocialCarousel.slideHeadlines,
          textAuthored: true,
        }),
      },
      select: { id: true, revision: true },
    });
    const oldSocialJob = await prisma.projectImageJob.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        requestedByUserId: world.ownerId,
        kind: "GENERATE",
        model: "test-model",
        prompt: "Old social cover",
        error: "Style passed: logo top-left",
        settings: jsonInput({ aspectRatio: "4:5" }),
        referenceAssetIds: [],
        status: "SUCCEEDED",
        idempotencyKey: `cmo-media:${world.baseId}:${socialPost.id}:0:image:${cmoVisualKey(oldSocialCarousel)}:1`,
      },
      select: { id: true },
    });
    await prisma.projectImageAsset.create({
      data: {
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        jobId: oldSocialJob.id,
        rootId: randomUUID(),
        version: 1,
        model: "test-model",
        prompt: "Old social cover",
        settings: jsonInput({ aspectRatio: "4:5" }),
        blobPathname: `studio/${randomUUID()}.png`,
        contentType: "image/png",
        width: 1024,
        height: 1280,
        bytes: 1024,
        checksum: "oldsocial0",
      },
    });
    const oldSocialPath0 = ownerDrivePathname({
      organizationId: world.organizationId,
      userId: world.ownerId,
      folder: IMAGE_STUDIO_DRIVE_FOLDER,
      name: studioAssetFileName(
        "Old social cover",
        oldSocialJob.id,
        "image/png",
      ),
    });
    await prisma.socialPost.update({
      where: { id: socialPost.id },
      data: {
        media: jsonInput([
          {
            pathname: oldSocialPath0,
            fileUrl: "https://blob.example/old-social-0.png",
            name: "old-social-0.png",
            size: 1024,
            mimeType: "image/png",
            kind: "image",
          },
          {
            pathname: ownerSocialPath1,
            fileUrl: "https://blob.example/owner-social-1.png",
            name: "owner-social-1.png",
            size: 1024,
            mimeType: "image/png",
            kind: "image",
          },
        ]),
      },
    });

    const cuso = await findCusoForBot(bot.id);
    const cusoFilesSvc = await import("@/services/cuso-project-files.service");
    const cusoDriveSpy = vi.spyOn(cusoFilesSvc, "cusoDrive").mockResolvedValue({
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      projectId: world.projectId,
    });
    // Inject a DB failure specifically on `projectImageJob.update` inside the
    // real Postgres transaction to prove both MarketingStrategyFile AND SocialPost
    // roll back completely when persisting vacancy metadata fails!
    const origTx = prisma.$transaction.bind(prisma);
    const txSpy = vi.spyOn(prisma, "$transaction").mockImplementation(((
      fn: (tx: typeof prisma) => Promise<unknown>,
    ) =>
      origTx(async (tx) => {
        const wrappedTx = new Proxy(tx, {
          get(target, prop, receiver) {
            if (prop === "projectImageJob") {
              return new Proxy(target.projectImageJob, {
                get(jobTarget, jobProp, jobReceiver) {
                  if (jobProp === "update") {
                    return async () => {
                      throw new Error("injected vacancy write failure");
                    };
                  }
                  return Reflect.get(jobTarget, jobProp, jobReceiver);
                },
              });
            }
            return Reflect.get(target, prop, receiver);
          },
        });
        return fn(wrappedTx as typeof prisma);
      })) as unknown as typeof prisma.$transaction);

    try {
      const prod = await readCmoProduction(cuso!, {
        connected: new Set(["instagram"]),
        subscribed: true,
        now: new Date(),
      });
      const filePiece = prod.pieces.find((item) => item.id === "meta-tx-rb")!;
      const socialPiece = prod.pieces.find(
        (item) => item.socialPostId === socialPost.id,
      )!;
      expect(filePiece).toBeDefined();
      expect(socialPiece).toBeDefined();
      await expect(
        advanceCmoMedia(
          {
            cuso: cuso!,
            versionId: world.baseId,
            connected: new Set(["instagram"]),
            postRevisions: prod.postRevisions,
          },
          [filePiece],
        ),
      ).rejects.toThrow("injected vacancy write failure");
      await expect(
        advanceCmoMedia(
          {
            cuso: cuso!,
            versionId: world.baseId,
            connected: new Set(["instagram"]),
            postRevisions: prod.postRevisions,
          },
          [socialPiece],
        ),
      ).rejects.toThrow("injected vacancy write failure");

      // BOTH MarketingStrategyFile AND SocialPost rolled back intact in Postgres!
      const fileAfter = await prisma.marketingStrategyFile.findUniqueOrThrow({
        where: {
          marketingStrategyId_entryId: {
            marketingStrategyId: world.baseId,
            entryId: "meta-tx-rb",
          },
        },
        select: { mediaFileIds: true },
      });
      expect(fileAfter.mediaFileIds).toEqual([oldFileCard0.id, ownerCard1.id]);

      const postAfter = await prisma.socialPost.findUniqueOrThrow({
        where: { id: socialPost.id },
        select: { media: true, revision: true },
      });
      expect(postAfter.revision).toBe(socialPost.revision);
      expect(
        (postAfter.media as Array<{ pathname: string }>).map((m) => m.pathname),
      ).toEqual([oldSocialPath0, ownerSocialPath1]);
    } finally {
      txSpy.mockRestore();
      cusoDriveSpy.mockRestore();
    }
  });

  it("excludes retained current-brief slides from cmoDetachedMedia AND detaches reattached K1 artwork on K1->K2->K1->K2 round-trips in Postgres (00dd74394a #5/#7)", async () => {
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
    const styleRef = "01a1e700-0000-7000-8000-000000000001";
    const oldCarousel: CmoCalendarEntry = {
      id: "meta-ret-pg",
      date: day(5),
      time: "10:00",
      channel: "meta_ads",
      format: "carousel_ad",
      title: "Retained slide carousel",
      styleReferenceId: styleRef,
      visual: "Product showcase carousel",
      slides: ["Slide one", "Slide two"],
      slideHeadlines: ["K1 cover", "K1 slide 2"],
      draft: "Try our faster workflow today.",
      status: "draft",
    };
    const newCarousel: CmoCalendarEntry = {
      ...oldCarousel,
      slideHeadlines: ["K2 cover", "K2 slide 2"],
    };
    const adK1: CmoCalendarEntry = {
      id: "meta-rt-pg",
      date: day(6),
      time: "10:00",
      channel: "meta_ads",
      format: "image_ad",
      title: "Roundtrip ad",
      styleReferenceId: styleRef,
      visual: "Clean desk product hero",
      headline: "Headline A",
      draft: "Try our workflow.",
      status: "draft",
    };
    const adK2: CmoCalendarEntry = {
      ...adK1,
      headline: "Headline B",
    };
    await prisma.marketingStrategy.update({
      where: { id: world.baseId },
      data: {
        plan: jsonInput({
          ...plan([newCarousel, adK2]),
          channels: [{ channel: "meta_ads", cadence: "2 a week" }],
        }),
      },
    });
    const makeCopyFile = async (name: string) =>
      prisma.fileResource.create({
        data: {
          workspaceId: world.workspaceId,
          sourceKind: "DRIVE_UPLOAD",
          sourceScope: "ORGANIZATION",
          sourceId: `marketing/${randomUUID()}.md`,
          ownerUserId: world.ownerId,
          displayName: name,
          normalizedName: name,
          mimeType: "text/markdown",
          lifecycle: "ACTIVE",
        },
        select: { id: true },
      });
    const makeStudioJobAndFile = async (params: {
      pieceId: string;
      slot: number;
      key: string;
      prompt: string;
      settings: Record<string, unknown>;
      createdAt: Date;
    }) => {
      const createdJob = await prisma.projectImageJob.create({
        data: {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          requestedByUserId: world.ownerId,
          kind: "GENERATE",
          model: "test-model",
          prompt: params.prompt,
          error: "Style passed: logo top-left",
          settings: jsonInput(params.settings),
          referenceAssetIds: [],
          status: "SUCCEEDED",
          idempotencyKey: `cmo-media:${world.baseId}:${params.pieceId}:${params.slot}:image:${params.key}:1`,
          createdAt: params.createdAt,
        },
        select: { id: true },
      });
      await prisma.projectImageAsset.create({
        data: {
          projectId: world.projectId,
          workspaceId: world.workspaceId,
          jobId: createdJob.id,
          rootId: randomUUID(),
          version: 1,
          model: "test-model",
          prompt: params.prompt,
          settings: jsonInput(params.settings),
          blobPathname: `studio/${randomUUID()}.png`,
          contentType: "image/png",
          width: 1024,
          height: 1024,
          bytes: 1024,
          checksum: randomUUID().slice(0, 8),
        },
      });
      const fileName = studioAssetFileName(
        params.prompt,
        createdJob.id,
        "image/png",
      );
      const pathname = ownerDrivePathname({
        organizationId: world.organizationId,
        userId: world.ownerId,
        folder: IMAGE_STUDIO_DRIVE_FOLDER,
        name: fileName,
      });
      const fileRow = await prisma.fileResource.create({
        data: {
          workspaceId: world.workspaceId,
          sourceKind: "DRIVE_UPLOAD",
          sourceScope: "ORGANIZATION",
          sourceId: pathname,
          ownerUserId: world.ownerId,
          displayName: fileName,
          normalizedName: fileName,
          mimeType: "image/png",
          lifecycle: "ACTIVE",
        },
        select: { id: true },
      });
      return { jobId: createdJob.id, fileId: fileRow.id, fileName, pathname };
    };

    const oldCarouselKey = cmoVisualKey(oldCarousel);
    const newCarouselKey = cmoVisualKey(newCarousel);
    const oldCover0 = await makeStudioJobAndFile({
      pieceId: "meta-ret-pg",
      slot: 0,
      key: oldCarouselKey,
      prompt: "K1 cover render",
      settings: { aspectRatio: "1:1" },
      createdAt: new Date(Date.now() - 20_000),
    });
    const curSlide1 = await makeStudioJobAndFile({
      pieceId: "meta-ret-pg",
      slot: 1,
      key: newCarouselKey,
      prompt: "K2 slide 2 render",
      settings: { aspectRatio: "1:1" },
      createdAt: new Date(Date.now() - 10_000),
    });
    const copyCarousel = await makeCopyFile("meta-ret-pg.md");
    await prisma.marketingStrategyFile.create({
      data: {
        marketingStrategyId: world.baseId,
        entryId: "meta-ret-pg",
        fileResourceId: copyCarousel.id,
        mediaFileIds: [oldCover0.fileId, curSlide1.fileId],
      },
    });

    // Case 7 setup: A was rendered at T1 (and carries stale cmoDetachedForKey: B!),
    // B was rendered at T2 > T1 (with stale cmoDetachedForKey: A), and A's file
    // is currently attached while the plan selects B again (K1->K2->K1->K2).
    const keyA = cmoVisualKey(adK1);
    const keyB = cmoVisualKey(adK2);
    const jobA = await makeStudioJobAndFile({
      pieceId: "meta-rt-pg",
      slot: 0,
      key: keyA,
      prompt: "Headline A render",
      settings: {
        aspectRatio: "4:5",
        cmoDetachedForKey: keyB,
        cmoDetachedMedia: [],
      },
      createdAt: new Date(Date.now() - 20_000),
    });
    const jobB = await makeStudioJobAndFile({
      pieceId: "meta-rt-pg",
      slot: 0,
      key: keyB,
      prompt: "Headline B render",
      settings: {
        aspectRatio: "4:5",
        cmoDetachedForKey: keyA,
        cmoDetachedMedia: [],
      },
      createdAt: new Date(Date.now() - 10_000),
    });
    const copyRt = await makeCopyFile("meta-rt-pg.md");
    await prisma.marketingStrategyFile.create({
      data: {
        marketingStrategyId: world.baseId,
        entryId: "meta-rt-pg",
        fileResourceId: copyRt.id,
        mediaFileIds: [jobA.fileId],
      },
    });

    const fillerJobs = await prisma.projectImageJob.createManyAndReturn({
      data: Array.from({ length: 12 }, (_, idx) => ({
        projectId: world.projectId,
        workspaceId: world.workspaceId,
        requestedByUserId: world.ownerId,
        kind: "GENERATE" as const,
        model: "test-model",
        prompt: `Busy ${idx}`,
        settings: jsonInput({ aspectRatio: "1:1" }),
        referenceAssetIds: [],
        status: "RUNNING" as const,
        idempotencyKey: `busy-ret:${world.baseId}:${idx}`,
      })),
      select: { id: true },
    });

    const cuso = await findCusoForBot(bot.id);
    const cusoFilesSvc = await import("@/services/cuso-project-files.service");
    const jobsSvc = await import("@/services/image-studio-jobs.service");
    const driveSvc = await import("@/services/image-studio-drive.service");
    const assetsSvc = await import("@/services/image-studio-assets.service");
    const refLibSvc = await import("@/services/reference-library.service");
    const catalogSvc = await import("@/lib/image-studio/fal-catalog-refresh");
    const cusoDriveSpy = vi.spyOn(cusoFilesSvc, "cusoDrive").mockResolvedValue({
      workspaceId: world.workspaceId,
      organizationId: world.organizationId,
      userId: world.ownerId,
      projectId: world.projectId,
    });
    const saveFileSpy = vi
      .spyOn(cusoFilesSvc, "saveCusoProjectFile")
      .mockResolvedValue({ pathname: jobB.pathname, size: 1024 } as never);
    const createImageJobSpy = vi
      .spyOn(jobsSvc, "createImageJob")
      .mockResolvedValue({ id: randomUUID() } as never);
    const ensureDriveSpy = vi
      .spyOn(driveSvc, "ensureStudioAssetDriveFile")
      .mockResolvedValue({
        id: jobB.fileId,
        name: jobB.fileName,
        pathname: jobB.pathname,
        mimeType: "image/png",
        size: 1024,
      });
    const readAssetSpy = vi
      .spyOn(assetsSvc, "readAssetBytes")
      .mockResolvedValue(Buffer.from([137, 80, 78, 71]));
    const readRefSpy = vi
      .spyOn(refLibSvc, "readReferenceImage")
      .mockResolvedValue({
        bytes: Buffer.from([137, 80, 78, 71]),
        contentType: "image/png",
      } as never);
    const catalogSpy = vi
      .spyOn(catalogSvc, "ensureImageCatalogFresh")
      .mockResolvedValue(undefined);

    try {
      // Pass 1 (at capacity): Case 5 detaches oldCover0, keeps curSlide1, writes
      // cmoDetachedMedia: [] (excluding curSlide1!); Case 7 detaches jobA and
      // re-attaches jobB (clearing jobB's stale detach metadata)!
      const prod1 = await readCmoProduction(cuso!, {
        connected: new Set(["x"]),
        subscribed: true,
        now: new Date(),
      });
      await advanceCmoMedia(
        { cuso: cuso!, versionId: world.baseId, connected: new Set(["x"]) },
        prod1.pieces.filter(
          (item) => item.id === "meta-ret-pg" || item.id === "meta-rt-pg",
        ),
      );
      const oldCoverJobAfter = await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: oldCover0.jobId },
        select: { settings: true },
      });
      expect(oldCoverJobAfter.settings).toEqual({
        aspectRatio: "1:1",
        cmoDetachedForKey: newCarouselKey,
        cmoDetachedMedia: [],
      });
      const rtFileAfter = await prisma.marketingStrategyFile.findUniqueOrThrow({
        where: {
          marketingStrategyId_entryId: {
            marketingStrategyId: world.baseId,
            entryId: "meta-rt-pg",
          },
        },
        select: { mediaFileIds: true },
      });
      expect(rtFileAfter.mediaFileIds).toEqual([jobB.fileId]);
      const jobBAfter = await prisma.projectImageJob.findUniqueOrThrow({
        where: { id: jobB.jobId },
        select: { settings: true, error: true },
      });
      expect(jobBAfter.settings).toEqual({ aspectRatio: "4:5" });
      expect(jobBAfter.error).toBe("Style passed: logo top-left");

      // Pass 2 (capacity freed): Case 5 MUST dispatch slot 0 (cover), NOT slot 1!
      await prisma.projectImageJob.deleteMany({
        where: { id: { in: fillerJobs.map((row) => row.id) } },
      });
      createImageJobSpy.mockClear();
      const prod2 = await readCmoProduction(cuso!, {
        connected: new Set(["x"]),
        subscribed: true,
        now: new Date(),
      });
      await advanceCmoMedia(
        { cuso: cuso!, versionId: world.baseId, connected: new Set(["x"]) },
        prod2.pieces.filter((item) => item.id === "meta-ret-pg"),
      );
      expect(createImageJobSpy).toHaveBeenCalledTimes(1);
      expect(createImageJobSpy.mock.calls[0]?.[0]).toMatchObject({
        idempotencyKey: `cmo-media:${world.baseId}:meta-ret-pg:0:image:${newCarouselKey}:1`,
      });
    } finally {
      cusoDriveSpy.mockRestore();
      saveFileSpy.mockRestore();
      createImageJobSpy.mockRestore();
      ensureDriveSpy.mockRestore();
      readAssetSpy.mockRestore();
      readRefSpy.mockRestore();
      catalogSpy.mockRestore();
    }
  });
});
