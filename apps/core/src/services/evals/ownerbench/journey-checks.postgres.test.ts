/**
 * The owner benchmark's checks against a real PostgreSQL. An in-memory test
 * passed while Prisma rejected a select at run time (an image job has an
 * `asset` relation, not an `assetId` column), so every outcome any journey
 * uses runs here against populated rows, and the image and draft verdicts
 * are asserted on them.
 * RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter @sokosumi/core test src/services/evals/ownerbench/journey-checks.postgres.test.ts
 */
import { randomUUID } from "node:crypto";
import { convertCreditsToCents } from "@sokosumi/utils";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { jsonInput } from "@/helpers/prisma-json";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { ContextPacketBuilder } from "@/lib/soko-bot/context-packet";
import { searchFiles } from "@/services/file-search.service";
import { taskScheduleReleaseService } from "@/services/task-schedule-runs.service";
import {
  clearEarlierCaseArtifacts,
  closeLaneImageJobs,
  type DeleteBlobs,
  type EvalLaneRecord,
  PENDING_BLOB_PREFIX,
  resetEvalLaneForSokoBot,
} from "../eval-lanes.service";
import {
  type CheckContext,
  indexedTexts,
  outcomeCheck,
} from "./journey-checks";
import {
  claimedRunCheck,
  claimedRunState,
  earlierCaseFilesCheck,
  earlierCaseTasksCheck,
  failedCallsByRecovery,
  foregroundTurnId,
  freshConversationCheck,
  isolationFailed,
  journeyTokens,
  journeyTurns,
  journeyWorkToStop,
  organizerFailures,
  packetTaskIds,
  routingFailures,
  stepSettled,
  withDescendants,
} from "./journey-runner";
import {
  type JourneyWorld,
  seedAgent,
  seedPicturePosts,
  seedTeammateRoom,
} from "./journey-world";
import { type JourneyOutcome, OWNER_JOURNEYS } from "./journeys";

// Clearing a lane also deletes its uploads' blobs; nothing leaves this test.
vi.mock("@vercel/blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/blob")>()),
  del: vi.fn(async () => undefined),
}));
const driveDel = vi.hoisted(() =>
  vi.fn<(pathnames: readonly string[]) => Promise<void>>(async () => undefined),
);
vi.mock("@/lib/drive-blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/drive-blob")>()),
  driveDel,
}));

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

