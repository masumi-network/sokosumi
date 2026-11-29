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
import { BACKGROUND_RUN_CLIENT_TURN_PREFIX } from "@/lib/soko-bot/turn-model";
import {
  applyCmoChange,
  ownerChatApproves,
  recoverStaleCmoApplies,
} from "@/services/cmo-apply-changes.service";
import {
  beginCmoChangeApply,
  CMO_APPLY_STALE_MS,
  cmoApplyLogOf,
  recordCmoApplyOp,
  runCmoApplyUndoStep,
  setCmoApplyState,
} from "@/services/cmo-change-apply.service";
import { CmoConflictError } from "@/services/cmo-cuso.service";
import { cmoWriterPieces } from "@/services/cmo-production.service";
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
});
