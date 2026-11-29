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
  setCmoApplyState,
} from "@/services/cmo-change-apply.service";
import { saveCmoStrategy } from "@/services/cmo-strategy.service";
import { cmoStrategyStepTurnId } from "@/services/marketing-strategy.service";
import {
  createPlannedSocialPost,
  planSocialPost,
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
      await tx.sokoBot.deleteMany({ where: { workspaceId: { in: ids } } });
      await tx.socialPost.deleteMany({ where: { workspaceId: { in: ids } } });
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
});
