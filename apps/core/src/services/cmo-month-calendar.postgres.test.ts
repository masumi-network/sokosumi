/**
 * Real-Postgres proof of Core's month calendar (cmo-v22): once the owner
 * has paid, one write at a time plans and writes the month, saves it on the
 * approved version and as its Social posts, and production waits for it. A
 * write that fails is tried again, a partial one is finished by the next,
 * and a month Cuso wrote before cmo-v22 is made as it always was. The model
 * is faked; everything else is real.
 *
 *   RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… \
 *     pnpm --filter core test src/services/cmo-month-calendar.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { sharedTable } from "@sokosumi/database/sql-tables";
import {
  type CmoCalendarEntry,
  type CmoMonthWriter,
  marketingStrategyPlanSchema,
} from "@sokosumi/soko-bot";
import { cmoMonthFloor } from "@sokosumi/utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const generateText = vi.hoisted(() => vi.fn());
const kickCmoProduction = vi.hoisted(() => vi.fn());

vi.mock("ai", async (actual) => ({
  ...(await actual<typeof import("ai")>()),
  generateText,
}));
vi.mock("@/lib/repeats", () => ({
  findRepeats: async (texts: string[]) => ({
    repeats: texts.map(() => null),
    costUsd: 0,
  }),
}));
vi.mock("@/services/soko-bot-billing.service", async (actual) => ({
  ...(await actual<typeof import("@/services/soko-bot-billing.service")>()),
  recordSokoBotCheckUsage: vi.fn(async () => ({})),
}));
vi.mock("@/services/cmo-production.service", async (actual) => ({
  ...(await actual<typeof import("@/services/cmo-production.service")>()),
  kickCmoProduction,
  cmoPraiseOnly: async (points: string[]) => ({ points, costUsd: 0 }),
}));

import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import { findCusoForBot } from "@/services/cmo-cuso.service";
import {
  CMO_MONTH_CALENDAR_ATTEMPTS,
  CMO_MONTH_CALENDAR_MAX_ATTEMPTS,
  CMO_MONTH_CALENDAR_RETRY_MS,
  runCmoMonthCalendar,
  stopCmoMonthCalendar,
} from "@/services/cmo-month-calendar.service";
import { readCmoProduction } from "@/services/cmo-production.service";
import {
  clearDismissedCmoChannel,
  setCmoChannelProductionMode,
} from "@/services/cmo-strategy.service";
import {
  approveMarketingStrategy,
  parseMarketingPlan,
} from "@/services/marketing-strategy.service";
import { expectCoreLog } from "@/test/core-log";

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

const DAY = 86_400_000;

interface Seeded {
  userId: string;
  organizationId: string;
  workspaceId: string;
  projectId: string;
  sokoBotId: string;
}
const seeded: Seeded[] = [];

const tomorrow = () => new Date(Date.now() + DAY).toISOString().slice(0, 10);

function examples(): CmoCalendarEntry[] {
  const date = tomorrow();
  return [
    [
      "ex-1",
      "linkedin",
      "image",
      "Launch planning",
      "educational",
      "awareness",
    ],
    ["ex-2", "x", "image", "Fees and costs", "promotional", "action"],
    ["ex-3", "x", "post", "Market news", "educational", "interest"],
  ].map(([id, channel, format, pillar, approach, stage]) => ({
    id: id!,
    date,
    time: "10:00",
    channel: channel!,
    format: format!,
    status: "idea",
    title: `Example ${id}`,
    brief: `What ${id} shows`,
    why: "Shows the month",
    claim: `Claim ${id}`,
    pillar,
    approach,
    stage,
  })) as CmoCalendarEntry[];
}

const TEST_CHANNELS = [
  { channel: "x", cadence: "4 a day" },
  { channel: "linkedin", cadence: "4 a week" },
];

function plan(byCore: boolean) {
  return marketingStrategyPlanSchema.parse({
    month: tomorrow().slice(0, 7),
    summary: "Launch help first, then the free account.",
    goals: ["More NMKR Studio projects"],
    pillars: [
      { name: "Launch planning", share: 40, why: "i1 i2 i3" },
      { name: "Fees and costs", share: 35, why: "i4 i5 i6" },
      { name: "Market news", share: 25, why: "i7 i8 i9" },
    ],
    mix: [
      { approach: "educational", share: 70, why: "Help with launches" },
      { approach: "promotional", share: 30, why: "The free account" },
    ],
    channels: TEST_CHANNELS,
    calendar: examples(),
    contentLanguage: "English",
    ...(byCore ? { monthWriter: { state: "examples", attempts: 0 } } : {}),
  });
}

async function seedCuso(input: { byCore: boolean; paid?: boolean }) {
  const suffix = randomUUID().slice(0, 8);
  const userId = `month-calendar-user-${suffix}`;
  const organizationId = `month-calendar-org-${suffix}`;
  await prisma.user.create({
    data: {
      id: userId,
      name: "Month Calendar",
      email: `month-calendar-${suffix}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  await prisma.organization.create({
    data: {
      id: organizationId,
      name: "Month Calendar Org",
      slug: organizationId,
      members: { create: { userId, role: "owner" } },
    },
  });
  const workspace = await prisma.workspace.create({
    data: { organizationId },
    select: { id: true },
  });
  const project = await prisma.project.create({
    data: {
      workspaceId: workspace.id,
      name: "nmkr.io",
      websiteUrl: "https://www.nmkr.io",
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
    },
    select: { id: true },
  });
  const row = {
    userId,
    organizationId,
    workspaceId: workspace.id,
    projectId: project.id,
    sokoBotId: bot.id,
  };
  seeded.push(row);
  const strategy = await prisma.marketingStrategy.create({
    data: {
      projectId: project.id,
      plan: plan(input.byCore),
      authorSokoBotId: bot.id,
    },
    select: { id: true },
  });
  await approveMarketingStrategy({
    projectId: project.id,
    workspaceId: workspace.id,
    userId,
    strategyId: strategy.id,
  });
  if (input.paid !== false) {
    const now = new Date();
    await prisma.polarSubscription.create({
      data: {
        kind: "CMO",
        projectId: project.id,
        organizationId,
        polarSubscriptionId: `sub_${randomUUID()}`,
        polarProductId: "prod_starter",
        tier: "starter",
        interval: "month",
        status: "active",
        currentPeriodStart: now,
        currentPeriodEnd: new Date(now.getTime() + 30 * DAY),
        cancelAtPeriodEnd: false,
        endedAt: null,
        polarEventAt: now,
      },
    });
  }
  const cuso = await findCusoForBot(bot.id);
  if (!cuso) throw new Error("No Cuso");
  return { ...row, cuso, versionId: strategy.id };
}

function answerEvery(fail?: (prompt: string) => boolean) {
  generateText.mockImplementation(async ({ prompt }: { prompt: string }) => {
    if (fail?.(prompt)) throw new Error("timeout");
    const ids = [...prompt.matchAll(/^- (m-[\w-]+) ·/gm)].map((m) => m[1]!);
    return {
      output: {
        posts: ids.map((id) => ({
          id,
          title: `Post ${id}`,
          brief: `What ${id} says about NMKR Studio`,
          why: "Serves its pillar",
          claim: `Claim of ${id}`,
          story: null,
          sourceIds: [],
          topic: "NFTs",
        })),
      },
      usage: { inputTokens: 1000, outputTokens: 400 },
      providerMetadata: {},
    };
  });
}

/** Puts the month's writer where a run of earlier writes left it. */
async function setWriter(versionId: string, writer: CmoMonthWriter) {
  const plan = await stored(versionId);
  await prisma.marketingStrategy.update({
    where: { id: versionId },
    data: { plan: jsonInput({ ...plan, monthWriter: writer }) },
  });
}

