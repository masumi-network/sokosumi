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
import {
  type CmoCalendarEntry,
  marketingStrategyPlanSchema,
} from "@sokosumi/soko-bot";
import { afterEach, describe, expect, it } from "vitest";
import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import { applyCmoChange } from "@/services/cmo-apply-changes.service";
import { cmoApplyLogOf } from "@/services/cmo-change-apply.service";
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
  const teammateId = `apply-mate-${suffix}`;
  const organizationId = `apply-org-${suffix}`;
  for (const id of [ownerId, teammateId])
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
  seeded.push({ userIds: [ownerId, teammateId], organizationId });
  return withFixtureSchemas(async (tx) => {
    await tx.organization.create({
      data: {
        id: organizationId,
        name: "Apply Org",
        slug: organizationId,
        members: {
          create: [
            { userId: ownerId, role: "owner" },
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
    const base = await tx.marketingStrategy.create({
      data: {
        projectId: project.id,
        plan: jsonInput(plan(BASE)),
        approvedAt: new Date(),
        approvedByUserId: ownerId,
      },
      select: { id: true },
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
      teammateId,
      projectId: project.id,
      baseId: base.id,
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
      await tx.socialPost.deleteMany({ where: { workspaceId: { in: ids } } });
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
      planning: true,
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
});