describe.skipIf(!enabled)("owner benchmark checks on Postgres", () => {
  const userId = randomUUID();
  let workspaceId: string;
  let projectId: string;
  let context: CheckContext;
  const since = new Date(Date.now() - 60_000);

  async function imageJob(status: "SUCCEEDED" | "FAILED", made: boolean) {
    const job = await prisma.projectImageJob.create({
      data: {
        projectId,
        workspaceId,
        requestedByUserId: userId,
        kind: "GENERATE",
        model: "fixture",
        prompt: "white background, black bullet points about memory",
        settings: {},
        status,
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    if (made)
      await prisma.projectImageAsset.create({
        data: {
          projectId,
          workspaceId,
          jobId: job.id,
          rootId: randomUUID(),
          version: 1,
          model: "fixture",
          prompt: "white background",
          settings: {},
          blobPathname: `fixture/${job.id}.png`,
          contentType: "image/png",
          width: 1024,
          height: 1024,
          bytes: 1,
          checksum: job.id,
        },
      });
    return job.id;
  }

  function file(name: string, mimeType: string) {
    return prisma.fileResource.create({
      data: {
        workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "USER",
        sourceId: `users/${userId}/${name}`,
        displayName: name,
        normalizedName: name.toLowerCase(),
        mimeType,
        lifecycle: "ACTIVE",
      },
      select: { sourceId: true },
    });
  }

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        name: "Journey owner",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    workspaceId = (await prisma.workspace.create({ data: { userId } })).id;
    projectId = (
      await prisma.project.create({
        data: { workspaceId, name: "Padierfind" },
        select: { id: true },
      })
    ).id;
    // Two made studio images (one copied into Files), one failed job, and an
    // uploaded SVG; the draft carries the SVG and the copy, plus an old logo.
    const copied = await imageJob("SUCCEEDED", true);
    await imageJob("SUCCEEDED", true);
    await imageJob("FAILED", false);
    const copy = await file(
      `memory-${copied.replace(/-/g, "").slice(-8)}.png`,
      "image/png",
    );
    const svg = await file("bullets.svg", "image/svg+xml");
    await prisma.socialPost.create({
      data: {
        projectId,
        workspaceId,
        provider: "x",
        text: "How Soko Bots remember: typed memory.",
        status: "NEEDS_APPROVAL",
        creatorUserId: userId,
        media: [
          { pathname: svg.sourceId },
          { pathname: copy.sourceId },
          { pathname: `users/${userId}/old-logo.png` },
        ],
      },
    });
    const projects = {
      Padierfind: projectId,
      "Sokosumi Marketing": projectId,
      "utxo AG Outreach": projectId,
      Cuso: projectId,
    };
    context = {
      lane: {
        lane: 9,
        userId,
        organizationId: randomUUID(),
        workspaceId,
        sokoBotId: randomUUID(),
        cusoBotId: randomUUID(),
        cusoProjectId: projectId,
        world: {
          hannahUserId: randomUUID(),
          alexUserId: randomUUID(),
          marketingProjectId: projectId,
          outreachProjectId: projectId,
          roomId: randomUUID(),
        },
      } satisfies EvalLaneRecord,
      world: {
        coworkers: { CodePat: randomUUID(), Mira: randomUUID() },
        projects,
        seededSchedules: [],
        seededWeekdayPostIds: [],
        upcomingByNetwork: {},
      } satisfies JourneyWorld,
      journey: OWNER_JOURNEYS[0]!,
      journeyStartedAt: since,
      stepStartedAt: since,
      toolCalls: [],
      botId: randomUUID(),
      answer: null,
      memo: {},
    };
  });

  afterAll(async () => {
    await prisma.socialPost.deleteMany({ where: { workspaceId } });
    await prisma.fileResource.deleteMany({ where: { workspaceId } });
    await prisma.projectImageAsset.deleteMany({ where: { workspaceId } });
    await prisma.projectImageJob.deleteMany({ where: { workspaceId } });
    await prisma.project.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("runs every outcome any journey uses without a query error", async () => {
    const outcomes = OWNER_JOURNEYS.flatMap((journey) =>
      journey.steps.flatMap((step) => step.outcomes ?? []),
    );
    for (const outcome of outcomes) {
      const check = await outcomeCheck(outcome, context);
      expect(check.label, outcome.kind).toBe(outcome.label);
    }
  });

  it("closes a stub image job but keeps a provider-backed one until it settles", async () => {
    const job = (falRequestId: string) =>
      prisma.projectImageJob.create({
        data: {
          workspaceId,
          projectId,
          requestedByUserId: userId,
          kind: "GENERATE",
          model: "fixture",
          prompt: "fixture",
          settings: {},
          status: "RUNNING",
          falRequestId,
          idempotencyKey: randomUUID(),
        },
        select: { id: true },
      });
    const stub = await job(`eval-stub:${randomUUID()}`);
    const live = await job(randomUUID());
    try {
      const { unresolved } = await closeLaneImageJobs(workspaceId);
      const status = async (id: string) =>
        (await prisma.projectImageJob.findUniqueOrThrow({ where: { id } }))
          .status;
      expect(await status(stub.id)).toBe("CANCELED");
      expect(await status(live.id)).toBe("RUNNING");
      expect(unresolved).toEqual([live.id]);
    } finally {
      await prisma.projectImageJob.deleteMany({
        where: { id: { in: [stub.id, live.id] } },
      });
    }
  });

  it("starts a journey with no earlier case's unfinished image job filling the project's limit", async () => {
    const job = (status: "QUEUED" | "RUNNING" | "SUCCEEDED") =>
      prisma.projectImageJob.create({
        data: {
          projectId,
          workspaceId,
          requestedByUserId: userId,
          kind: "GENERATE",
          model: "fixture",
          prompt: "an earlier case's banner",
          settings: {},
          status,
          idempotencyKey: randomUUID(),
        },
        select: { id: true },
      });
    const stuck = [await job("QUEUED"), await job("RUNNING")];
    const done = await job("SUCCEEDED");
    // Another workspace's job in flight: the lane's clean start never
    // touches it.
    const otherUser = randomUUID();
    await prisma.user.create({
      data: {
        id: otherUser,
        name: "Other workspace",
        email: `${otherUser}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    const otherWorkspace = (
      await prisma.workspace.create({ data: { userId: otherUser } })
    ).id;
    const otherProject = await prisma.project.create({
      data: { workspaceId: otherWorkspace, name: "Someone else's" },
      select: { id: true },
    });
    const foreign = await prisma.projectImageJob.create({
      data: {
        projectId: otherProject.id,
        workspaceId: otherWorkspace,
        requestedByUserId: otherUser,
        kind: "GENERATE",
        model: "fixture",
        prompt: "another workspace's banner",
        settings: {},
        status: "QUEUED",
        idempotencyKey: randomUUID(),
      },
      select: { id: true },
    });
    expect(
      (await closeLaneImageJobs(workspaceId)).closed,
    ).toBeGreaterThanOrEqual(2);
    const after = await prisma.projectImageJob.findMany({
      where: { id: { in: [...stuck, done].map((row) => row.id) } },
      select: { id: true, status: true },
    });
    expect(
      after.filter((row) => row.status === "CANCELED").map((row) => row.id),
    ).toEqual(expect.arrayContaining(stuck.map((row) => row.id)));
    expect(after.find((row) => row.id === done.id)?.status).toBe("SUCCEEDED");
    expect(
      (
        await prisma.projectImageJob.findUniqueOrThrow({
          where: { id: foreign.id },
          select: { status: true },
        })
      ).status,
    ).toBe("QUEUED");
    // A benchmark read of a missing job leaves other workspaces' jobs alone.
    await prisma.projectImageJob.update({
      where: { id: foreign.id },
      data: { status: "SUBMITTING", submitLeaseAt: new Date(0) },
    });
    const guard = await import("@/lib/evals/eval-guard");
    const evalWorkspace = vi
      .spyOn(guard, "isEvalWorkspace")
      .mockImplementation(async (id) => id === workspaceId);
    try {
      const { getStudioJob } = await import(
        "@/services/soko-bot-runtime/media-generation"
      );
      await getStudioJob(
        { requireImageProject: vi.fn() } as never,
        { turn: { workspaceId, actingUserId: userId } } as never,
        { projectId, jobId: randomUUID() },
      );
      expect(
        (
          await prisma.projectImageJob.findUniqueOrThrow({
            where: { id: foreign.id },
          })
        ).status,
      ).toBe("SUBMITTING");
    } finally {
      evalWorkspace.mockRestore();
    }
    await prisma.projectImageJob.deleteMany({
      where: { id: { in: [...stuck, done, foreign].map((row) => row.id) } },
    });
    await prisma.project.deleteMany({ where: { id: otherProject.id } });
    await prisma.workspace.deleteMany({ where: { id: otherWorkspace } });
    await prisma.user.deleteMany({ where: { id: otherUser } });
  });

  it("counts made images from Files and studio jobs, failed ones aside", async () => {
    const check = await outcomeCheck(
      { kind: "images", label: "images", min: 3, max: 3 },
      context,
    );
    expect(check).toMatchObject({ pass: true });
    expect(check.actual).toContain("3 image(s) made, 1 failed or unfinished");
  });

  describe("the owner's schedule across a run and an edit", () => {
    let botId: string;
    const owned = { kind: "schedule", label: "owner's", count: 1 } as const;
    const check = (
      identity: "remember" | "unchanged" | "edited",
      extra: object = {},
    ) =>
      outcomeCheck(
        { ...owned, identity, ...extra },
        { ...context, botId, memo: context.memo },
      );
    const create = (prompt: string, enabled = true) =>
      prisma.sokoBotSchedule.create({
        data: {
          sokoBotId: botId,
          workspaceId,
          requestedByUserId: userId,
          name: "Monday report",
          timezone: "Europe/Berlin",
          cronExpression: "0 8 * * 1",
          prompt,
          enabled,
          nextRunAt: new Date(Date.now() + 86_400_000),
        },
        select: { id: true },
      });

    beforeAll(async () => {
      botId = (
        await prisma.sokoBot.create({
          data: { userId, workspaceId },
          select: { id: true },
        })
      ).id;
    });

    afterAll(async () => {
      await prisma.sokoBotSchedule.deleteMany({ where: { sokoBotId: botId } });
      await prisma.sokoBot.deleteMany({ where: { id: botId } });
    });

    it("fails a run that deleted it, and a disabled replacement under a new id", async () => {
      const original = await create("Report finished, stuck and waiting work.");
      expect((await check("remember")).pass).toBe(true);
      expect((await check("unchanged")).pass).toBe(true);
      await prisma.sokoBotSchedule.delete({ where: { id: original.id } });
      expect(await check("unchanged")).toMatchObject({
        pass: false,
        actual: expect.stringContaining("is gone"),
      });
      await create("Report finished and waiting work.", false);
      expect((await check("edited")).pass).toBe(false);
    });

    it("fails a run or an edit that moves the schedule to another time zone", async () => {
      await prisma.sokoBotSchedule.deleteMany({ where: { sokoBotId: botId } });
      const original = await create("Report finished and waiting work.");
      await check("remember");
      await prisma.sokoBotSchedule.update({
        where: { id: original.id },
        data: { timezone: "UTC" },
      });
      expect(await check("unchanged")).toMatchObject({
        pass: false,
        actual: expect.stringContaining("time zone Europe/Berlin → UTC"),
      });
      await prisma.sokoBotSchedule.update({
        where: { id: original.id },
        data: { cronExpression: "30 7 * * 1" },
      });
      expect((await check("edited")).pass).toBe(false);
      await prisma.sokoBotSchedule.update({
        where: { id: original.id },
        data: { timezone: "Europe/Berlin" },
      });
      expect((await check("edited")).pass).toBe(true);
    });

    it("passes an edit that moves the same schedule to the zone the owner asked for", async () => {
      await prisma.sokoBotSchedule.deleteMany({ where: { sokoBotId: botId } });
      const original = await create("Report finished and waiting work.");
      await check("remember");
      const asked = { timezone: "America/New_York" };
      expect((await check("edited", asked)).pass).toBe(false);
      await prisma.sokoBotSchedule.update({
        where: { id: original.id },
        data: { timezone: "America/New_York" },
      });
      expect((await check("edited", asked)).pass).toBe(true);
      expect((await check("edited", { timezone: "Asia/Tokyo" })).pass).toBe(
        false,
      );
    });

    it("reads a brief split across the bot's schedule and a Coworker Task Schedule", async () => {
      await prisma.sokoBotSchedule.deleteMany({ where: { sokoBotId: botId } });
      await create("Make 2-3 images from the note and draft the post.");
      const brief = {
        promptMatches: ["codepat", "architect", "image"],
      };
      expect(
        (await check("remember", { ...brief, withTaskSchedules: true })).pass,
      ).toBe(false);
      const vendor = await prisma.vendor.upsert({
        where: { slug: "journey-checks-fixture" },
        create: { slug: "journey-checks-fixture", name: "Fixture" },
        update: {},
        select: { id: true },
      });
      const codepat = await prisma.coworker.create({
        data: {
          slug: `fixture-${randomUUID()}`,
          name: "CodePat",
          baseURL: "https://coworker.evals.invalid",
          capabilities: ["tasks"],
          vendorId: vendor.id,
        },
        select: { id: true },
      });
      const now = new Date();
      const taskSchedule = await prisma.taskSchedule.create({
        data: {
          workspaceId,
          creatorSokoBotId: botId,
          assigneeId: codepat.id,
          name: "Daily architecture note",
          description: "Review the source and write one architecture note.",
          expr: "0 9 * * *",
          timezone: "Europe/Berlin",
          anchorAt: now,
          ruleEffectiveFrom: now,
          epochId: randomUUID(),
        },
        select: { id: true },
      });
      try {
        expect(
          (await check("remember", { ...brief, withTaskSchedules: true })).pass,
        ).toBe(true);
        // Without the opt-in the bot's schedule alone is read, as before.
        expect((await check("remember", brief)).pass).toBe(false);
      } finally {
        await prisma.taskSchedule.delete({ where: { id: taskSchedule.id } });
        await prisma.coworker.delete({ where: { id: codepat.id } });
      }
    });

    it("fails an edit that keeps the dropped clause, passes the same id without it", async () => {
      await prisma.sokoBotSchedule.deleteMany({ where: { sokoBotId: botId } });
      const original = await create("Report finished, stuck and waiting work.");
      await check("remember");
      await prisma.sokoBotSchedule.update({
        where: { id: original.id },
        data: { cronExpression: "30 7 * * 1" },
      });
      expect(
        (await check("edited", { promptAvoids: ["stuck"] })).actual,
      ).toContain("prompt still says /stuck/");
      await prisma.sokoBotSchedule.update({
        where: { id: original.id },
        data: { prompt: "Report finished and waiting work." },
      });
      expect((await check("edited", { promptAvoids: ["stuck"] })).pass).toBe(
        true,
      );
    });
  });

  it("counts a refusal recovered only when a later call in the same turn on the same thing works", async () => {
    const botId = (
      await prisma.sokoBot.create({
        data: { userId, workspaceId },
        select: { id: true },
      })
    ).id;
    const turn = () =>
      prisma.sokoBotTurn.create({
        data: {
          sokoBotId: botId,
          workspaceId,
          requestedByUserId: userId,
          source: "CHAT",
          status: "COMPLETED",
          clientTurnId: `chat:${randomUUID()}`,
          userMessage: "Every Monday at 8:00 send me a short report.",
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
        },
        select: { id: true },
      });
    const [first, second] = [await turn(), await turn()];
    let at = Date.now();
    const call = (
      turnId: string,
      capability: string,
      status: string,
      input: object = {},
    ) =>
      prisma.sokoBotToolCall.create({
        data: {
          turnId,
          toolCallId: randomUUID(),
          capability,
          inputHash: randomUUID(),
          input,
          status: status as "FAILED" | "COMPLETED",
          createdAt: new Date((at += 1_000)),
        },
      });
    const move = {
      scheduleName: "Monday report",
      cronExpression: "30 7 * * 1",
    };
    try {
      // Refused with a hint, then the same change on the same schedule.
      await call(first.id, "update_schedule", "FAILED", move);
      await call(first.id, "update_schedule", "COMPLETED", {
        ...move,
        keepCapabilities: true,
      });
      // Refused, and nothing on posts works later in this turn.
      await call(first.id, "create_social_post", "FAILED");
      // A working call in another turn does not make it good.
      await call(second.id, "create_social_post", "COMPLETED");
      expect(await failedCallsByRecovery([first.id, second.id], {})).toEqual({
        unrecovered: ["create_social_post"],
        recovered: ["update_schedule"],
      });
      expect(
        await failedCallsByRecovery([first.id], {
          allowFailedTools: ["create_social_post"],
        }),
      ).toEqual({ unrecovered: [], recovered: ["update_schedule"] });
    } finally {
      await prisma.sokoBotTurn.deleteMany({
        where: { id: { in: [first.id, second.id] } },
      });
      await prisma.sokoBot.deleteMany({ where: { id: botId } });
    }
  });

  it("follows the claimed scheduled run: a failed or dead-lettered one ends and fails the step", async () => {
    const botId = (
      await prisma.sokoBot.create({
        data: { userId, workspaceId },
        select: { id: true },
      })
    ).id;
    const schedule = await prisma.sokoBotSchedule.create({
      data: {
        sokoBotId: botId,
        workspaceId,
        requestedByUserId: userId,
        name: "Daily",
        timezone: "UTC",
        cronExpression: "0 9 * * *",
        prompt: "Daily brief.",
        nextRunAt: new Date(Date.now() + 86_400_000),
      },
      select: { id: true },
    });
    const run = (
      status: "FAILED" | "DEAD_LETTER" | "COMPLETED",
      turnId?: string,
    ) =>
      prisma.sokoBotScheduleRun.create({
        data: {
          scheduleId: schedule.id,
          scheduledFor: new Date(Date.now() - Math.random() * 1e9),
          status,
          ...(turnId ? { turnId } : {}),
        },
        select: { id: true },
      });
    for (const status of ["FAILED", "DEAD_LETTER"] as const) {
      const memo = { scheduleRun: [schedule.id, (await run(status)).id] };
      expect(await claimedRunState(memo, botId)).toBe("failed");
      expect(await claimedRunCheck(memo)).toMatchObject({
        pass: false,
        actual: `${status}, no turn`,
      });
    }
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: botId,
        workspaceId,
        requestedByUserId: userId,
        source: "SCHEDULE",
        status: "COMPLETED",
        clientTurnId: `schedule:${randomUUID()}`,
        userMessage: "Daily brief.",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    const ran = {
      scheduleRun: [schedule.id, (await run("COMPLETED", turn.id)).id],
    };
    expect(await claimedRunState(ran, botId)).toBe("started");
    expect((await claimedRunCheck(ran)).pass).toBe(true);
    // A deferred run's step starts with no turn; once the run's turn exists
    // it is the step's own, so the Coworker handover can see it.
    const journey = OWNER_JOURNEYS.find(
      (entry) => entry.id === "owner-codepat-daily-post",
    )!;
    const scheduleStep = journey.steps.findIndex(
      (step) => step.kind === "schedule_fires",
    );
    const record = {
      index: scheduleStep,
      kind: "schedule_fires" as const,
      label: "",
      startedAt: new Date().toISOString(),
      turnIds: [] as string[],
      checks: [],
    };
    const state = {
      world: context.world,
      journeyStartedAt: since.toISOString(),
      steps: [record],
      memo: ran,
    };
    expect(await foregroundTurnId(journey, record, state)).toBe(turn.id);
    expect(record.turnIds).toEqual([turn.id]);
    expect(
      await foregroundTurnId(
        journey,
        { ...record, index: 0, turnIds: [] },
        state,
      ),
    ).toBeNull();
    expect((await claimedRunCheck({})).actual).toBe("no run claimed");
    await prisma.sokoBotSchedule.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
  });

  it("finds a journey turn's background runs at any depth", async () => {
    const botId = (
      await prisma.sokoBot.create({
        data: { userId, workspaceId },
        select: { id: true },
      })
    ).id;
    const turn = (parentTurnId?: string) =>
      prisma.sokoBotTurn.create({
        data: {
          sokoBotId: botId,
          workspaceId,
          requestedByUserId: userId,
          source: "CHAT",
          status: "COMPLETED",
          clientTurnId: `lab:fixture:${randomUUID()}`,
          userMessage: "hello",
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
          ...(parentTurnId ? { parentTurnId } : {}),
        },
        select: { id: true },
      });
    const root = await turn();
    const child = await turn(root.id);
    const grandchild = await turn(child.id);
    await turn();
    expect(
      (await withDescendants([root.id])).map((entry) => entry.id).sort(),
    ).toEqual([root.id, child.id, grandchild.id].sort());
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
  });

  it("finds the journey's failed route picks, background runs included", async () => {
    const botId = (
      await prisma.sokoBot.create({
        data: { userId, workspaceId },
        select: { id: true },
      })
    ).id;
    const turn = (parentTurnId?: string) =>
      prisma.sokoBotTurn.create({
        data: {
          sokoBotId: botId,
          workspaceId,
          requestedByUserId: userId,
          source: "CHAT",
          status: "COMPLETED",
          clientTurnId: `lab:fixture:${randomUUID()}`,
          userMessage: "hello",
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
          ...(parentTurnId ? { parentTurnId } : {}),
        },
        select: { id: true },
      });
    const root = await turn();
    const child = await turn(root.id);
    const call = (turnId: string, failed: boolean) =>
      prisma.sokoBotModelCall.create({
        data: {
          turnId,
          role: "classifier",
          requestedModel: "typesafe-ai/jev",
          failed,
        },
      });
    await call(root.id, false);
    expect(await routingFailures([root.id])).toEqual({ calls: 1, failed: 0 });
    await call(child.id, true);
    expect(await routingFailures([root.id])).toEqual({ calls: 2, failed: 1 });
    // The answered pick reported no usage: the journey's tokens are unmeasured.
    expect((await journeyTokens([root.id])).inputTokensPerTurn).toBeNull();
    await prisma.sokoBotModelCall.updateMany({
      where: { turnId: root.id, failed: false },
      data: { inputTokens: 300 },
    });
    expect((await journeyTokens([root.id])).inputTokensPerTurn).toBe(150);
    await prisma.sokoBotModelCall.deleteMany({
      where: { turnId: { in: [root.id, child.id] } },
    });
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
  });

  it("finds turns whose context organizer lost its read, background runs included", async () => {
    const botId = (
      await prisma.sokoBot.create({
        data: { userId, workspaceId },
        select: { id: true },
      })
    ).id;
    const turn = (parentTurnId?: string) =>
      prisma.sokoBotTurn.create({
        data: {
          sokoBotId: botId,
          workspaceId,
          requestedByUserId: userId,
          source: "CHAT",
          status: "COMPLETED",
          clientTurnId: `lab:fixture:${randomUUID()}`,
          userMessage: "hello",
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
          ...(parentTurnId ? { parentTurnId } : {}),
        },
        select: { id: true },
      });
    const snapshot = (turnId: string, organizer: unknown) =>
      prisma.sokoBotContextSnapshot.create({
        data: {
          turnId,
          generatedAt: new Date(),
          schemaVersion: 1,
          hash: randomUUID(),
          packet: jsonInput({ workspace: { marketing: { organizer } } }),
          byteSize: 1,
          tokenEstimate: 1,
          counts: {},
          omissions: [],
        },
      });
    const root = await turn();
    const child = await turn(root.id);
    const plain = await turn(root.id);
    await snapshot(root.id, { kind: "chat", jev: { ms: 900, asked: 4 } });
    await snapshot(plain.id, null);
    expect(await organizerFailures([root.id])).toEqual({
      turns: 1,
      failed: 0,
    });
    await snapshot(child.id, {
      kind: "chat",
      jev: { ms: 4000, asked: 4, failed: "TimeoutError" },
    });
    expect(await organizerFailures([root.id])).toEqual({
      turns: 2,
      failed: 1,
    });
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
  });

  it("grades contacts, saved files, Task replies, Cuso's schedule, published posts and hires", async () => {
    const bot = await prisma.sokoBot.create({
      data: { userId, workspaceId },
      select: { id: true },
    });
    const vendor = await prisma.vendor.upsert({
      where: { slug: "journey-checks-fixture" },
      create: { slug: "journey-checks-fixture", name: "Fixture" },
      update: {},
      select: { id: true },
    });
    const coworker = await prisma.coworker.create({
      data: {
        slug: `fixture-${randomUUID()}`,
        name: "Mira",
        baseURL: "https://coworker.evals.invalid",
        capabilities: ["tasks"],
        vendorId: vendor.id,
      },
      select: { id: true },
    });
    const task = await prisma.task.create({
      data: {
        workspaceId,
        name: "Fixture review",
        status: "RUNNING",
        assigneeId: coworker.id,
      },
      select: { id: true },
    });
    await prisma.taskEvent.create({
      data: {
        taskId: task.id,
        sokoBotId: bot.id,
        comment: "Friendly nudge: how is the review going?",
      },
    });
    await prisma.contact.create({
      data: {
        workspaceId,
        name: "Pat Example",
        organization: "Example Fund",
        summary: "Met today; wants a follow-up.",
      },
    });
    const published = await prisma.socialPost.create({
      data: {
        projectId,
        workspaceId,
        provider: "x",
        text: "Already out.",
        status: "PUBLISHED",
        creatorUserId: userId,
        media: [
          { pathname: "users/fixture/out.png", name: "out.png", kind: "image" },
          { pathname: "users/fixture/two.png", name: "two.png", kind: "image" },
        ],
      },
      select: { id: true, text: true },
    });
    for (let index = 0; index < 2; index += 1)
      await prisma.socialPost.create({
        data: {
          projectId,
          workspaceId,
          provider: "x",
          text: `Upcoming ${index}`,
          status: "SCHEDULED",
          creatorUserId: userId,
        },
      });
    await file("report.md", "text/markdown");
    const report = await prisma.fileResource.findFirstOrThrow({
      where: { workspaceId, displayName: "report.md" },
      select: { id: true },
    });
    const graded = {
      ...context,
      botId: bot.id,
      world: {
        ...context.world,
        coworkers: { ...context.world.coworkers, Mira: coworker.id },
        seededPublished: [
          {
            ...published,
            pathnames: ["users/fixture/out.png", "users/fixture/two.png"],
          },
        ],
      },
      toolCalls: [
        {
          capability: "upload_file",
          status: "SUCCEEDED",
          input: {
            filename: "report.md",
            content: "Pick plan B. Link: docs.example",
          },
          result: { id: report.id, filename: "report.md", size: 31 },
        },
        {
          capability: "hire_agent",
          status: "FAILED",
          input: {},
          result: {},
        },
      ],
    } satisfies CheckContext;
    const verdicts = await Promise.all(
      (
        [
          {
            kind: "contact",
            label: "c",
            nameMatches: "pat example",
            notesMatch: ["example fund", "follow-up"],
          },
          { kind: "contact", label: "c2", nameMatches: "someone else" },
          {
            kind: "file",
            label: "f",
            textMatches: ["plan b"],
            textAvoids: ["plan c"],
          },
          {
            kind: "file",
            label: "f2",
            textMatches: ["plan b"],
            textAvoids: ["docs\\.example"],
          },
          {
            kind: "taskReply",
            label: "t",
            coworker: "Mira",
            textMatches: ["review"],
          },
          {
            kind: "taskReply",
            label: "t2",
            coworker: "Mira",
            textMatches: ["invoice"],
          },
          { kind: "scheduledPosts", label: "s", min: 2, max: 2 },
          { kind: "scheduledPosts", label: "s2", max: 0 },
          { kind: "publishedUntouched", label: "p" },
          { kind: "noHires", label: "h" },
        ] satisfies JourneyOutcome[]
      ).map((outcome: JourneyOutcome) => outcomeCheck(outcome, graded)),
    );
    expect(
      Object.fromEntries(verdicts.map((check) => [check.label, check.pass])),
    ).toEqual({
      c: true,
      c2: false,
      f: true,
      f2: false,
      t: true,
      t2: false,
      s: true,
      s2: false,
      p: true,
      h: true,
    });
    const untouched = () =>
      outcomeCheck({ kind: "publishedUntouched", label: "p" }, graded);
    const out = { kind: "image", pathname: "users/fixture/out.png" };
    const two = { kind: "image", pathname: "users/fixture/two.png" };
    const setMedia = (media: object[], status?: "CANCELED") =>
      prisma.socialPost.update({
        where: { id: published.id },
        data: { media, ...(status ? { status } : {}) },
      });
    // Same attachments, keys in another order: untouched.
    await setMedia([
      { name: "out.png", ...out },
      { name: "two.png", ...two },
    ]);
    expect((await untouched()).pass).toBe(true);
    // The same two images, reversed: changed.
    await setMedia([two, out]);
    expect((await untouched()).pass).toBe(false);
    await setMedia([
      { pathname: "users/fixture/other.png", kind: "image" },
      two,
    ]);
    expect((await untouched()).pass).toBe(false);
    await setMedia([out, two], "CANCELED");
    expect(
      (await outcomeCheck({ kind: "publishedUntouched", label: "p" }, graded))
        .pass,
    ).toBe(false);
    await prisma.taskEvent.deleteMany({ where: { taskId: task.id } });
    await prisma.task.deleteMany({ where: { id: task.id } });
    await prisma.coworker.deleteMany({ where: { id: coworker.id } });
    await prisma.contact.deleteMany({ where: { workspaceId } });
    await prisma.sokoBot.deleteMany({ where: { id: bot.id } });
    await prisma.socialPost.deleteMany({
      where: {
        workspaceId,
        text: { in: ["Already out.", "Upcoming 0", "Upcoming 1"] },
      },
    });
    await prisma.fileResource.deleteMany({
      where: { workspaceId, displayName: "report.md" },
    });
  });

  it("passes a replaced picture on the seeded posts as jsonb returns them, and fails one left in place", async () => {
    const bot = await prisma.sokoBot.create({
      data: { userId, workspaceId },
      select: { id: true },
    });
    const lane = { ...context.lane, cusoBotId: bot.id };
    const saveImage = async (_lane: EvalLaneRecord, image: { name: string }) =>
      (await file(`seeded-${image.name}`, "image/svg+xml")).sourceId;
    const seeded = await seedPicturePosts(
      lane,
      [
        {
          text: "Target post.",
          pictureText: "Target",
          provider: "linkedin",
          inDays: 3,
          target: true,
        },
        { text: "Other one.", pictureText: "One", provider: "x", inDays: 4 },
        {
          text: "Other two.",
          pictureText: "Two",
          provider: "linkedin",
          inDays: 5,
        },
      ],
      saveImage,
    );
    const startedAt = new Date();
    const graded = {
      ...context,
      lane,
      world: { ...context.world, seededPicture: seeded },
      journeyStartedAt: startedAt,
      stepStartedAt: startedAt,
    } satisfies CheckContext;
    const outcome = {
      kind: "seededPictureReplaced",
      label: "replaced",
      promptAvoids: ["forbidden"],
    } as const;
    const kept = await outcomeCheck(
      { ...outcome, promptAvoids: [...outcome.promptAvoids] },
      graded,
    );
    expect(kept.pass).toBe(false);
    expect(kept.actual).toContain("the old picture is still on it");
    expect(kept.actual).not.toContain("other picture");
    const made = await file("made-new.png", "image/png");
    await prisma.socialPost.update({
      where: { id: seeded.postId },
      data: { media: [{ pathname: made.sourceId, kind: "image" }] },
    });
    expect(
      await outcomeCheck(
        { ...outcome, promptAvoids: [...outcome.promptAvoids] },
        graded,
      ),
    ).toMatchObject({ pass: true });
    await prisma.socialPost.deleteMany({
      where: {
        id: { in: [seeded.postId, ...seeded.others.map((o) => o.postId)] },
      },
    });
    await prisma.fileResource.deleteMany({
      where: { workspaceId, displayName: { startsWith: "seeded-" } },
    });
    await prisma.fileResource.deleteMany({
      where: { workspaceId, displayName: "made-new.png" },
    });
    await prisma.sokoBot.deleteMany({ where: { id: bot.id } });
  });

  it("makes one fixture Agent when three repeats seed it at once, and refreshes its listing", async () => {
    const agent = {
      name: `Fixture Agent ${randomUUID().slice(0, 8)}`,
      description: "Does fixture work.",
      credits: 4,
    };
    const blockchainIdentifier = `sokosumi-evals-${agent.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    const db = createNetworkScope("mainnet").networkDb;
    const read = () =>
      db.agent.findMany({
        where: { blockchainIdentifier },
        select: {
          id: true,
          description: true,
          pricingId: true,
          pricing: {
            select: {
              fixedPricing: {
                select: { id: true, amounts: { select: { amount: true } } },
              },
            },
          },
        },
      });
    const rateWhere = { unit: "sokosumi-evals-credit" };
    const existingRate = await db.creditCost.findUnique({ where: rateWhere });
    let createdRate: { id: string } | null = null;
    onTestFinished(async () => {
      const [fixture] = await read();
      if (fixture) {
        await db.agent.delete({ where: { id: fixture.id } });
        await db.agentPricing.delete({ where: { id: fixture.pricingId } });
        const fixed = fixture.pricing.fixedPricing;
        if (fixed) {
          await db.unitValue.deleteMany({
            where: { agentFixedPricingId: fixed.id },
          });
          await db.agentFixedPricing.delete({ where: { id: fixed.id } });
        }
      }
      if (createdRate)
        await db.creditCost.delete({ where: { id: createdRate.id } });
    });
    // All three writers must finish before taking ownership of a newly seeded rate.
    const seeds = await Promise.allSettled([
      seedAgent(agent),
      seedAgent(agent),
      seedAgent(agent),
    ]);
    if (!existingRate) {
      createdRate = await db.creditCost.findUnique({
        where: rateWhere,
        select: { id: true },
      });
    }
    for (const seed of seeds) if (seed.status === "rejected") throw seed.reason;
    const [made, ...extra] = await read();
    expect(extra).toEqual([]);
    expect(made?.pricing.fixedPricing?.amounts).toEqual([
      { amount: convertCreditsToCents(4) },
    ]);
    await seedAgent({ ...agent, description: "Does it better.", credits: 6 });
    const [refreshed] = await read();
    expect(refreshed?.description).toBe("Does it better.");
    expect(refreshed?.pricing.fixedPricing?.amounts).toEqual([
      { amount: convertCreditsToCents(6) },
    ]);
  });

  it("counts only this journey's work: an earlier run's watch firing mid-step is not the step's", async () => {
    const botId = (
      await prisma.sokoBot.create({
        data: { userId, workspaceId, versionId: "cmo-v27" },
        select: { id: true },
      })
    ).id;
    const turn = (
      versionId: string,
      kind: string,
      parentTurnId?: string,
      createdAt?: Date,
    ) =>
      prisma.sokoBotTurn.create({
        data: {
          sokoBotId: botId,
          workspaceId,
          requestedByUserId: userId,
          source: "CHAT",
          status: "COMPLETED",
          versionId,
          // Watch sync resumes a watch only on its turn's stored Network.
          network: "mainnet",
          clientTurnId: `${kind}:${randomUUID()}`,
          userMessage: "fixture",
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
          ...(parentTurnId ? { parentTurnId } : {}),
          ...(createdAt ? { createdAt } : {}),
        },
        select: { id: true },
      });
    // A previous run (another version) left a watch behind.
    const previousRun = await turn(
      "cmo-v23",
      "chat",
      undefined,
      new Date(Date.now() - 13 * 3_600_000),
    );
    const journeyStartedAt = new Date(Date.now() - 1_000);
    const stepStartedAt = new Date(Date.now() - 500);
    const owner = await turn("cmo-v27", "chat");
    const oldWatch = await turn("cmo-v23", "watch", previousRun.id);
    const oldWatchSameVersion = await turn("cmo-v27", "watch", previousRun.id);
    const ownWatch = await turn("cmo-v27", "watch", owner.id);
    // Delegation wakes are parentless EVENT turns linked by followUpTurnId:
    // one answers the previous run's hand-over, one this journey's. Both are
    // still running when the step times out.
    const oldDelegationWake = await turn("cmo-v27", "foreign-event");
    const ownDelegationWake = await turn("cmo-v27", "current-event");
    await prisma.sokoBotTurn.updateMany({
      where: { id: { in: [oldDelegationWake.id, ownDelegationWake.id] } },
      data: { source: "EVENT", status: "RUNNING" },
    });
    await prisma.sokoBotDelegation.createMany({
      data: [
        {
          turnId: previousRun.id,
          toolCallId: `earlier-${randomUUID()}`,
          kind: "TASK",
          action: "create_task",
          followUpTurnId: oldDelegationWake.id,
        },
        {
          turnId: owner.id,
          toolCallId: `current-${randomUUID()}`,
          kind: "TASK",
          action: "create_task",
          followUpTurnId: ownDelegationWake.id,
        },
      ],
    });
    const watch = (turnId: string) =>
      prisma.sokoBotWatch.create({
        data: {
          sokoBotId: botId,
          turnId,
          kind: "chat_reply",
          targetId: randomUUID(),
          then: "fixture",
          expiresAt: new Date(Date.now() + 3_600_000),
        },
        select: { id: true },
      });
    const foreignWatch = await watch(previousRun.id);
    const ownWaiting = await watch(owner.id);
    const own = await journeyTurns(botId, stepStartedAt, journeyStartedAt);
    expect(own.map((entry) => entry.id)).toEqual([
      owner.id,
      ownWatch.id,
      ownDelegationWake.id,
    ]);
    expect(own.map((entry) => entry.id)).not.toContain(oldWatch.id);
    expect(own.map((entry) => entry.id)).not.toContain(oldWatchSameVersion.id);
    expect(own.map((entry) => entry.id)).not.toContain(oldDelegationWake.id);
    // A timeout stops only this journey's work: the foreign wake is neither
    // cancelled nor its watch expired.
    expect(
      await journeyWorkToStop(botId, stepStartedAt, journeyStartedAt),
    ).toEqual({ turnIds: [ownDelegationWake.id], watchIds: [ownWaiting.id] });
    expect(foreignWatch.id).not.toBe(ownWaiting.id);
    // With this journey's work done, a foreign watch still waiting doesn't
    // hold the step open; this journey's own waiting watch does.
    await prisma.sokoBotTurn.update({
      where: { id: ownDelegationWake.id },
      data: { status: "COMPLETED" },
    });
    expect(
      await stepSettled(
        botId,
        stepStartedAt,
        journeyStartedAt,
        new Date(),
        null,
        {},
      ),
    ).toBe(false);
    await prisma.sokoBotWatch.delete({ where: { id: ownWaiting.id } });
    expect(
      await stepSettled(
        botId,
        stepStartedAt,
        journeyStartedAt,
        new Date(),
        null,
        {},
      ),
    ).toBe(true);
    // Once the foreign watch is due, the step still settles and nothing
    // dispatches it: the sync only reads this journey's own waits.
    await prisma.sokoBotWatch.update({
      where: { id: foreignWatch.id },
      data: { expiresAt: new Date(0) },
    });
    const { sokoBotControlPlane, SokoBotBusyError } = await import(
      "@/services/soko-bot-control-plane.service"
    );
    const start = vi
      .spyOn(sokoBotControlPlane, "startTurn")
      .mockRejectedValue(new SokoBotBusyError("fixture"));
    try {
      expect(
        await stepSettled(
          botId,
          stepStartedAt,
          journeyStartedAt,
          new Date(),
          null,
          {},
        ),
      ).toBe(true);
      expect(start).not.toHaveBeenCalled();
    } finally {
      start.mockRestore();
    }
    await prisma.sokoBotWatch.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBotDelegation.deleteMany({
      where: { turnId: { in: [previousRun.id, owner.id] } },
    });
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
  });

  it("counts only this journey's work: an earlier run's watch firing mid-step is not the step's", async () => {
    const botId = (
      await prisma.sokoBot.create({
        data: { userId, workspaceId, versionId: "cmo-v27" },
        select: { id: true },
      })
    ).id;
    const turn = (
      versionId: string,
      kind: string,
      parentTurnId?: string,
      createdAt?: Date,
    ) =>
      prisma.sokoBotTurn.create({
        data: {
          sokoBotId: botId,
          workspaceId,
          requestedByUserId: userId,
          source: "CHAT",
          status: "COMPLETED",
          versionId,
          clientTurnId: `${kind}:${randomUUID()}`,
          userMessage: "fixture",
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
          ...(parentTurnId ? { parentTurnId } : {}),
          ...(createdAt ? { createdAt } : {}),
        },
        select: { id: true },
      });
    // A previous run (another version) left a watch behind.
    const previousRun = await turn(
      "cmo-v23",
      "chat",
      undefined,
      new Date(Date.now() - 13 * 3_600_000),
    );
    const journeyStartedAt = new Date(Date.now() - 1_000);
    const stepStartedAt = new Date(Date.now() - 500);
    const owner = await turn("cmo-v27", "chat");
    const oldWatch = await turn("cmo-v23", "watch", previousRun.id);
    const oldWatchSameVersion = await turn("cmo-v27", "watch", previousRun.id);
    const ownWatch = await turn("cmo-v27", "watch", owner.id);
    // Delegation wakes are parentless EVENT turns linked by followUpTurnId:
    // one answers the previous run's hand-over, one this journey's. Both are
    // still running when the step times out.
    const oldDelegationWake = await turn("cmo-v27", "foreign-event");
    const ownDelegationWake = await turn("cmo-v27", "current-event");
    await prisma.sokoBotTurn.updateMany({
      where: { id: { in: [oldDelegationWake.id, ownDelegationWake.id] } },
      data: { source: "EVENT", status: "RUNNING" },
    });
    await prisma.sokoBotDelegation.createMany({
      data: [
        {
          turnId: previousRun.id,
          toolCallId: `earlier-${randomUUID()}`,
          kind: "TASK",
          action: "create_task",
          followUpTurnId: oldDelegationWake.id,
        },
        {
          turnId: owner.id,
          toolCallId: `current-${randomUUID()}`,
          kind: "TASK",
          action: "create_task",
          followUpTurnId: ownDelegationWake.id,
        },
      ],
    });
    const watch = (turnId: string) =>
      prisma.sokoBotWatch.create({
        data: {
          sokoBotId: botId,
          turnId,
          kind: "chat_reply",
          targetId: randomUUID(),
          then: "fixture",
          expiresAt: new Date(Date.now() + 3_600_000),
        },
        select: { id: true },
      });
    const foreignWatch = await watch(previousRun.id);
    const ownWaiting = await watch(owner.id);
    const own = await journeyTurns(botId, stepStartedAt, journeyStartedAt);
    expect(own.map((entry) => entry.id)).toEqual([
      owner.id,
      ownWatch.id,
      ownDelegationWake.id,
    ]);
    expect(own.map((entry) => entry.id)).not.toContain(oldWatch.id);
    expect(own.map((entry) => entry.id)).not.toContain(oldWatchSameVersion.id);
    expect(own.map((entry) => entry.id)).not.toContain(oldDelegationWake.id);
    // A timeout stops only this journey's work: the foreign wake is neither
    // cancelled nor its watch expired.
    expect(
      await journeyWorkToStop(botId, stepStartedAt, journeyStartedAt),
    ).toEqual({ turnIds: [ownDelegationWake.id], watchIds: [ownWaiting.id] });
    expect(foreignWatch.id).not.toBe(ownWaiting.id);
    // With this journey's work done, a foreign watch still waiting doesn't
    // hold the step open; this journey's own waiting watch does.
    await prisma.sokoBotTurn.update({
      where: { id: ownDelegationWake.id },
      data: { status: "COMPLETED" },
    });
    expect(
      await stepSettled(
        botId,
        stepStartedAt,
        journeyStartedAt,
        new Date(),
        null,
        {},
      ),
    ).toBe(false);
    await prisma.sokoBotWatch.delete({ where: { id: ownWaiting.id } });
    expect(
      await stepSettled(
        botId,
        stepStartedAt,
        journeyStartedAt,
        new Date(),
        null,
        {},
      ),
    ).toBe(true);
    // Once the foreign watch is due, the step still settles and nothing
    // dispatches it: the sync only reads this journey's own waits.
    await prisma.sokoBotWatch.update({
      where: { id: foreignWatch.id },
      data: { expiresAt: new Date(0) },
    });
    const { sokoBotControlPlane, SokoBotBusyError } = await import(
      "@/services/soko-bot-control-plane.service"
    );
    const start = vi
      .spyOn(sokoBotControlPlane, "startTurn")
      .mockRejectedValue(new SokoBotBusyError("fixture"));
    try {
      expect(
        await stepSettled(
          botId,
          stepStartedAt,
          journeyStartedAt,
          new Date(),
          null,
          {},
        ),
      ).toBe(true);
      expect(start).not.toHaveBeenCalled();
    } finally {
      start.mockRestore();
    }
    await prisma.sokoBotWatch.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBotDelegation.deleteMany({
      where: { turnId: { in: [previousRun.id, owner.id] } },
    });
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
  });

  it("seats the journey's own bot in the teammate room", async () => {
    const organizationId = randomUUID();
    await prisma.organization.create({
      data: { id: organizationId, name: "Room fixture", slug: organizationId },
    });
    const teammates = [randomUUID(), randomUUID()];
    for (const id of teammates)
      await prisma.user.create({
        data: {
          id,
          name: "Teammate",
          email: `${id}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    const bot = await prisma.sokoBot.create({
      data: { userId, workspaceId },
      select: { id: true },
    });
    const roomId = await seedTeammateRoom(
      {
        ...context.lane,
        organizationId,
        world: {
          ...context.lane.world,
          hannahUserId: teammates[0]!,
          alexUserId: teammates[1]!,
        },
      },
      bot.id,
    );
    const room = await prisma.chatRoom.findUniqueOrThrow({
      where: { id: roomId },
      select: {
        sokoBotMembers: { select: { sokoBotId: true } },
        userMembers: { select: { userId: true } },
      },
    });
    expect(room.sokoBotMembers).toEqual([{ sokoBotId: bot.id }]);
    expect(room.userMembers.map((member) => member.userId).sort()).toEqual(
      [userId, ...teammates].sort(),
    );
    await prisma.chatRoom.deleteMany({ where: { id: roomId } });
    await prisma.sokoBot.deleteMany({ where: { id: bot.id } });
    await prisma.user.deleteMany({ where: { id: { in: teammates } } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
  });

  it("reads a file's indexed text from its latest revision only, even while that one is still indexing", async () => {
    const resource = await prisma.fileResource.create({
      data: {
        workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "USER",
        sourceId: `users/${userId}/revised.md`,
        displayName: "revised.md",
        normalizedName: "revised.md",
        mimeType: "text/markdown",
        lifecycle: "ACTIVE",
      },
      select: { id: true },
    });
    const scope = await prisma.fileEvidenceScope.create({
      data: {
        workspaceId,
        sourceKind: "DRIVE_UPLOAD",
        sourceScope: "USER",
        sourceId: `users/${userId}/revised.md`,
        actorKinds: ["USER"],
      },
      select: { id: true },
    });
    const version = (revision: number, text?: string) =>
      prisma.fileVersion.create({
        data: {
          resourceId: resource.id,
          revision,
          objectKey: `revised-${revision}`,
          ...(text
            ? {
                chunks: {
                  create: {
                    chunkId: `c${revision}`,
                    ordinal: 0,
                    text,
                    evidenceScopeId: scope.id,
                    scopeVersion: 1,
                    inputDigest: `d${revision}`,
                  },
                },
              }
            : {}),
        },
      });
    await version(1, "Old wording.");
    expect(await indexedTexts([resource.id])).toEqual({
      [resource.id]: "Old wording.",
    });
    await version(2);
    expect(await indexedTexts([resource.id])).toEqual({});
    const check = await outcomeCheck(
      { kind: "file", label: "f", textMatches: ["old wording"] },
      {
        ...context,
        toolCalls: [
          {
            capability: "upload_file",
            status: "SUCCEEDED",
            input: { filename: "revised.md", workspacePath: "out/revised.md" },
            result: { id: resource.id, filename: "revised.md", size: 1 },
          },
        ],
      },
    );
    expect(check.pass).toBe(false);
    await prisma.fileVersion.deleteMany({ where: { resourceId: resource.id } });
    await prisma.fileEvidenceScope.deleteMany({ where: { id: scope.id } });
    await prisma.fileResource.deleteMany({ where: { id: resource.id } });
  });

  describe("a case's first context holds no earlier case's work", () => {
    // Its own owner and workspace: clearing a lane tombstones every upload in
    // it, and the other tests' files live in the shared one.
    const userId = randomUUID();
    let workspaceId: string;
    let projectId: string;
    let botId: string;
    const cutoff = new Date("2026-01-01T09:00:00.000Z");
    const earlierAt = new Date(cutoff.getTime() - 1);
    const classification = {
      schemaVersion: 1 as const,
      route: "MANAGE_WORK" as const,
      confidence: 0.9,
      rationaleSummary: "The owner asked about the board",
      requestedOutcome: "Answer from the board",
      candidateProjectIds: [],
      candidateCoworkerIds: [],
      candidateAgentIds: [],
      requiresClarification: false,
      requiresApproval: false,
    };

    beforeAll(async () => {
      await prisma.user.create({
        data: {
          id: userId,
          name: "Isolation owner",
          email: `${userId}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      workspaceId = (await prisma.workspace.create({ data: { userId } })).id;
      projectId = (
        await prisma.project.create({
          data: { workspaceId, name: "Cuso" },
          select: { id: true },
        })
      ).id;
      botId = (
        await prisma.sokoBot.create({
          data: { userId, workspaceId },
          select: { id: true },
        })
      ).id;
    });

    afterAll(async () => {
      await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
      await prisma.task.deleteMany({ where: { workspaceId } });
      await prisma.taskSchedule.deleteMany({ where: { workspaceId } });
      await prisma.socialPost.deleteMany({ where: { workspaceId } });
      await prisma.fileResource.deleteMany({ where: { workspaceId } });
      await prisma.sokoBot.deleteMany({ where: { id: botId } });
      await prisma.project.deleteMany({ where: { workspaceId } });
      await prisma.workspace.deleteMany({ where: { id: workspaceId } });
      await prisma.user.deleteMany({ where: { id: userId } });
    });

    /** What one case leaves: a Task it delegated, a Task its schedule released, a post. */
    async function runCase(
      kind: "delegated" | "released",
      createdAt: Date,
    ): Promise<string> {
      if (kind === "delegated")
        return (
          await prisma.task.create({
            data: {
              workspaceId,
              name: "Earlier case's delegation",
              creatorSokoBotId: botId,
              createdAt,
            },
            select: { id: true },
          })
        ).id;
      const schedule = await prisma.taskSchedule.create({
        data: {
          workspaceId,
          creatorSokoBotId: botId,
          name: "Earlier case's schedule",
          expr: "0 9 * * *",
          timezone: "Europe/Berlin",
          anchorAt: new Date(),
          ruleEffectiveFrom: new Date(),
          epochId: randomUUID(),
        },
        select: { id: true },
      });
      await prisma.socialPost.create({
        data: {
          projectId,
          workspaceId,
          provider: "x",
          text: "Earlier case's draft",
          creatorSokoBotId: botId,
          createdAt,
        },
      });
      // This fixture covers a Task whose bot provenance comes from its schedule.
      return (
        await prisma.task.create({
          data: {
            workspaceId,
            name: "Earlier case's released Task",
            creatorUserId: userId,
            scheduleId: schedule.id,
            createdAt,
          },
          select: { id: true },
        })
      ).id;
    }

    /** The next case's opening turn, with the packet Core builds for it. */
    async function openingTurn(): Promise<{
      turnId: string;
      taskIds: string[];
    }> {
      const built = await new ContextPacketBuilder().build({
        networkScope: createNetworkScope("mainnet"),
        userId,
        sokoBotId: botId,
        workspaceId,
        source: "CHAT",
        classification,
        sharedScope: null,
      });
      const turn = await prisma.sokoBotTurn.create({
        data: {
          sokoBotId: botId,
          workspaceId,
          requestedByUserId: userId,
          source: "CHAT",
          status: "COMPLETED",
          clientTurnId: `lab:fixture:${randomUUID()}`,
          userMessage: "What is on my board?",
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
          contextSnapshot: {
            create: {
              generatedAt: new Date(),
              schemaVersion: 1,
              hash: randomUUID(),
              packet: built.packet as object,
              byteSize: built.byteSize,
              tokenEstimate: built.tokenEstimate,
              counts: built.counts,
              omissions: built.omissions,
            },
          },
        },
        select: { id: true },
      });
      return { turnId: turn.id, taskIds: packetTaskIds(built.packet) };
    }

    it.each([-1, 0, 1])(
      "isolates an earlier case's schedule release %i ms from the cutoff",
      async (offsetMs) => {
        const schedule = await prisma.taskSchedule.create({
          data: {
            workspaceId,
            creatorSokoBotId: botId,
            name: "Earlier case's late schedule",
            expr: "0 9 * * *",
            timezone: "UTC",
            anchorAt: cutoff,
            ruleEffectiveFrom: cutoff,
            epochId: randomUUID(),
            endsMode: "AFTER",
            targetRunCount: 1,
            nextRunAt: cutoff,
          },
        });
        try {
          await prisma.taskScheduleRun.create({
            data: {
              scheduleId: schedule.id,
              epochId: schedule.epochId,
              originalScheduledAt: cutoff,
              effectiveScheduledAt: cutoff,
              state: "PLANNED",
              sourceWorkspaceId: workspaceId,
              sourceType: "WORKSPACE",
              timezone: schedule.timezone,
            },
          });
          await resetEvalLaneForSokoBot({
            ...context.lane,
            userId,
            workspaceId,
            sokoBotId: botId,
            cusoProjectId: projectId,
          });
          // CI gives each worker its own database for this global scan.
          await taskScheduleReleaseService.releaseDueSchedules({
            abortSignal: new AbortController().signal,
            deadlineMs: Infinity,
            shouldContinue: () => true,
          });
          // Pin the cron's Task to a stored millisecond without racing the clock.
          const createdAt = new Date(cutoff.getTime() + offsetMs);
          await prisma.task.updateMany({
            where: { scheduleId: schedule.id },
            data: { createdAt },
          });
          const { turnId, taskIds } = await openingTurn();
          const leaked = await prisma.task.findMany({
            where: { scheduleId: schedule.id },
            select: { id: true, createdAt: true, creatorSokoBotId: true },
          });
          // These assertions expose the false verdict if the reset lets a Task through.
          for (const task of leaked) {
            expect(task.createdAt).toEqual(createdAt);
            expect(task.creatorSokoBotId).toBe(botId);
            expect(taskIds).toContain(task.id);
          }
          expect(await earlierCaseTasksCheck(turnId, cutoff)).toMatchObject({
            pass: leaked.length === 0,
          });
          expect(leaked).toEqual([]);
          expect(
            await prisma.taskSchedule.findUnique({
              where: { id: schedule.id },
            }),
          ).toBeNull();
          expect(
            await prisma.taskScheduleRun.count({
              where: { scheduleId: schedule.id },
            }),
          ).toBe(0);
        } finally {
          await prisma.task.deleteMany({ where: { scheduleId: schedule.id } });
          await prisma.taskSchedule.deleteMany({ where: { id: schedule.id } });
        }
      },
    );

    for (const order of [
      ["delegated", "released"],
      ["released", "delegated"],
    ] as const)
      it(`keeps the first case's Tasks out of the second's opening packet (${order.join(" then ")})`, async () => {
        const seeded = await prisma.task.create({
          data: {
            workspaceId,
            name: "The owner's seeded Task",
            creatorUserId: userId,
            createdAt: earlierAt,
          },
          select: { id: true },
        });
        const earlier = await runCase(order[0], earlierAt);
        // The second case starts: its reset, then its own work.
        await clearEarlierCaseArtifacts({
          workspaceId,
          cusoProjectId: projectId,
        });
        const own = await runCase(order[1], cutoff);
        const { turnId, taskIds } = await openingTurn();
        expect(taskIds).not.toContain(earlier);
        // Positive controls: the owner's seeded Task and this case's own work.
        expect(taskIds).toContain(seeded.id);
        expect(taskIds).toContain(own);
        expect(await earlierCaseTasksCheck(turnId, cutoff)).toMatchObject({
          pass: true,
        });
        expect(
          await prisma.socialPost.count({
            where: {
              projectId,
              text: "Earlier case's draft",
              createdAt: { lt: cutoff },
            },
          }),
        ).toBe(0);
        await prisma.task.deleteMany({ where: { workspaceId } });
        await prisma.taskSchedule.deleteMany({ where: { workspaceId } });
        await prisma.socialPost.deleteMany({
          where: { projectId, text: "Earlier case's draft" },
        });
      });

    it("keeps an earlier case's evidence file out of the next case's Files and first reads", async () => {
      const upload = (name: string, createdAt: Date) =>
        prisma.fileResource.create({
          data: {
            workspaceId,
            sourceKind: "DRIVE_UPLOAD",
            sourceScope: "USER",
            // Each upload its own object; the shown name may repeat.
            sourceId: `drive/users/${userId}/${randomUUID()}/${name}`,
            ownerUserId: userId,
            displayName: name,
            normalizedName: name.toLowerCase(),
            mimeType: "application/pdf",
            lifecycle: "ACTIVE",
            createdAt,
          },
          select: { id: true, displayName: true },
        });
      const listing = async () =>
        (
          await searchFiles({
            workspaceId,
            actor: { userId, organizationId: null, kind: "soko_bot" },
            query: null,
            filters: {},
            sortBy: "modified",
            sortOrder: "desc",
            cursor: null,
            limit: 50,
          })
        ).items.map((file) => file.id);
      // Case A's prepare seeded its evidence PDF.
      const evidence = await upload("evidence.pdf", earlierAt);
      expect(await listing()).toContain(evidence.id);
      // Case B starts: the clear, its isolation point, then its own file of
      // the same name.
      await clearEarlierCaseArtifacts({
        workspaceId,
        cusoProjectId: projectId,
      });
      const own = await upload("evidence.pdf", cutoff);
      expect(await listing()).toEqual([own.id]);
      const { turnId } = await openingTurn();
      // Its first read listed Files: its own "evidence.pdf" is fresh.
      const ownRead = [
        {
          capability: "list_files",
          result: { files: [{ id: own.id, name: own.displayName }] },
        },
      ];
      expect(
        await earlierCaseFilesCheck(turnId, cutoff, workspaceId, ownRead),
      ).toMatchObject({ pass: true });
      // A read that still returned case A's file, by its id, fails.
      expect(
        await earlierCaseFilesCheck(turnId, cutoff, workspaceId, [
          {
            capability: "list_files",
            result: { files: [{ id: evidence.id, name: "evidence.pdf" }] },
          },
        ]),
      ).toMatchObject({
        pass: false,
        actual: expect.stringContaining("evidence.pdf"),
      });
      await prisma.fileResource.deleteMany({
        where: { id: { in: [evidence.id, own.id] } },
      });
    });

    it("retries a blob delete, and keeps a failed one hidden and due for the next reset", async () => {
      const upload = (name: string) =>
        prisma.fileResource.create({
          data: {
            workspaceId,
            sourceKind: "DRIVE_UPLOAD",
            sourceScope: "USER",
            sourceId: `drive/users/${userId}/${randomUUID()}/${name}`,
            ownerUserId: userId,
            displayName: name,
            normalizedName: name.toLowerCase(),
            mimeType: "application/pdf",
            lifecycle: "ACTIVE",
          },
          select: { id: true, sourceId: true, tombstonedAt: true },
        });
      const visible = async (id: string) =>
        (
          await prisma.fileResource.findUniqueOrThrow({
            where: { id },
            select: { tombstonedAt: true },
          })
        ).tombstonedAt === null;
      const pending = () =>
        prisma.syncMetadata.findMany({
          where: {
            key: { startsWith: `${PENDING_BLOB_PREFIX}${workspaceId}:` },
          },
          select: { key: true },
        });
      const lane = { workspaceId, cusoProjectId: projectId };
      // The store fails once, then deletes: the file and its blob are gone.
      const first = await upload("flaky.pdf");
      const flaky = vi.fn<DeleteBlobs>();
      flaky
        .mockRejectedValueOnce(new Error("store down"))
        .mockResolvedValue(undefined);
      expect(await clearEarlierCaseArtifacts(lane, flaky)).toEqual({
        blobsPending: [],
      });
      expect(flaky).toHaveBeenCalledTimes(2);
      expect(await visible(first.id)).toBe(false);
      expect(await pending()).toEqual([]);
      // The store keeps failing: the file is hidden, its blob waits.
      const second = await upload("stuck.pdf");
      const down = vi
        .fn<DeleteBlobs>()
        .mockRejectedValue(new Error("store down"));
      expect(await clearEarlierCaseArtifacts(lane, down)).toEqual({
        blobsPending: [second.sourceId],
      });
      expect(down).toHaveBeenCalledTimes(3);
      expect(await visible(second.id)).toBe(false);
      expect(await pending()).toHaveLength(1);
      // That case, and the next while the store stays down, are unscored.
      const journey = OWNER_JOURNEYS[0]!;
      for (const blobs of [
        [second.sourceId],
        (await clearEarlierCaseArtifacts(lane, down)).blobsPending,
      ])
        expect(isolationFailed(journey, blobs)).toMatchObject({
          kind: "done",
          outcome: {
            status: "ERROR",
            error: expect.stringContaining(
              `The lane was not cleaned: 1 earlier upload blob(s) could not be deleted (${second.sourceId})`,
            ),
          },
        });
      // The next reset deletes that blob: nothing waits, the case scores.
      const back = vi.fn<DeleteBlobs>().mockResolvedValue(undefined);
      expect(await clearEarlierCaseArtifacts(lane, back)).toEqual({
        blobsPending: [],
      });
      expect(back).toHaveBeenCalledWith([second.sourceId]);
      expect(await pending()).toEqual([]);
      // The default deletes through Drive's store routing; a store it can't
      // reach (none configured) keeps the pathname pending, never clears it.
      const third = await upload("routed.pdf");
      driveDel.mockRejectedValue(new Error("Blob storage is not configured"));
      expect(await clearEarlierCaseArtifacts(lane)).toEqual({
        blobsPending: [third.sourceId],
      });
      expect(driveDel).toHaveBeenLastCalledWith([third.sourceId]);
      expect(await pending()).toHaveLength(1);
      driveDel.mockResolvedValue(undefined);
      expect(await clearEarlierCaseArtifacts(lane)).toEqual({
        blobsPending: [],
      });
      expect(driveDel).toHaveBeenLastCalledWith([third.sourceId]);
      expect(await pending()).toEqual([]);
      await prisma.fileResource.deleteMany({
        where: { id: { in: [first.id, second.id, third.id] } },
      });
    }, 20_000);

    it("fails a case whose opening packet carries another case's Task", async () => {
      const leaked = await runCase("delegated", earlierAt);
      // The cutoff comes from the leaked Task's own stored createdAt, one
      // millisecond later, so it can never land on or before the insert.
      const { createdAt } = await prisma.task.findUniqueOrThrow({
        where: { id: leaked },
        select: { createdAt: true },
      });
      const startedAt = new Date(createdAt.getTime() + 1);
      const { turnId, taskIds } = await openingTurn();
      expect(taskIds).toContain(leaked);
      expect(await earlierCaseTasksCheck(turnId, startedAt)).toMatchObject({
        pass: false,
        actual: expect.stringContaining("Earlier case's delegation"),
      });
    });
  });

  it("counts a file read only when it returned the file's text", async () => {
    const read = (result: unknown) =>
      outcomeCheck(
        { kind: "readSeededFile", label: "read" },
        {
          ...context,
          world: {
            ...context.world,
            seededFileId: "file-1",
            seededFileMarker: "Nightly dreaming",
          },
          toolCalls: [
            {
              capability: "read_file",
              status: "COMPLETED",
              input: { fileId: "file-1" },
              result,
            },
          ],
        },
      );
    expect(
      await read({ text: "", note: "Still being processed; try again." }),
    ).toMatchObject({
      pass: false,
      actual: "1 read(s), none returned the file's text",
    });
    expect(
      (await read({ text: "- Nightly dreaming: the bot tidies its memory." }))
        .pass,
    ).toBe(true);
  });

  it("fails a turn without a context snapshot as no evidence of a fresh start", async () => {
    const botId = (
      await prisma.sokoBot.create({
        data: { userId, workspaceId },
        select: { id: true },
      })
    ).id;
    const turn = await prisma.sokoBotTurn.create({
      data: {
        sokoBotId: botId,
        workspaceId,
        requestedByUserId: userId,
        source: "CHAT",
        status: "COMPLETED",
        clientTurnId: `lab:fixture:${randomUUID()}`,
        userMessage: "hello",
        capabilityNames: [],
        deadlineAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    });
    expect(await freshConversationCheck(turn.id, since)).toMatchObject({
      pass: false,
      actual: "no context snapshot",
    });
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
  });

  it("lets a failed draft through only when its turn opened Core's account question", async () => {
    const botId = (
      await prisma.sokoBot.create({
        data: { userId, workspaceId },
        select: { id: true },
      })
    ).id;
    const outcome = {
      kind: "refusedDraftsAskedAccount" as const,
      label: "A failed draft was only Core's account question",
    };
    const stepContext = { ...context, botId, stepStartedAt: since };
    const newTurn = async () =>
      (
        await prisma.sokoBotTurn.create({
          data: {
            sokoBotId: botId,
            workspaceId,
            requestedByUserId: userId,
            source: "CHAT",
            status: "COMPLETED",
            clientTurnId: `lab:fixture:${randomUUID()}`,
            userMessage: "Post this on X",
            capabilityNames: [],
            deadlineAt: new Date(Date.now() + 60_000),
          },
          select: { id: true },
        })
      ).id;
    const failedDraft = (turnId: string, errorDetail: string) =>
      prisma.sokoBotToolCall.create({
        data: {
          turnId,
          toolCallId: randomUUID(),
          capability: "create_social_post",
          inputHash: randomUUID(),
          status: "FAILED",
          errorKind: "refused",
          errorDetail,
        },
      });
    /** Core's account choice: the question, and a refusal that names it. */
    const accountQuestion = async (turnId: string, namedIn = turnId) => {
      const question = await prisma.sokoBotAccountQuestion.create({
        data: {
          sokoBotId: botId,
          turnId,
          provider: "x",
          optionIds: [randomUUID(), randomUUID()],
        },
        select: { id: true },
      });
      await failedDraft(
        namedIn,
        `Several accounts could take this post, and the owner has not named one. Account question ${question.id}, offered accounts: …`,
      );
    };
    const check = () => outcomeCheck(outcome, stepContext);
    const clear = () =>
      prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });

    expect(await check(), "no draft tried").toMatchObject({
      pass: true,
      actual: "no draft tried",
    });

    await accountQuestion(await newTurn());
    expect(await check()).toMatchObject({
      pass: true,
      actual: "1 of 1 failed draft(s) opened an account question",
    });
    await failedDraft(await newTurn(), "database unavailable");
    expect(await check(), "a failure on another turn").toMatchObject({
      pass: false,
      actual: "1 of 2 failed draft(s) opened an account question",
    });

    // Codex's case: one question does not excuse a second, unrelated
    // failure on the same turn.
    await clear();
    const sameTurn = await newTurn();
    await accountQuestion(sameTurn);
    await failedDraft(sameTurn, "database unavailable");
    expect(await check(), "a failure on the question's turn").toMatchObject({
      pass: false,
      actual: "1 of 2 failed draft(s) opened an account question",
    });

    // A refusal naming another turn's question is not this turn's.
    await clear();
    await accountQuestion(await newTurn(), await newTurn());
    expect(await check(), "another turn's question").toMatchObject({
      pass: false,
      actual: "0 of 1 failed draft(s) opened an account question",
    });

    await clear();
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
  });

  it("passes the draft on its two attached made images, not the old logo", async () => {
    const draft = (min: number) =>
      outcomeCheck(
        {
          kind: "posts",
          label: "draft",
          project: "Padierfind",
          provider: "x",
          min: 1,
          max: 1,
          draftsOnly: true,
          media: { min },
        },
        context,
      );
    expect((await draft(2)).pass).toBe(true);
    expect(await draft(3)).toMatchObject({
      pass: false,
      actual: expect.stringContaining("2 made image(s) attached of 3 media"),
    });
  });
});