async function stored(versionId: string) {
  const version = await prisma.marketingStrategy.findUniqueOrThrow({
    where: { id: versionId },
    select: { plan: true },
  });
  return parseMarketingPlan(version.plan)!;
}

const posts = (versionId: string) =>
  prisma.socialPost.count({ where: { marketingStrategyId: versionId } });

const production = (
  cuso: Awaited<ReturnType<typeof seedCuso>>["cuso"],
  subscribed = true,
) =>
  readCmoProduction(cuso, {
    connected: new Set(["x", "linkedin"]),
    subscribed,
    now: new Date(),
  });

/** Starter on X and LinkedIn: derived from cmoMonthFloor (56 X + 12 LinkedIn = 68). */
const STARTER_POSTS = cmoMonthFloor(TEST_CHANNELS, "steady").total;
/** Scale on X and LinkedIn: derived from cmoMonthFloor (112 X + 16 LinkedIn = 128). */
const SCALE_POSTS = cmoMonthFloor(TEST_CHANNELS, "all_in").total;

beforeEach(() => {
  generateText.mockReset();
  kickCmoProduction.mockReset();
});

afterEach(async () => {
  for (const row of seeded.splice(0)) {
    await prisma.socialPost.deleteMany({ where: { projectId: row.projectId } });
    await prisma.marketingStrategy.deleteMany({
      where: { projectId: row.projectId },
    });
    await prisma.polarSubscription.deleteMany({
      where: { projectId: row.projectId },
    });
    await prisma.sokoBot.deleteMany({ where: { id: row.sokoBotId } });
    await prisma.project.deleteMany({ where: { id: row.projectId } });
    await prisma.workspace.deleteMany({ where: { id: row.workspaceId } });
    await prisma.member.deleteMany({
      where: { organizationId: row.organizationId },
    });
    await prisma.organization.deleteMany({
      where: { id: row.organizationId },
    });
    await prisma.user.deleteMany({ where: { id: row.userId } });
  }
});

function connectLinkedIn(hire: Seeded, status: string, createdAt = new Date()) {
  return prisma.projectSocialConnection.create({
    data: {
      projectId: hire.projectId,
      provider: "linkedin",
      connectorUserId: hire.userId,
      composioConnectedAccountId: randomUUID(),
      externalAccountId: randomUUID(),
      status,
      createdAt,
    },
  });
}

async function reapprove(hire: Seeded, next: ReturnType<typeof plan>) {
  const version = await prisma.marketingStrategy.create({
    data: {
      projectId: hire.projectId,
      plan: jsonInput(next),
      authorSokoBotId: hire.sokoBotId,
    },
  });
  return approveMarketingStrategy({
    projectId: hire.projectId,
    userId: hire.userId,
    workspaceId: hire.workspaceId,
    strategyId: version.id,
  });
}

// Each case seeds a Cuso and writes a whole month: a cold first case passes 5 s.
describe.skipIf(!enabled)(
  "Core's month calendar (cmo-v22)",
  { timeout: 30_000 },
  () => {
    it("cancels a changed schedule and only carries unchanged posts into approval", async () => {
      const hire = await seedCuso({ byCore: false });
      const next = await stored(hire.versionId);
      const old = await prisma.socialPost.findFirstOrThrow({
        where: { marketingStrategyId: hire.versionId, provider: "linkedin" },
      });
      await prisma.socialPost.update({
        where: { id: old.id },
        data: { status: "SCHEDULED", text: "Old caption" },
      });
      const entry = next.calendar[0]!;
      entry.channel = "x";
      entry.time = "18:00";
      const approved = await reapprove(hire, next);
      expect(
        await prisma.socialPost.findUniqueOrThrow({ where: { id: old.id } }),
      ).toMatchObject({
        status: "CANCELED",
        marketingStrategyId: hire.versionId,
      });
      const replanned = await prisma.socialPost.findMany({
        where: { marketingStrategyId: approved.id },
      });
      expect(replanned).toHaveLength(3);
      expect(replanned).toContainEqual(
        expect.objectContaining({
          provider: "x",
          status: "DRAFT",
          scheduledAt: new Date(`${entry.date}T18:00:00Z`),
          text: expect.not.stringContaining("Old caption"),
        }),
      );
      expect(await posts(hire.versionId)).toBe(1);
    });

    it("updates the copy and brief of a calendar draft in place on approval", async () => {
      const hire = await seedCuso({ byCore: false });
      const next = await stored(hire.versionId);
      const original = await prisma.socialPost.findFirstOrThrow({
        where: { marketingStrategyId: hire.versionId, provider: "linkedin" },
      });
      const entry = next.calendar[0]!;
      entry.brief = "Explain the new launch date.";
      entry.draft = "We launch on Friday.";
      const approved = await reapprove(hire, next);
      expect(
        await prisma.socialPost.findMany({
          where: { marketingStrategyId: approved.id, provider: "linkedin" },
        }),
      ).toMatchObject([
        {
          id: original.id,
          status: "DRAFT",
          text: entry.draft,
          planning: { brief: entry.brief, textAuthored: true },
        },
      ]);
    });

    it("does not restore copy removed from a draft on approval", async () => {
      const hire = await seedCuso({ byCore: false });
      const next = await stored(hire.versionId);
      const entry = next.calendar[0]!;
      entry.draft = "An offer that expired.";
      await reapprove(hire, next);
      delete entry.draft;
      const approved = await reapprove(hire, next);
      const post = await prisma.socialPost.findFirstOrThrow({
        where: { marketingStrategyId: approved.id, provider: "linkedin" },
      });
      expect(post.text).toBe(entry.brief);
    });

    it.each([
      { time: "12:00" },
      { format: "post" },
      { draft: "An updated caption" },
      { brief: "A revised brief" },
      { visual: "A new product photo" },
    ])("replans a scheduled post when approval changes %o", async (change) => {
      const hire = await seedCuso({ byCore: false });
      const next = await stored(hire.versionId);
      const where = {
        marketingStrategyId: hire.versionId,
        provider: "linkedin",
      };
      await prisma.socialPost.updateMany({
        where,
        data: { status: "SCHEDULED", text: "Old caption" },
      });
      Object.assign(next.calendar[0]!, change);
      const approved = await reapprove(hire, next);
      expect(await prisma.socialPost.findFirstOrThrow({ where })).toMatchObject(
        { status: "CANCELED" },
      );
      expect(
        await prisma.socialPost.findFirstOrThrow({
          where: { ...where, marketingStrategyId: approved.id },
        }),
      ).toMatchObject({
        status: "DRAFT",
        text:
          next.calendar[0]!.draft ?? expect.not.stringContaining("Old caption"),
      });
    });

    it("replans for the newly active account instead of carrying a retired binding", async () => {
      const hire = await seedCuso({ byCore: false });
      const retired = await connectLinkedIn(hire, "disconnected");
      const active = await connectLinkedIn(hire, "active");
      const where = {
        marketingStrategyId: hire.versionId,
        provider: "linkedin",
      };
      await prisma.socialPost.updateMany({
        where,
        data: { status: "SCHEDULED", socialConnectionId: retired.id },
      });
      const approved = await reapprove(hire, await stored(hire.versionId));
      expect(await prisma.socialPost.findFirstOrThrow({ where })).toMatchObject(
        { status: "CANCELED" },
      );
      expect(
        await prisma.socialPost.findFirstOrThrow({
          where: { ...where, marketingStrategyId: approved.id },
        }),
      ).toMatchObject({
        status: "DRAFT",
        socialConnectionId: active.id,
      });
    });

    it.each([
      { status: "SCHEDULED", bound: true },
      { status: "DRAFT", bound: false },
      { status: "SCHEDULED", bound: false },
    ] as const)(
      "checks the actual LinkedIn binding for $status (bound=$bound)",
      async ({ status, bound }) => {
        const hire = await seedCuso({ byCore: false });
        const where = {
          marketingStrategyId: hire.versionId,
          provider: "linkedin",
        };
        const original = await prisma.socialPost.findFirstOrThrow({ where });
        await connectLinkedIn(hire, "active", new Date(Date.now() - DAY));
        const newer = await connectLinkedIn(hire, "active");
        const socialConnectionId = bound ? newer.id : null;
        const text = "Finished caption";
        const imageMedia = [
          {
            kind: "image",
            name: "post.png",
            size: 1,
            fileUrl: "https://blob.example/post.png",
            mimeType: "image/png",
            pathname: "drive/post.png",
          },
        ];
        await prisma.socialPost.updateMany({
          where,
          data: {
            status,
            text,
            socialConnectionId,
            ...(status === "SCHEDULED" ? { media: imageMedia } : {}),
          },
        });
        const approved = await reapprove(hire, await stored(hire.versionId));
        const post = await prisma.socialPost.findFirstOrThrow({
          where: { ...where, marketingStrategyId: approved.id },
        });
        if (!bound && status === "SCHEDULED") {
          expect(post.id).not.toBe(original.id);
          expect(post).toMatchObject({
            status: "DRAFT",
            socialConnectionId: expect.any(String),
          });
        } else {
          expect(post).toMatchObject({
            id: original.id,
            text,
            status,
            socialConnectionId,
          });
        }
      },
    );

    it("keeps the scheduled X post when its unchanged draft was clipped", async () => {
      const hire = await seedCuso({ byCore: false });
      const next = await stored(hire.versionId);
      const draft = "a".repeat(350);
      next.calendar.find((entry) => entry.id === "ex-3")!.draft = draft;
      const initial = await reapprove(hire, next);
      const clipped = await prisma.socialPost.findFirstOrThrow({
        where: {
          marketingStrategyId: initial.id,
          provider: "x",
          text: { startsWith: "aaaaa" },
        },
      });
      expect(clipped.text.length).toBeLessThan(draft.length);
      const where = { id: clipped.id };
      await prisma.socialPost.update({ where, data: { status: "SCHEDULED" } });
      const approved = await reapprove(hire, next);
      expect(
        await prisma.socialPost.findUniqueOrThrow({ where }),
      ).toMatchObject({
        marketingStrategyId: approved.id,
        status: "SCHEDULED",
        text: clipped.text,
      });
    });

    it("keeps only destinations still requested for a shared video", async () => {
      const hire = await seedCuso({ byCore: false });
      const next = await stored(hire.versionId);
      const video = next.calendar[0]!;
      video.channel = "instagram";
      video.format = "reel";
      video.alsoOn = ["tiktok", "youtube"];
      const shared = await reapprove(hire, next);
      const rendered = {
        status: "SCHEDULED",
        text: "Finished reel",
        media: [
          {
            kind: "video",
            name: "reel.mp4",
            size: 1,
            fileUrl: "https://blob.example/reel.mp4",
            mimeType: "video/mp4",
            pathname: "drive/reel.mp4",
          },
        ],
      } as const;
      await prisma.socialPost.updateMany({
        where: {
          marketingStrategyId: shared.id,
          provider: { in: ["tiktok", "youtube"] },
        },
        data: { status: "SCHEDULED", media: [...rendered.media] },
      });
      const primary = await prisma.socialPost.findFirstOrThrow({
        where: { marketingStrategyId: shared.id, provider: "instagram" },
      });
      await prisma.socialPost.update({
        where: { id: primary.id },
        data: rendered,
      });
      video.alsoOn = ["youtube"];
      const approved = await reapprove(hire, next);
      expect(
        await prisma.socialPost.findFirstOrThrow({
          where: { marketingStrategyId: shared.id, provider: "tiktok" },
        }),
      ).toMatchObject({ status: "CANCELED" });
      const posts = await prisma.socialPost.findMany({
        where: { marketingStrategyId: approved.id },
      });
      expect(posts.find((post) => post.id === primary.id)).toMatchObject({
        ...rendered,
        scheduledAt: primary.scheduledAt,
        planning: { alsoOn: ["youtube"] },
      });
      expect(posts.some((post) => post.provider === "tiktok")).toBe(false);
      expect(posts).toContainEqual(
        expect.objectContaining({ provider: "youtube", status: "SCHEDULED" }),
      );
      delete video.alsoOn;
      const single = await reapprove(hire, next);
      expect(
        await prisma.socialPost.findUniqueOrThrow({
          where: { id: primary.id },
        }),
      ).toMatchObject({
        ...rendered,
        marketingStrategyId: single.id,
        planning: { alsoOn: [] },
      });
      expect(
        await prisma.socialPost.count({
          where: { marketingStrategyId: single.id, provider: "youtube" },
        }),
      ).toBe(0);
    });

    it.each(["reconnect", "manual"] as const)(
      "keeps a concurrent calendar addition on %s",
      async (mode) => {
        const hire = await seedCuso({ byCore: true });
        const before = {
          ...(await stored(hire.versionId)),
          dismissedChannels: ["x", "linkedin"],
        };
        const where = { id: hire.versionId };
        await prisma.marketingStrategy.update({
          where,
          data: { plan: jsonInput(before) },
        });
        const calendar = [
          ...before.calendar,
          { ...before.calendar[0]!, id: "four" },
        ];
        let changing: Promise<void> | undefined;
        try {
          await prisma.$transaction(
            async (tx) => {
              await tx.marketingStrategy.update({
                where,
                data: { plan: jsonInput({ ...before, calendar }) },
              });
              changing =
                mode === "reconnect"
                  ? clearDismissedCmoChannel(hire.projectId, "X")
                  : setCmoChannelProductionMode({
                      projectId: hire.projectId,
                      userId: hire.userId,
                      channel: "X",
                      mode,
                    });
              await vi.waitFor(
                async () => {
                  const rows = await tx.$queryRaw<{ pid: number }[]>`
                    SELECT pid FROM pg_locks
                    WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
                  `;
                  expect(rows.length).toBeGreaterThan(0);
                },
                { timeout: 5000, interval: 20 },
              );
              await tx.$executeRaw`SELECT 1 FROM ${sharedTable("project")} WHERE id = ${hire.projectId}::uuid FOR KEY SHARE NOWAIT`;
            },
            { timeout: 10000 },
          );
        } finally {
          await changing?.catch(() => undefined);
        }
        await changing;
        const after = await stored(hire.versionId);
        expect(after.calendar).toEqual(calendar);
        expect(after.dismissedChannels).toEqual(["linkedin"]);
        if (mode === "manual") {
          expect(after.manualChannels).toEqual(["x"]);
          expect(kickCmoProduction).toHaveBeenCalledWith(hire.sokoBotId);
        }
      },
    );

    it("waits for payment, plans the paid month, and production then makes all of it", async () => {
      const hire = await seedCuso({ byCore: true });
      expect((await production(hire.cuso, false)).status.state).toBe("waiting");
      expect((await production(hire.cuso)).status.state).toBe("planning");
      // The examples are Social posts from approval on.
      expect(await posts(hire.versionId)).toBe(3);

      answerEvery();
      expect(
        await runCmoMonthCalendar(hire.cuso, hire.versionId, "steady"),
      ).toBe(true);

      const plan = await stored(hire.versionId);
      expect(plan.monthWriter).toMatchObject({
        state: "written",
        level: "steady",
        attempts: 1,
        start: tomorrow(),
      });
      expect(plan.calendar).toHaveLength(STARTER_POSTS);
      expect(plan.calendar.slice(0, 3).map((entry) => entry.title)).toEqual([
        "Example ex-1",
        "Example ex-2",
        "Example ex-3",
      ]);
      expect(await posts(hire.versionId)).toBe(STARTER_POSTS);
      const read = await production(hire.cuso);
      expect(read.status.state).not.toBe("planning");
      expect(read.status.horizonDays).toBe(7);
      expect(read.status.total).toBeGreaterThan(0);
      expect(read.status.total).toBeLessThan(STARTER_POSTS);
      expect(read.status.total + read.status.upcomingForHorizon.length).toBe(
        STARTER_POSTS,
      );
      expect(read.status.floor).toEqual({ promised: STARTER_POSTS, made: 0 });
      expect(read.status.beyondPlan).toEqual([]);
      expect(kickCmoProduction).toHaveBeenCalledWith(hire.sokoBotId);
    });

    it("claims one write when two callers race", async () => {
      const hire = await seedCuso({ byCore: true });
      answerEvery();
      const results = await Promise.all([
        runCmoMonthCalendar(hire.cuso, hire.versionId, "steady"),
        runCmoMonthCalendar(hire.cuso, hire.versionId, "steady"),
      ]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await posts(hire.versionId)).toBe(STARTER_POSTS);
      expect((await stored(hire.versionId)).monthWriter?.attempts).toBe(1);
    });

    it("finishes a partial write with the next one, without a post twice", async () => {
      const hire = await seedCuso({ byCore: true });
      answerEvery(
        (prompt) => prompt.includes("· x post") || prompt.includes("· x reply"),
      );
      expect(
        await runCmoMonthCalendar(hire.cuso, hire.versionId, "steady"),
      ).toBe(false);
      const partial = await stored(hire.versionId);
      expect(partial.monthWriter).toMatchObject({
        state: "writing",
        attempts: 1,
      });
      expect(partial.calendar.length).toBeLessThan(STARTER_POSTS);
      expect((await production(hire.cuso)).status.state).toBe("planning");

      answerEvery();
      expect(
        await runCmoMonthCalendar(hire.cuso, hire.versionId, "steady"),
      ).toBe(true);
      const whole = await stored(hire.versionId);
      expect(whole.calendar).toHaveLength(STARTER_POSTS);
      expect(new Set(whole.calendar.map((entry) => entry.id)).size).toBe(
        STARTER_POSTS,
      );
      expect(await posts(hire.versionId)).toBe(STARTER_POSTS);
    });

    it("goes on at once after writes that added posts, however many there were", async () => {
      const hire = await seedCuso({ byCore: true });
      answerEvery(
        (prompt) => prompt.includes("· x post") || prompt.includes("· x reply"),
      );
      await runCmoMonthCalendar(hire.cuso, hire.versionId, "steady");
      const partial = await stored(hire.versionId);
      expect(partial.monthWriter).toMatchObject({ attempts: 1, stalled: 0 });
      // The record a month held before Core counted writes without a post:
      // three short writes that each added posts, the last a minute ago.
      await setWriter(hire.versionId, {
        state: "writing",
        level: "steady",
        attempts: CMO_MONTH_CALENDAR_ATTEMPTS,
        startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        endedAt: new Date(Date.now() - 60_000).toISOString(),
        error: "21 posts not written",
      });
      expect((await production(hire.cuso)).status).toMatchObject({
        state: "planning",
        retryAt: null,
      });
      answerEvery();
      expect(
        await runCmoMonthCalendar(hire.cuso, hire.versionId, "steady"),
      ).toBe(true);
      expect((await stored(hire.versionId)).monthWriter).toMatchObject({
        state: "written",
        attempts: CMO_MONTH_CALENDAR_ATTEMPTS + 1,
        stalled: 0,
      });
      expect(await posts(hire.versionId)).toBe(STARTER_POSTS);
    });

    it("tries a failing write again, then every three hours, and never leaves the month dead", async () => {
      const hire = await seedCuso({ byCore: true });
      expectCoreLog("warn", "Core's write of a CMO month failed", 2);
      expectCoreLog("error", "Core's write of a CMO month failed", 1);
      generateText.mockRejectedValue(new Error("gateway down"));
      let now = Date.now();
      for (let attempt = 1; attempt <= CMO_MONTH_CALENDAR_ATTEMPTS; attempt++) {
        expect(
          await runCmoMonthCalendar(
            hire.cuso,
            hire.versionId,
            "steady",
            new Date(now),
          ),
        ).toBe(false);
        now += 60_000;
      }
      const failed = await stored(hire.versionId);
      expect(failed.monthWriter).toMatchObject({
        state: "writing",
        attempts: CMO_MONTH_CALENDAR_ATTEMPTS,
        stalled: CMO_MONTH_CALENDAR_ATTEMPTS,
        error: "Error",
      });
      // Its tries ran out: the next waits, and the owner reads until when.
      answerEvery();
      expect(
        await runCmoMonthCalendar(
          hire.cuso,
          hire.versionId,
          "steady",
          new Date(now),
        ),
      ).toBe(false);
      const waiting = (await production(hire.cuso)).status;
      expect(waiting.state).toBe("planning");
      expect(Date.parse(waiting.retryAt ?? "")).toBeGreaterThan(Date.now());
      expect(
        await runCmoMonthCalendar(
          hire.cuso,
          hire.versionId,
          "steady",
          new Date(Date.now() + CMO_MONTH_CALENDAR_RETRY_MS + 5 * 60_000),
        ),
      ).toBe(true);
      expect(await posts(hire.versionId)).toBe(STARTER_POSTS);
    });

    it("stops after its last try ends short, and the owner reads the month stuck on our side", async () => {
      const hire = await seedCuso({ byCore: true });
      expectCoreLog("error", "Core's write of a CMO month failed", 1);
      await setWriter(hire.versionId, {
        state: "writing",
        level: "steady",
        attempts: CMO_MONTH_CALENDAR_MAX_ATTEMPTS - 1,
        stalled: CMO_MONTH_CALENDAR_MAX_ATTEMPTS - 1,
        startedAt: new Date(Date.now() - 4 * 3_600_000).toISOString(),
        endedAt: new Date(Date.now() - 4 * 3_600_000 + 60_000).toISOString(),
      });
      generateText.mockRejectedValue(new Error("gateway down"));
      expect(
        await runCmoMonthCalendar(hire.cuso, hire.versionId, "steady"),
      ).toBe(false);
      expect((await stored(hire.versionId)).monthWriter).toMatchObject({
        state: "stopped",
        attempts: CMO_MONTH_CALENDAR_MAX_ATTEMPTS,
      });
      const { status } = await production(hire.cuso);
      expect(status).toMatchObject({
        state: "stuck",
        writerFailed: true,
        retryAt: null,
      });
      answerEvery();
      expect(
        await runCmoMonthCalendar(
          hire.cuso,
          hire.versionId,
          "steady",
          new Date(Date.now() + DAY),
        ),
      ).toBe(false);
    });

    it("stops a month whose eleventh write was interrupted, without a twelfth", async () => {
      const hire = await seedCuso({ byCore: true });
      expectCoreLog("error", "Core could not write a whole CMO month", 1);
      await setWriter(hire.versionId, {
        state: "writing",
        level: "steady",
        attempts: CMO_MONTH_CALENDAR_MAX_ATTEMPTS,
        stalled: CMO_MONTH_CALENDAR_MAX_ATTEMPTS,
        startedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
        endedAt: new Date(Date.now() - 4 * 3_600_000).toISOString(),
      });
      answerEvery();
      expect(
        await runCmoMonthCalendar(hire.cuso, hire.versionId, "steady"),
      ).toBe(false);
      expect(generateText).not.toHaveBeenCalled();
      expect((await production(hire.cuso)).status.state).toBe("planning");

      expect(
        await stopCmoMonthCalendar(
          hire.cuso,
          hire.versionId,
          "steady",
          new Date(),
        ),
      ).toBe(true);
      expect((await stored(hire.versionId)).monthWriter?.state).toBe("stopped");
      expect((await production(hire.cuso)).status).toMatchObject({
        state: "stuck",
        writerFailed: true,
      });
    });

    it("adds the bigger plan's posts after an upgrade", async () => {
      const hire = await seedCuso({ byCore: true });
      answerEvery();
      await runCmoMonthCalendar(hire.cuso, hire.versionId, "steady");
      // Scale is not paid for yet: nothing is written at its level.
      expect(
        await runCmoMonthCalendar(hire.cuso, hire.versionId, "all_in"),
      ).toBe(false);
      await prisma.polarSubscription.updateMany({
        where: { projectId: hire.projectId },
        data: { tier: "scale" },
      });
      expect(
        await runCmoMonthCalendar(hire.cuso, hire.versionId, "all_in"),
      ).toBe(true);
      expect(await posts(hire.versionId)).toBe(SCALE_POSTS);
    });

    // Local e2e, 2026-11-25: the plan ended between production's two reads
    // and a Scale month started for a Cuso nobody paid for any more.
    it("writes nothing once the plan has ended, at any level", async () => {
      const hire = await seedCuso({ byCore: true });
      answerEvery();
      await prisma.polarSubscription.updateMany({
        where: { projectId: hire.projectId },
        data: { status: "canceled", endedAt: new Date() },
      });
      for (const level of ["steady", "all_in"] as const)
        expect(
          await runCmoMonthCalendar(hire.cuso, hire.versionId, level),
        ).toBe(false);
      expect(generateText).not.toHaveBeenCalled();
      expect((await stored(hire.versionId)).monthWriter?.state).toBe(
        "examples",
      );
    });

    it("makes a month Cuso wrote before cmo-v22 as it always was", async () => {
      const hire = await seedCuso({ byCore: false });
      const read = await production(hire.cuso);
      expect(read.status.state).not.toBe("planning");
      expect(read.status.floor).toBeNull();
      expect(
        await runCmoMonthCalendar(hire.cuso, hire.versionId, "steady"),
      ).toBe(false);
      expect(generateText).not.toHaveBeenCalled();
      expect((await stored(hire.versionId)).calendar).toHaveLength(3);
    });
  },
);
