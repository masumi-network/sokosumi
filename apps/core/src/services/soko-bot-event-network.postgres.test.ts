/**
 * The Job event wake reads each scanned page on the split layout in one
 * statement: the delegations with their Mainnet Job, its newest event and the
 * shared parent Task (ticket 24, slice 6); today's layout keeps origin/main's
 * relation loader. A Preprod Job delegation joins the scan only while
 * Preprod is open at the generation it was saved under, reads its Job from
 * preprod, and moves its cursors only with an admitted start (slice 30-3);
 * the failed-turn lookup of a follow-up retry is scoped by Network.
 */

vi.mock("@sokosumi/net", async (load) => {
  const net = await load<typeof import("@sokosumi/net")>();
  return { ...net, ssrfSafeFetch: vi.fn(net.ssrfSafeFetch) };
});
vi.mock("@vercel/functions", async (load) => ({
  ...(await load<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));

import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { ssrfSafeFetch } from "@sokosumi/net";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { Hono } from "hono";
import { Client, Pool, type PoolClient } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSokoBotRuntime } from "@/lib/soko-bot/factory";
import mountJobs from "@/routes/sync/jobs/get";
import mountEvents from "@/routes/sync/soko-bot-events/get";
import mountTurns from "@/routes/sync/soko-bot-turns/get";
import { stubMasumiSyncHttp } from "@/test/masumi-sync-http";
import { drainWaitUntil } from "@/test/wait-until";
import {
  atLastAccessDecision,
  decisionSellerResponse,
} from "@/test-fixtures/decision-job";
import {
  createFixtureDelegation,
  createLinkedFixtureDelegations,
  setHistoricalDelegationJob,
} from "@/test-fixtures/delegation-job-writes";
import { sokoBotRuntimeService as runtimeTools } from "./soko-bot-runtime.service";

const useHistoricalColumn = await vi.hoisted(async () =>
  (
    await import("@/test-fixtures/delegation-job-history")
  ).useDelegationTestCopy(),
);

const flag = vi.hoisted(() => {
  // The split layout's SQL may name Preprod's tables; `flag` switches it on.
  if (process.env.DATABASE_SCHEMA_PREPROD === "preprod")
    process.env.NETWORK_PREPROD_ENABLED = "true";
  return { on: false };
});
vi.mock("@/lib/network", async (original) => {
  const network = await original<typeof import("@/lib/network")>();
  return {
    ...network,
    isPreprodOn: () => flag.on,
    requireNetworkOn: (value: unknown) =>
      flag.on ? network.requireNetwork(value) : network.requireNetworkOn(value),
  };
});
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);

import {
  PREPROD_GENERATION_KEY,
  PREPROD_PAUSE_KEY,
  raisePreprodGeneration,
} from "@/helpers/preprod-control";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { type Network, networkKey } from "@/lib/network";
import { presetClassificationResult } from "@/lib/soko-bot/classifier";
import { DetachedNetworkRefusal } from "@/lib/soko-bot/detached-network";
import { reserveEventOccurrence } from "@/lib/soko-bot/event-inbox";
import { FOLLOW_UP_RETRY_SUFFIX } from "@/lib/soko-bot/follow-up-retry";
import type { StartSokoBotTurnInput } from "@/lib/soko-bot/turn-start";
import { coreLogEvents, expectCoreLog } from "@/test/core-log";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";
import {
  SokoBotControlPlane,
  sokoBotControlPlane,
} from "./soko-bot-control-plane.service";
import {
  readSplitDelegationPage,
  SOKO_EVENTS_SYNC_KEY,
  sokoBotEventClientTurnId,
  sokoBotEventsSyncService,
} from "./soko-bot-events-sync.service";
import * as proactive from "./soko-bot-proactive.service";
import { planTurnIds } from "./soko-bot-runtime/media-checks";

const LATER = new Date("2100-01-01T00:00:00Z");
const GENERATION = 7;

let cleanUps: (() => Promise<unknown>)[];
/** Jobs go first: they reference workspaces of users created after their Agent. */
let jobCleanUps: (() => Promise<unknown>)[];
let starts: StartSokoBotTurnInput[];
let owner: string;
let workspaceId: string;

async function createUser(workspace?: string) {
  const id = randomUUID();
  await prisma.user.create({
    data: {
      id,
      name: "Event Network owner",
      email: `${id}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...(workspace ? { workspace: { create: { id: workspace } } } : {}),
    },
  });
  cleanUps.push(async () => {
    await prisma.chatRoom.deleteMany({ where: { createdByUserId: id } });
    await prisma.user.deleteMany({ where: { id } });
  });
  return id;
}

/** A bot and the turn its delegations came from. */
async function createBot(
  botUserId: string | null,
  requestedBy = owner,
  botWorkspace = workspaceId,
) {
  const bot = await prisma.sokoBot.create({
    data: { userId: botUserId, workspaceId: botWorkspace },
  });
  // Runs before the users' clean-up: clean-ups run last first.
  cleanUps.push(() => prisma.sokoBot.deleteMany({ where: { id: bot.id } }));
  const turn = await prisma.sokoBotTurn.create({
    data: {
      ...turnData(bot.id, requestedBy, `source-${randomUUID()}`, "mainnet"),
      workspaceId: botWorkspace,
    },
  });
  return { botId: bot.id, turnId: turn.id };
}

function turnData(
  sokoBotId: string,
  requestedByUserId: string | null,
  clientTurnId: string,
  network: Network,
  preprodGeneration?: number | null,
) {
  return {
    network,
    preprodGeneration:
      network === "preprod" ? (preprodGeneration ?? null) : null,
    sokoBotId,
    requestedByUserId,
    workspaceId,
    source: "EVENT" as const,
    status: "COMPLETED" as const,
    clientTurnId,
    userMessage: "Event Network test",
    capabilityNames: [],
    deadlineAt: new Date(),
  };
}

const agents = new Map<Network, string>();
async function agentOn(network: Network) {
  const known = agents.get(network);
  if (known) return known;
  const db = createNetworkScope(network).networkDb;
  const agent = await db.agent.create({
    data: {
      blockchainIdentifier: randomUUID(),
      name: "Event Network Agent",
      isShown: true,
      lastUptimeCheck: new Date(),
      uptimeCount: 1,
      uptimeCheckCount: 1,
      pricing: { create: { pricingType: "FREE" } },
    },
  });
  agents.set(network, agent.id);
  jobCleanUps.push(async () => {
    const own = createNetworkScope(network).networkDb;
    await own.job.deleteMany({ where: { agentId: agent.id } });
    await own.agent.delete({ where: { id: agent.id } });
    await own.agentPricing.delete({ where: { id: agent.pricingId } });
  });
  return agent.id;
}

async function createJob(
  network: Network,
  options: {
    id?: string;
    name?: string;
    status?: "COMPLETED" | "FAILED" | "AWAITING_INPUT" | "RUNNING";
    eventId?: string;
    workspaceId?: string;
    agentApiBaseUrl?: string;
    eventAt?: Date;
    ownerId?: string;
    taskId?: string | null;
  } = {},
) {
  const id = options.id ?? randomUUID();
  const eventId = options.eventId ?? randomUUID();
  // On the split layout a delegation's Job key still references mainnet.Job,
  // so a Preprod Job delegation needs a Mainnet namesake (a RUNNING one here).
  if (
    network === "preprod" &&
    onSplitLayout &&
    !(await createNetworkScope("mainnet").networkDb.job.findUnique({
      where: { id },
    }))
  )
    await createJob("mainnet", {
      id,
      name: "Mainnet namesake",
      status: "RUNNING",
      ownerId: options.ownerId,
    });
  await createNetworkScope(network).networkDb.job.create({
    data: {
      id,
      name: options.name ?? `Job ${id}`,
      workspaceId: options.workspaceId ?? workspaceId,
      agentApiBaseUrl: options.agentApiBaseUrl ?? null,
      ownerId: options.ownerId ?? owner,
      agentId: await agentOn(network),
      agentJobId: randomUUID(),
      jobType: "FREE",
      taskId: options.taskId ?? null,
      events: {
        create: {
          id: eventId,
          status: options.status ?? "COMPLETED",
          createdAt: options.eventAt ?? LATER,
        },
      },
    },
  });
  return { id, eventId };
}

async function createTask(
  options: {
    id?: string;
    name?: string;
    status?: "INPUT_REQUIRED" | "COMPLETED";
    visibility?: "PUBLIC" | "PRIVATE";
    ownerId?: string;
    eventId?: string | null;
    eventAt?: Date;
  } = {},
) {
  const task = await prisma.task.create({
    data: {
      ...(options.id !== undefined ? { id: options.id } : {}),
      workspaceId,
      ownerId: options.ownerId ?? owner,
      name: options.name ?? "Event Network Task",
      status: options.status ?? "INPUT_REQUIRED",
      visibility: options.visibility ?? "PUBLIC",
    },
  });
  cleanUps.push(() => prisma.task.deleteMany({ where: { id: task.id } }));
  if (options.eventId !== null)
    await prisma.taskEvent.create({
      data: {
        id: options.eventId ?? randomUUID(),
        taskId: task.id,
        status: task.status,
        comment: "A Coworker note",
        createdAt: options.eventAt ?? LATER,
      },
    });
  return task.id;
}

async function delegate(
  turnId: string,
  network: Network | null,
  work:
    | { jobId: string }
    | { taskId: string }
    | { taskId: string; jobId: string },
  generation: number | null = network === "preprod" ? GENERATION : null,
) {
  const jobId = "jobId" in work ? work.jobId : undefined;
  const linked =
    network === "mainnet" ||
    (network === "preprod" && flag.on && generation !== null);
  const row = await createFixtureDelegation(
    {
      turnId,
      toolCallId: randomUUID(),
      kind: "taskId" in work ? "TASK" : "JOB",
      action: "delegate",
      network,
      preprodGeneration: generation,
      lastSeenStatus: "RUNNING",
      ...("taskId" in work && { taskId: work.taskId }),
    },
    linked ? jobId : undefined,
  );
  return row;
}

const tick = (sokoBotId?: string) =>
  sokoBotEventsSyncService.syncDelegatedWork({
    abortSignal: new AbortController().signal,
    shouldContinue: () => true,
    ...(sokoBotId ? { sokoBotId } : {}),
  });

/**
 * The recorder: each input as `startTurn` received it, and the turn with its
 * inbox rows in one transaction. `before` can inject a failure or side effect.
 */
function recordStarts(
  before?: (input: StartSokoBotTurnInput) => Promise<unknown>,
) {
  vi.spyOn(sokoBotControlPlane, "startTurn").mockImplementation(
    async (input) => {
      starts.push(structuredClone(input));
      await before?.(input);
      return prisma.$transaction(async (tx) => {
        const turn = await tx.sokoBotTurn.create({
          data: turnData(
            input.sokoBotId ?? "",
            input.userId,
            input.clientTurnId,
            input.network,
            input.expectedPreprodGeneration,
          ),
        });
        for (const occurrence of input.eventBatch ?? []) {
          await reserveEventOccurrence(
            tx,
            turn.sokoBotId,
            turn.id,
            input.network,
            occurrence,
          );
          // As the real start does in the same transaction.
          await tx.sokoBotDelegation.updateMany({
            where: { id: { in: occurrence.delegationIds ?? [] } },
            data: {
              lastSeenStatus: occurrence.status,
              lastSeenEventId: occurrence.eventId,
              ...(occurrence.delegationEventAt !== undefined
                ? { lastSeenEventAt: occurrence.delegationEventAt }
                : {}),
            },
          });
        }
        return {
          turnId: turn.id,
          sokoBotId: turn.sokoBotId,
          status: turn.status,
          route: "EVENT",
          capabilities: [],
          duplicate: false,
          sessionId: turn.id,
        };
      });
    },
  );
}

async function setControl(pause: string, generation: string) {
  const keys = [PREPROD_PAUSE_KEY, PREPROD_GENERATION_KEY];
  const before = await prisma.syncMetadata.findMany({
    where: { key: { in: keys } },
  });
  cleanUps.push(async () => {
    await prisma.syncMetadata.deleteMany({ where: { key: { in: keys } } });
    await prisma.syncMetadata.createMany({ data: before });
  });
  for (const [key, cursorId] of [
    [PREPROD_PAUSE_KEY, pause],
    [PREPROD_GENERATION_KEY, generation],
  ])
    await prisma.syncMetadata.upsert({
      where: { key },
      create: { key, cursorId, lastSyncedAt: new Date() },
      update: { cursorId },
    });
}

const row = (id: string) =>
  prisma.sokoBotDelegation.findUniqueOrThrow({ where: { id } });

/** A column alias only the split layout's page statement selects. */
const SPLIT_PAGE_MARK = 'AS "taskEventCreatedAt"';

/**
 * Runs `after` each time a delegation page read has returned, before the scan
 * uses the page: Prisma's relation loader on today's layout, the one
 * statement on the split layout. The same point of a tick on both layouts.
 */
function afterPageReads(after: (page: number) => Promise<unknown>) {
  let page = 0;
  if (!onSplitLayout) {
    const real = prisma.sokoBotDelegation.findMany.bind(
      prisma.sokoBotDelegation,
    );
    return vi
      .spyOn(prisma.sokoBotDelegation, "findMany")
      .mockImplementation((async (args?: Parameters<typeof real>[0]) => {
        const rows = await real(args);
        await after(page++);
        return rows;
      }) as typeof prisma.sokoBotDelegation.findMany);
  }
  const real = prisma.$queryRaw.bind(prisma);
  return vi.spyOn(prisma, "$queryRaw").mockImplementation((async (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ) => {
    const rows = await real(strings, ...values);
    if (strings.join("").includes(SPLIT_PAGE_MARK)) await after(page++);
    return rows;
  }) as typeof prisma.$queryRaw);
}

const jobTable = onSplitLayout ? '"mainnet"."Job"' : '"public"."Job"';
const jobEventTable = onSplitLayout
  ? '"mainnet"."jobEvent"'
  : '"public"."jobEvent"';

/**
 * `count` already-seen RUNNING Job delegations of one turn, in id order
 * after `prefix`; the returned ids sort the same way.
 */
async function seenJobDelegations(turnId: string, count: number) {
  const prefix = randomUUID().slice(0, 8);
  const agentId = await agentOn("mainnet");
  const rows = Array.from({ length: count }, (_, index) => {
    const at = String(index + 1).padStart(12, "0");
    return {
      id: `${prefix}-0000-4000-8000-${at}`,
      jobId: `seen-${prefix}-${at}`,
      eventId: `seen-evt-${prefix}-${at}`,
    };
  });
  const db = createNetworkScope("mainnet").networkDb;
  await db.job.createMany({
    data: rows.map(({ jobId }) => ({
      id: jobId,
      name: `Seen ${jobId}`,
      workspaceId,
      ownerId: owner,
      agentId,
      agentJobId: `agent-${jobId}`,
      jobType: "FREE" as const,
    })),
  });
  await db.jobEvent.createMany({
    data: rows.map(({ jobId, eventId }) => ({
      id: eventId,
      jobId,
      status: "RUNNING" as const,
      createdAt: LATER,
    })),
  });
  await createLinkedFixtureDelegations(
    "mainnet",
    rows.map(({ id, jobId, eventId }) => ({
      id,
      turnId,
      toolCallId: `tool-${jobId}`,
      kind: "JOB" as const,
      action: "delegate",
      network: "mainnet",
      jobId,
      lastSeenStatus: "RUNNING",
      lastSeenEventId: eventId,
    })),
  );
  return { prefix, rows };
}

beforeEach(async () => {
  cleanUps = [];
  jobCleanUps = [];
  starts = [];
  agents.clear();
  flag.on = false;
  workspaceId = randomUUID();
  owner = await createUser(workspaceId);
  vi.spyOn(proactive, "proactiveGate").mockResolvedValue({
    ok: true,
    usedToday: 0,
    limit: 20,
  });
  // The scan's cutover is older than every event here.
  await prisma.syncMetadata.upsert({
    where: { key: SOKO_EVENTS_SYNC_KEY },
    create: { key: SOKO_EVENTS_SYNC_KEY, lastSyncedAt: new Date() },
    update: {},
  });
}, 30_000);

afterEach(async () => {
  vi.restoreAllMocks();
  flag.on = onSplitLayout;
  for (const cleanUp of [...jobCleanUps, ...cleanUps.reverse()])
    await cleanUp();
  flag.on = false;
}, 60_000);

describe("Mainnet, on each layout", () => {
  it("wakes linked Mainnet Jobs and tagged Tasks together", async () => {
    const { botId, turnId } = await createBot(owner);
    const stranger = await createUser();
    const parent = await createTask({ name: "Parent Task", eventId: null });
    const hidden = await createTask({
      name: "Hidden parent",
      visibility: "PRIVATE",
      ownerId: stranger,
      eventId: null,
    });
    const tagged = await createJob("mainnet", {
      name: "Tagged Mainnet Job",
      taskId: parent,
    });
    const legacy = await createJob("mainnet", {
      name: "Legacy Job",
      status: "FAILED",
    });
    const behindPrivate = await createJob("mainnet", {
      name: "Job of a hidden Task",
      taskId: hidden,
    });
    const foreign = await createJob("mainnet", {
      name: "Someone else's Job",
      ownerId: stranger,
    });
    const task = await createTask({ name: "Preprod-tagged Task" });
    const statusOnly = await createTask({
      name: "Status-only Task",
      eventId: null,
    });
    const rows = [
      await delegate(turnId, "mainnet", { jobId: tagged.id }),
      await delegate(turnId, null, { jobId: legacy.id }),
      await delegate(turnId, "mainnet", { jobId: behindPrivate.id }),
      await delegate(turnId, "mainnet", { jobId: foreign.id }),
      await delegate(turnId, "preprod", { taskId: task }),
      await delegate(turnId, null, { taskId: statusOnly }),
    ];
    recordStarts();

    expect(await tick(botId)).toMatchObject({ scanned: 5, woken: 1 });
    expect(starts).toHaveLength(1);
    const [start] = starts;
    expect(start.network).toBe("mainnet");
    expect("expectedPreprodGeneration" in start).toBe(false);
    expect(start.message).toContain(
      `Job "Tagged Mainnet Job" (id ${tagged.id}) is now COMPLETED`,
    );
    expect(start.message).not.toContain(
      `Job "Legacy Job" (id ${legacy.id}) is now FAILED`,
    );
    expect(start.message).toContain(`Task "Preprod-tagged Task"`);
    expect(start.message).toContain(`Task "Status-only Task"`);
    expect(start.message).not.toContain("Job of a hidden Task");
    expect(start.message).not.toContain("Someone else's Job");
    expect(
      await prisma.sokoBotEventInbox.findMany({
        where: { botId },
        orderBy: { eventId: "asc" },
        select: { eventId: true, purpose: true, network: true },
      }),
    ).toEqual(
      [
        { eventId: tagged.eventId, purpose: "JOB_EVENT", network: "mainnet" },
        {
          eventId: `${statusOnly}:INPUT_REQUIRED`,
          purpose: "TASK_EVENT",
          network: null,
        },
        {
          eventId: (
            await prisma.taskEvent.findFirstOrThrow({ where: { taskId: task } })
          ).id,
          purpose: "TASK_EVENT",
          network: null,
        },
      ].sort((a, b) => a.eventId.localeCompare(b.eventId)),
    );
    // A redelivery starts nothing; the left-out Jobs stay unseen.
    expect(await tick(botId)).toMatchObject({ woken: 0 });
    expect(starts).toHaveLength(1);
    expect((await row(rows[2].id)).lastSeenStatus).toBe("RUNNING");
    expect((await row(rows[3].id)).lastSeenStatus).toBe("RUNNING");
  });

  it.each([false, true])(
    "reads the linked Job event when the legacy ID is present %s",
    async (present) => {
      const { botId, turnId } = await createBot(owner);
      const old = await createJob("mainnet", {
        name: "Earlier",
        status: "FAILED",
      });
      const linked = await createJob("mainnet", {
        name: "Linked",
        status: "COMPLETED",
      });
      const child = await delegate(turnId, "mainnet", { jobId: linked.id });
      if (present) {
        await useHistoricalColumn!();
        await setHistoricalDelegationJob(child.id, old.id);
      }
      recordStarts();
      expect(await tick(botId)).toMatchObject({ scanned: 1, woken: 1 });
      expect(starts[0].message).toContain(
        `Job "Linked" (id ${linked.id}) is now COMPLETED`,
      );
      expect((await row(child.id)).lastSeenEventId).toBe(linked.eventId);
    },
  );

  it("enforces Mainnet Job ownership and parent visibility on dual-linked Task+Job rows", async () => {
    const { botId, turnId } = await createBot(owner);
    const stranger = await createUser();
    const accessibleTask = await createTask({
      id: "dual-shared-task",
      name: "Shared dual Task",
      eventId: "T-dual-shared-task",
    });
    const otherOwnersJob = await createJob("mainnet", {
      id: "dual-other-owners-job",
      name: "Other owner's Job",
      ownerId: stranger,
    });
    const privateParent = await createTask({
      name: "Private dual parent",
      visibility: "PRIVATE",
      ownerId: stranger,
      eventId: null,
    });
    const hiddenParentJob = await createJob("mainnet", {
      name: "Job behind hidden parent",
      ownerId: owner,
      taskId: privateParent,
    });

    const foreignDual = await delegate(
      turnId,
      "mainnet",
      { taskId: accessibleTask, jobId: otherOwnersJob.id },
      null,
    );
    const hiddenDual = await delegate(
      turnId,
      "mainnet",
      { taskId: accessibleTask, jobId: hiddenParentJob.id },
      null,
    );
    const beforeForeign = await row(foreignDual.id);
    const beforeHidden = await row(hiddenDual.id);
    recordStarts();

    // Negative controls: both dual-linked rows are suppressed even with Preprod off.
    expect(await tick(botId)).toMatchObject({ scanned: 2, woken: 0 });
    expect(await tick(botId)).toMatchObject({ scanned: 2, woken: 0 });
    expect(starts).toEqual([]);
    expect(await row(foreignDual.id)).toEqual(beforeForeign);
    expect(await row(hiddenDual.id)).toEqual(beforeHidden);

    // Positive control: an owner-matching Job on a dual-linked row wakes once.
    const ownJob = await createJob("mainnet", {
      name: "Owner-matching dual Job",
      ownerId: owner,
    });
    const ownDual = await delegate(
      turnId,
      "mainnet",
      { taskId: accessibleTask, jobId: ownJob.id },
      null,
    );
    expect(await tick(botId)).toMatchObject({ scanned: 3, woken: 1 });
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({
      network: "mainnet",
      eventBatch: [
        expect.objectContaining({
          entityId: accessibleTask,
          eventId: "T-dual-shared-task",
          purpose: "TASK_EVENT",
          delegationIds: [ownDual.id],
        }),
      ],
    });
    expect(await tick(botId)).toMatchObject({ scanned: 3, woken: 0 });
    expect(await row(foreignDual.id)).toEqual(beforeForeign);
    expect(await row(hiddenDual.id)).toEqual(beforeHidden);
  });

  it("reads a column-only Task delegation like a Task with no Job", async () => {
    const { botId, turnId } = await createBot(owner);
    const stranger = await createUser();
    const taskId = await createTask({ name: "Shared dual Task" });
    const foreign = await createJob("mainnet", { ownerId: stranger });
    const privateTask = await createTask({
      ownerId: stranger,
      visibility: "PRIVATE",
    });
    const hidden = await createJob("mainnet", { taskId: privateTask });
    const own = await createJob("mainnet");
    const rows = [];
    for (const job of [foreign, hidden, own]) {
      rows.push(
        await delegate(turnId, "preprod", { taskId, jobId: job.id }, null),
      );
    }
    rows.push(await delegate(turnId, "preprod", { taskId }, null));
    recordStarts();
    expect(await tick(botId)).toMatchObject({ scanned: 4, woken: 1 });
    expect(starts[0]?.eventBatch?.[0]?.delegationIds?.slice().sort()).toEqual(
      rows.map((row) => row.id).sort(),
    );
  });

  it("wakes each member of a shared bot for that member's own Jobs", async () => {
    const other = await createUser();
    const shared = await createBot(null, owner);
    const otherTurn = await prisma.sokoBotTurn.create({
      data: turnData(shared.botId, other, `source-${randomUUID()}`, "mainnet"),
    });
    const mine = await createJob("mainnet", { name: "Owner's Job" });
    const theirs = await createJob("mainnet", {
      name: "Member's Job",
      ownerId: other,
    });
    const crossed = await createJob("mainnet", {
      name: "Member's Job on the owner's turn",
      ownerId: other,
    });
    await delegate(shared.turnId, "mainnet", { jobId: mine.id });
    await delegate(otherTurn.id, "mainnet", { jobId: theirs.id });
    await delegate(shared.turnId, null, { jobId: crossed.id });
    recordStarts();

    expect(await tick(shared.botId)).toMatchObject({ woken: 2 });
    const byUser = new Map(starts.map((start) => [start.userId, start]));
    expect(byUser.get(owner)?.message).toContain("Owner's Job");
    expect(byUser.get(owner)?.message).not.toContain("Member's Job");
    expect(byUser.get(other)?.message).toContain(
      `Member's Job" (id ${theirs.id})`,
    );
  });

  it("reads a page's Jobs in the same number of statements for one delegation or six", async () => {
    const { botId, turnId } = await createBot(owner);
    const counts: number[] = [];
    for (const size of [1, 6]) {
      for (let index = counts.length ? 1 : 0; index < size; index++) {
        const parent = await createTask({ eventId: null });
        const job = await createJob("mainnet", { taskId: parent });
        const delegation = await delegate(turnId, "mainnet", {
          jobId: job.id,
        });
        // Already seen: nothing per delegation follows the page's reads.
        await prisma.sokoBotDelegation.update({
          where: { id: delegation.id },
          data: { lastSeenStatus: "COMPLETED", lastSeenEventId: job.eventId },
        });
      }
      const recorded = recordStatements();
      expect(await tick(botId)).toMatchObject({ scanned: size, woken: 0 });
      recorded.restore();
      counts.push(recorded.texts.length);
    }
    expect(counts[1]).toBe(counts[0]);
  });

  it("reads later Mainnet Job events and commits consumed prefixes before a failed start", async () => {
    const { botId, turnId } = await createBot(owner);
    const t1 = new Date("2090-01-01T00:00:01Z");
    const t2 = new Date("2090-01-01T00:00:02Z");
    const t3 = new Date("2090-01-01T00:00:03Z");
    const mainnetDb = createNetworkScope("mainnet").networkDb;

    const job = await createJob("mainnet", {
      name: "Cursor Job",
      status: "RUNNING",
      eventId: "main-before",
      eventAt: t1,
    });
    await mainnetDb.jobEvent.createMany({
      data: [
        {
          id: "main-consumed",
          jobId: job.id,
          status: "AWAITING_INPUT",
          createdAt: t2,
        },
        {
          id: "main-pending",
          jobId: job.id,
          status: "FAILED",
          createdAt: t3,
        },
      ],
    });
    const delegation = await delegate(turnId, "mainnet", { jobId: job.id });
    await prisma.sokoBotDelegation.update({
      where: { id: delegation.id },
      data: { lastSeenEventId: "main-before", lastSeenEventAt: t1 },
    });
    await reserveEventOccurrence(prisma, botId, turnId, "mainnet", {
      eventId: "main-consumed",
      entityId: job.id,
      purpose: "JOB_EVENT",
      status: "AWAITING_INPUT",
      designatedHandlerBotId: botId,
    });

    expectCoreLog(
      "error",
      "Could not wake a Soko Bot for changes in its delegated work",
      1,
    );
    let failOnce = true;
    recordStarts(async () => {
      if (failOnce) {
        failOnce = false;
        throw new Error("Injected Mainnet start failure");
      }
    });

    // Tick 1: Mainnet commits consumedPrefix before startTurn, even when startTurn throws.
    expect(await tick(botId)).toMatchObject({
      scanned: 1,
      woken: 0,
      failed: 1,
    });
    expect(await row(delegation.id)).toMatchObject({
      lastSeenStatus: "AWAITING_INPUT",
      lastSeenEventId: "main-consumed",
      lastSeenEventAt: t2,
    });

    // Tick 2: pending event wakes once; tick 3 wakes none.
    expect(await tick(botId)).toMatchObject({
      scanned: 1,
      woken: 1,
      failed: 0,
    });
    expect(starts.at(-1)?.eventBatch).toEqual([
      expect.objectContaining({
        eventId: "main-pending",
        entityId: job.id,
        status: "FAILED",
      }),
    ]);
    expect(await row(delegation.id)).toMatchObject({
      lastSeenStatus: "FAILED",
      lastSeenEventId: "main-pending",
      lastSeenEventAt: t3,
    });
    expect(await tick(botId)).toMatchObject({ scanned: 1, woken: 0 });
  });

  it("never selects, loads, writes, or starts a Preprod Job delegation while Preprod is off", async () => {
    const { botId, turnId } = await createBot(owner);
    // Written while Preprod was on; read while it is off.
    flag.on = onSplitLayout;
    const preprodJob = await createJob(onSplitLayout ? "preprod" : "mainnet", {
      name: "Preprod Job",
    });
    flag.on = false;
    const mainnetJob = await createJob("mainnet", { name: "Mainnet Job" });
    const preprod = await delegate(turnId, "preprod", { jobId: preprodJob.id });
    await delegate(turnId, "mainnet", { jobId: mainnetJob.id });
    const before = await row(preprod.id);
    recordStarts();

    expect(await tick(botId)).toMatchObject({ scanned: 1, woken: 1 });
    expect(await tick(botId)).toMatchObject({ scanned: 1, woken: 0 });
    expect(starts.map((start) => start.network)).toEqual(["mainnet"]);
    expect(starts[0].message).not.toContain("Preprod Job");
    expect(await row(preprod.id)).toEqual(before);
  });

  it("keeps a Mainnet 'preprod:'-prefixed Job ID separate without colliding with an excluded Preprod Job", async () => {
    const { botId, turnId } = await createBot(owner);
    await createJob("mainnet", {
      id: "preprod:custom",
      name: "mainnet preprod:custom",
      status: "COMPLETED",
      eventId: "main-evt",
    });
    flag.on = onSplitLayout;
    await createJob(onSplitLayout ? "preprod" : "mainnet", {
      id: "custom",
      name: "preprod custom",
      status: "FAILED",
      eventId: "pre-evt",
    });
    flag.on = false;
    await delegate(turnId, "mainnet", { jobId: "preprod:custom" });
    const preprodRow = await delegate(turnId, "preprod", { jobId: "custom" });
    const beforePreprod = await row(preprodRow.id);
    recordStarts();

    expect(await tick(botId)).toMatchObject({ scanned: 1, woken: 1 });
    expect(starts).toHaveLength(1);
    expect(starts[0].network).toBe("mainnet");
    expect(starts[0].eventBatch).toEqual([
      expect.objectContaining({
        entityId: "preprod:custom",
        eventId: "main-evt",
        status: "COMPLETED",
      }),
    ]);
    expect(await row(preprodRow.id)).toEqual(beforePreprod);
  });

  it("hydrates distinct Jobs per page across several full pages of a bot-scoped scan", async () => {
    const { botId, turnId } = await createBot(owner);
    const agentId = await agentOn("mainnet");
    const total = 1001;
    const jobData = [];
    const eventData = [];
    const delegationData = [];
    for (let index = 0; index < total; index++) {
      const id = `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
      const jobId = `scoped-job-${String(index + 1).padStart(4, "0")}`;
      const eventId = `scoped-evt-${String(index + 1).padStart(4, "0")}`;
      const pending = index === 0 || index === total - 1;
      jobData.push({
        id: jobId,
        name: `Scoped Job ${index + 1}`,
        workspaceId,
        ownerId: owner,
        agentId,
        agentJobId: `agent-${jobId}`,
        jobType: "FREE" as const,
      });
      eventData.push({
        id: eventId,
        jobId,
        status: pending ? ("COMPLETED" as const) : ("RUNNING" as const),
        createdAt: new Date(LATER.getTime() + index * 1000),
      });
      delegationData.push({
        id,
        turnId,
        toolCallId: `tool-${jobId}`,
        kind: "JOB" as const,
        action: "delegate",
        network: "mainnet",
        jobId,
        lastSeenStatus: "RUNNING",
        lastSeenEventId: pending ? null : eventId,
      });
    }
    const db = createNetworkScope("mainnet").networkDb;
    await db.job.createMany({ data: jobData });
    await db.jobEvent.createMany({ data: eventData });
    await createLinkedFixtureDelegations("mainnet", delegationData);
    recordStarts();

    const recorded = recordStatements();
    const result = await tick(botId);
    recorded.restore();

    expect(result).toMatchObject({ scanned: total, woken: 1, failed: 0 });
    const jobBindCounts = recorded.texts.flatMap((sql, index) =>
      !sql.includes(SPLIT_PAGE_MARK) &&
      (sql.includes('FROM "public"."Job"') ||
        sql.includes('FROM "mainnet"."Job"'))
        ? [recorded.statements[index].length]
        : [],
    );
    if (onSplitLayout) {
      // One statement per page with a handful of binds, and no Job read of its own.
      const pageBindCounts = recorded.texts.flatMap((sql, index) =>
        sql.includes(SPLIT_PAGE_MARK)
          ? [recorded.statements[index].length]
          : [],
      );
      expect(jobBindCounts).toEqual([]);
      expect(pageBindCounts).toHaveLength(3);
      for (const binds of pageBindCounts) expect(binds).toBeLessThanOrEqual(10);
      // Each page is bounded before any relation joins, so no relation is
      // read for more rows than the page holds (500).
      const external = new Pool({ connectionString: process.env.DATABASE_URL });
      try {
        for (const [index, sql] of recorded.texts.entries()) {
          if (!sql.includes(SPLIT_PAGE_MARK)) continue;
          const { rows } = await external.query(
            `EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`,
            recorded.statements[index],
          );
          const plan: PlanNode = rows[0]["QUERY PLAN"][0].Plan;
          for (const limit of planNodes(plan).filter((node) =>
            relationsUnder(node).has("soko_bot_delegation"),
          ))
            if (limit["Node Type"] === "Limit")
              expect([...relationsUnder(limit)].sort()).toEqual([
                "soko_bot",
                "soko_bot_delegation",
                "soko_bot_delegation_job",
                "soko_bot_turn",
              ]);
          const read = rowsRead(plan);
          for (const relation of ["Job", "jobEvent", "task", "taskEvent"])
            expect(read[relation] ?? 0).toBeLessThanOrEqual(500);
        }
      } finally {
        await external.end();
      }
    } else {
      // Prisma binds each page's Job IDs plus its OFFSET parameter (at most 501).
      expect(jobBindCounts).toEqual([501, 501, 2]);
    }
    expect(starts).toHaveLength(1);
    expect(starts[0].eventBatch?.map((item) => item.entityId)).toEqual([
      "scoped-job-0001",
      "scoped-job-1001",
    ]);
  }, 60_000);

  it("keeps empty-string Job and private parent Task IDs matching origin/main", async () => {
    const { botId, turnId } = await createBot(owner);
    const stranger = await createUser();
    await createJob("mainnet", {
      id: "",
      name: "mainnet ",
      status: "FAILED",
      eventId: "empty-job-e",
    });
    const emptyJobDelegation = await delegate(turnId, "mainnet", { jobId: "" });
    await createTask({
      id: "",
      name: "Private empty-id parent",
      visibility: "PRIVATE",
      ownerId: stranger,
      eventId: null,
    });
    await createJob("mainnet", {
      id: "private-parent-edge",
      name: "mainnet private-parent-edge",
      status: "FAILED",
      eventId: "E-private-parent-edge",
      taskId: "",
    });
    const privateParentDelegation = await delegate(turnId, "mainnet", {
      jobId: "private-parent-edge",
    });
    const beforePrivate = await row(privateParentDelegation.id);
    recordStarts();

    expect(await tick(botId)).toMatchObject({
      scanned: 2,
      woken: 1,
      deferred: 0,
      failed: 0,
    });
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({
      network: "mainnet",
      userId: owner,
      sokoBotId: botId,
      workspaceId,
      clientTurnId:
        "event:4bee746f5d662d0fb710cb4bab5acf671ab447225fbe789113d0f42c03c7aa22",
      source: "EVENT",
      eventBatch: [
        {
          eventId: "empty-job-e",
          entityId: "",
          purpose: "JOB_EVENT",
          status: "FAILED",
          designatedHandlerBotId: botId,
          delegationEventAt: LATER,
          delegationIds: [emptyJobDelegation.id],
        },
      ],
    });
    expect(starts[0].message).toContain(
      '- Job "mainnet " (id ) is now FAILED (was RUNNING).',
    );
    expect(starts[0].message).not.toContain("private-parent-edge");
    expect(await row(privateParentDelegation.id)).toEqual(beforePrivate);
  });

  it("wakes on a Task's and a Job's newest event, the larger id breaking a tie", async () => {
    const { botId, turnId } = await createBot(owner);
    const tie = new Date("2091-01-01T00:00:00Z");
    const older = new Date("2090-01-01T00:00:00Z");
    const task = await createTask({
      name: "Tied Task",
      eventId: "te-a",
      eventAt: tie,
    });
    await prisma.taskEvent.createMany({
      data: [
        { id: "te-b", taskId: task, comment: "Newest note", createdAt: tie },
        { id: "te-z", taskId: task, comment: "Oldest note", createdAt: older },
      ],
    });
    const job = await createJob("mainnet", {
      name: "Tied Job",
      status: "RUNNING",
      eventId: "je-a",
      eventAt: tie,
    });
    await createNetworkScope("mainnet").networkDb.jobEvent.createMany({
      data: [
        { id: "je-b", jobId: job.id, status: "FAILED", createdAt: tie },
        { id: "je-z", jobId: job.id, status: "COMPLETED", createdAt: older },
      ],
    });
    await delegate(turnId, "mainnet", { taskId: task });
    await delegate(turnId, "mainnet", { jobId: job.id });
    recordStarts();

    expect(await tick(botId)).toMatchObject({ woken: 1 });
    expect(
      starts[0].eventBatch
        ?.map(({ eventId, status }) => ({ eventId, status }))
        .sort((a, b) => a.eventId.localeCompare(b.eventId)),
    ).toEqual([
      { eventId: "je-b", status: "FAILED" },
      { eventId: "te-b", status: "INPUT_REQUIRED" },
    ]);
    expect(starts[0].message).toContain("Newest note");
    expect(starts[0].message).not.toContain("Oldest note");
  });

  it("sees a Job deleted, renamed, or given a new event between pages of a scoped scan on the next page", async () => {
    const { botId, turnId } = await createBot(owner);
    const { prefix } = await seenJobDelegations(turnId, 500);
    const db = createNetworkScope("mainnet").networkDb;
    // Seen RUNNING Jobs whose delegations sort after the first page.
    const pageTwo = async (name: string, at: string) => {
      const job = await createJob("mainnet", { name, status: "RUNNING" });
      await createFixtureDelegation(
        {
          id: `${prefix}-0000-4000-8000-${at}`,
          turnId,
          toolCallId: randomUUID(),
          kind: "JOB",
          action: "delegate",
          network: "mainnet",
          lastSeenStatus: "RUNNING",
          lastSeenEventId: job.eventId,
        },
        job.id,
      );
      return job;
    };
    const deleted = await pageTwo("Deleted between pages", "900000000001");
    const renamed = await pageTwo("Old name", "900000000002");
    const evented = await pageTwo("New event", "900000000003");
    recordStarts();
    afterPageReads(async (page) => {
      if (page !== 0) return;
      await db.job.delete({ where: { id: deleted.id } });
      await db.job.update({
        where: { id: renamed.id },
        data: {
          name: "New name",
          events: {
            create: {
              id: "renamed-done",
              status: "COMPLETED",
              createdAt: LATER,
            },
          },
        },
      });
      await db.jobEvent.create({
        data: {
          id: "evented-failed",
          jobId: evented.id,
          status: "FAILED",
          createdAt: new Date(LATER.getTime() + 1000),
        },
      });
    });

    expect(await tick(botId)).toMatchObject({
      scanned: 502,
      woken: 1,
      failed: 0,
    });
    expect(starts).toHaveLength(1);
    expect(
      starts[0].eventBatch?.map(({ entityId, eventId, status }) => ({
        entityId,
        eventId,
        status,
      })),
    ).toEqual([
      { entityId: renamed.id, eventId: "renamed-done", status: "COMPLETED" },
      { entityId: evented.id, eventId: "evented-failed", status: "FAILED" },
    ]);
    expect(starts[0].message).toContain(`Job "New name" (id ${renamed.id})`);
    expect(starts[0].message).not.toContain("Old name");
    expect(starts[0].message).not.toContain("Deleted between pages");
  }, 60_000);

  /**
   * Codex round 4: a writer commits a Job's next state while the tick reads
   * the page. Committed once the page read has returned, before the scan uses
   * it, so both layouts work on the state before the commit, then after it.
   */
  async function writerAfterFirstPage(
    jobId: string,
    next: { name: string; status: "RUNNING" | "COMPLETED" },
  ) {
    const external = new Pool({ connectionString: process.env.DATABASE_URL });
    const writer = await external.connect();
    await writer.query("BEGIN");
    await writer.query(`UPDATE ${jobTable} SET name = $1 WHERE id = $2`, [
      next.name,
      jobId,
    ]);
    await writer.query(
      `INSERT INTO ${jobEventTable} (id, "jobId", "createdAt", "updatedAt", status) VALUES ($1, $2, $3, $3, $4)`,
      ["next-event", jobId, new Date(LATER.getTime() + 20_000), next.status],
    );
    let committed = false;
    afterPageReads(async (page) => {
      if (page !== 0) return;
      await writer.query("COMMIT");
      committed = true;
    });
    return {
      committed: () => committed,
      end: async () => {
        if (!committed) await writer.query("ROLLBACK");
        writer.release();
        await external.end();
      },
    };
  }

  async function threeTicks(botId: string) {
    const woken: number[] = [];
    for (let index = 0; index < 3; index++)
      woken.push((await tick(botId)).woken);
    return woken;
  }

  it("delivers a pending event once when the Job's next status commits during the page read", async () => {
    const { botId, turnId } = await createBot(owner);
    const parent = await createTask({ name: "Ordinary parent", eventId: null });
    const job = await createJob("mainnet", {
      name: "Old name",
      status: "AWAITING_INPUT",
      eventId: "pending-event",
      taskId: parent,
    });
    const delegation = await delegate(turnId, "mainnet", { jobId: job.id });
    recordStarts();
    const writer = await writerAfterFirstPage(job.id, {
      name: "New name",
      status: "RUNNING",
    });
    let woken: number[];
    try {
      woken = await threeTicks(botId);
    } finally {
      await writer.end();
    }

    expect(writer.committed()).toBe(true);
    expect(woken).toEqual([1, 0, 0]);
    expect(starts[0].eventBatch).toEqual([
      expect.objectContaining({
        eventId: "pending-event",
        entityId: job.id,
        status: "AWAITING_INPUT",
      }),
    ]);
    expect(starts[0].message).toContain(`Job "Old name" (id ${job.id})`);
    expect(
      (
        await prisma.sokoBotEventInbox.findMany({
          where: { botId },
          select: { eventId: true },
        })
      ).map(({ eventId }) => eventId),
    ).toEqual(["pending-event"]);
    expect(await row(delegation.id)).toMatchObject({
      lastSeenStatus: "RUNNING",
      lastSeenEventId: "next-event",
    });
  });

  it("never pairs a Job's old name with its new status when both commit during the page read", async () => {
    const { botId, turnId } = await createBot(owner);
    const parent = await createTask({ name: "Ordinary parent", eventId: null });
    const job = await createJob("mainnet", {
      name: "Old name",
      status: "RUNNING",
      eventId: "running-event",
      taskId: parent,
    });
    await delegate(turnId, "mainnet", { jobId: job.id });
    recordStarts();
    const writer = await writerAfterFirstPage(job.id, {
      name: "New name",
      status: "COMPLETED",
    });
    let woken: number[];
    try {
      woken = await threeTicks(botId);
    } finally {
      await writer.end();
    }

    expect(writer.committed()).toBe(true);
    expect(woken).toEqual([0, 1, 0]);
    expect(starts).toHaveLength(1);
    expect(starts[0].eventBatch).toEqual([
      expect.objectContaining({ eventId: "next-event", status: "COMPLETED" }),
    ]);
    expect(starts[0].message).toContain(`Job "New name" (id ${job.id})`);
    expect(starts[0].message).not.toContain("Old name");
  });

  it("starts one turn for an event two ticks read at once", async () => {
    const { botId, turnId } = await createBot(owner);
    const job = await createJob("mainnet", { name: "Read twice" });
    await delegate(turnId, "mainnet", { jobId: job.id });
    // Both ticks hold their page until the other has read its own.
    let arrived = 0;
    let release: () => void = () => {};
    const bothRead = new Promise<void>((resolve) => {
      release = resolve;
    });
    afterPageReads(async () => {
      arrived += 1;
      if (arrived === 2) release();
      await Promise.race([
        bothRead,
        new Promise((resolve) => setTimeout(resolve, 10_000)),
      ]);
    });
    expectCoreLog(
      "error",
      "Could not wake a Soko Bot for changes in its delegated work",
      1,
    );
    recordStarts();
    const results = await Promise.allSettled([tick(botId), tick(botId)]);

    expect(arrived).toBe(2);
    expect(starts).toHaveLength(2);
    expect(starts[1].clientTurnId).toBe(starts[0].clientTurnId);
    expect(starts[1].eventBatch).toEqual(starts[0].eventBatch);
    // The turn key admits one of the two; the other start is refused.
    expect(
      await prisma.sokoBotTurn.count({
        where: { sokoBotId: botId, clientTurnId: starts[0].clientTurnId },
      }),
    ).toBe(1);
    expect(
      await prisma.sokoBotEventInbox.count({
        where: { botId, eventId: job.eventId },
      }),
    ).toBe(1);
    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "fulfilled",
    ]);
  });

  it.each([
    ["an empty", "", [1, 0]],
    ["no", null, [1, 0]],
    ["a valid", "ffffffff-ffff-4fff-bfff-ffffffffffff", [0, 1]],
  ] as const)(
    "resumes the global scan from %s stored cursor as origin/main does",
    async (_, cursorId, wakes) => {
      const { botId } = await waitingFirstRow();
      await storeCursor(cursorId);
      recordStarts();

      expect(await ticksWaking(botId, () => tick())).toEqual(wakes);
    },
  );

  it("reads an empty bot id as an unscoped scan as origin/main does", async () => {
    const { botId } = await waitingFirstRow();
    await storeCursor(null);
    recordStarts();

    expect(
      await ticksWaking(botId, () =>
        sokoBotEventsSyncService.syncDelegatedWork({
          abortSignal: new AbortController().signal,
          shouldContinue: () => true,
          sokoBotId: "",
        }),
      ),
    ).toEqual([1, 0]);
  });

  it.each([
    ["stored cursor", { cursorId: "not-a-uuid" }],
    ["bot id", { sokoBotId: "not-a-uuid" }],
  ] as const)(
    "rejects a malformed %s before any write, as origin/main does",
    async (_, malformed) => {
      const { botId } = await waitingFirstRow();
      await storeCursor("cursorId" in malformed ? malformed.cursorId : null);
      recordStarts();
      const scan = () =>
        prisma.syncMetadata.findUniqueOrThrow({
          where: { key: SOKO_EVENTS_SYNC_KEY },
        });
      const before = await scan();

      for (let index = 0; index < 2; index++)
        await expect(
          sokoBotEventsSyncService.syncDelegatedWork({
            abortSignal: new AbortController().signal,
            shouldContinue: () => true,
            ...("sokoBotId" in malformed
              ? { sokoBotId: malformed.sokoBotId }
              : {}),
          }),
        ).rejects.toThrow(/uuid/i);
      expect(starts.filter((start) => start.sokoBotId === botId)).toEqual([]);
      expect(await scan()).toEqual(before);
    },
  );
});

interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  Plans?: PlanNode[];
}

const planNodes = (node: PlanNode): PlanNode[] => [
  node,
  ...(node.Plans ?? []).flatMap(planNodes),
];

const relationsUnder = (node: PlanNode) =>
  new Set(planNodes(node).flatMap((child) => child["Relation Name"] ?? []));

/** Rows each relation's scans read, returned or filtered, over all loops. */
function rowsRead(plan: PlanNode) {
  const read: Record<string, number> = {};
  for (const node of planNodes(plan)) {
    const relation = node["Relation Name"];
    if (!relation) continue;
    read[relation] =
      (read[relation] ?? 0) +
      (node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0)) *
        node["Actual Loops"];
  }
  return read;
}

/** A waiting Mainnet Job delegation that sorts before every other row. */
async function waitingFirstRow() {
  const bot = await createBot(owner);
  const job = await createJob("mainnet", { name: "First in the scan" });
  await createFixtureDelegation(
    {
      id: `00000000-0000-0000-0000-${randomUUID().slice(-12)}`,
      turnId: bot.turnId,
      toolCallId: randomUUID(),
      kind: "JOB",
      action: "delegate",
      network: "mainnet",
      lastSeenStatus: "RUNNING",
    },
    job.id,
  );
  return bot;
}

/** Stores the global scan's cursor until the test ends. */
async function storeCursor(cursorId: string | null) {
  const { cursorId: before } = await prisma.syncMetadata.findUniqueOrThrow({
    where: { key: SOKO_EVENTS_SYNC_KEY },
  });
  cleanUps.push(() =>
    prisma.syncMetadata.update({
      where: { key: SOKO_EVENTS_SYNC_KEY },
      data: { cursorId: before },
    }),
  );
  await prisma.syncMetadata.update({
    where: { key: SOKO_EVENTS_SYNC_KEY },
    data: { cursorId },
  });
}

/** The bot's starts on each of two ticks. */
async function ticksWaking(botId: string, run: () => Promise<unknown>) {
  const wakes: number[] = [];
  for (let index = 0; index < 2; index++) {
    const before = starts.length;
    await run();
    wakes.push(
      starts.slice(before).filter((start) => start.sokoBotId === botId).length,
    );
  }
  return wakes;
}

async function runContendedDeletionCheck(
  botId: string,
  turnId: string,
  parentTaskId: string,
) {
  const taskTable = '"public"."task"';
  const doomed = await createJob("mainnet", {
    name: "Deleted under pool contention",
    status: "FAILED",
    taskId: parentTaskId,
  });
  await delegate(turnId, "mainnet", { jobId: doomed.id });
  recordStarts();

  let activePool: Pool | undefined;
  const origEmit = Pool.prototype.emit;
  Pool.prototype.emit = function (
    type: string | symbol,
    ...args: unknown[]
  ): boolean {
    if (type === "acquire") activePool = this;
    return origEmit.call(this, type, ...args);
  };
  try {
    await prisma.$queryRawUnsafe("SELECT 1");
  } finally {
    Pool.prototype.emit = origEmit;
  }
  expect(activePool).toBeDefined();
  expect(activePool!.options.max).toBe(10);
  const held: PoolClient[] = [];
  for (let index = 0; index < 9; index++) {
    held.push(await activePool!.connect());
  }

  const external = new Pool({ connectionString: process.env.DATABASE_URL });
  const writer = await external.connect();
  await writer.query("BEGIN");
  await writer.query(`DELETE FROM ${jobTable} WHERE id = $1`, [doomed.id]);

  const origQuery = Client.prototype.query;
  let committed = false;
  let commitPromise: Promise<unknown> | undefined;
  Client.prototype.query = function (
    this: Client,
    ...args: Parameters<Client["query"]>
  ) {
    const cfg = args[0] as string | { text?: string; values?: unknown[] };
    const sql = typeof cfg === "string" ? cfg : cfg?.text;
    const binds =
      (typeof cfg === "object" && cfg?.values) ||
      (Array.isArray(args[1]) ? args[1] : []);
    // Today's layout: the parent Task read of the relation loader. Split
    // layout: the page's one statement, which reads the parent Task too.
    if (
      !committed &&
      (onSplitLayout
        ? sql?.includes(SPLIT_PAGE_MARK)
        : sql?.includes(` FROM ${taskTable} `) && binds.includes(parentTaskId))
    ) {
      committed = true;
      commitPromise = writer.query("COMMIT").finally(() => {
        writer.release();
        for (const client of held) client.release();
        return external.end();
      });
      return commitPromise.then(() =>
        origQuery.apply(this, args as never),
      ) as never;
    }
    return origQuery.apply(this, args as never);
  } as Client["query"];

  try {
    expect(await tick(botId)).toMatchObject({ woken: 0, failed: 0 });
    expect(await tick(botId)).toMatchObject({ woken: 0, failed: 0 });
  } finally {
    Client.prototype.query = origQuery;
    if (commitPromise) {
      await commitPromise;
    } else {
      await writer.query("ROLLBACK").catch(() => undefined);
      writer.release();
      for (const client of held) client.release();
      await external.end();
    }
  }
  expect(committed).toBe(true);
  expect(starts).toEqual([]);
  expect(await prisma.sokoBotEventInbox.findMany({ where: { botId } })).toEqual(
    [],
  );
}

describe.runIf(!onSplitLayout)(
  "Today's layout keeps origin/main's unchanged loader",
  () => {
    it("executes origin/main's relation loader without the split page statement", async () => {
      const { botId, turnId } = await createBot(owner);
      const parent = await createTask({ name: "Parent Task", eventId: null });
      const job = await createJob("mainnet", {
        name: "Public layout Job",
        taskId: parent,
      });
      await delegate(turnId, "mainnet", { jobId: job.id });
      recordStarts();

      const recorded = recordStatements();
      expect(await tick(botId)).toMatchObject({ scanned: 1, woken: 1 });
      recorded.restore();
      expect(
        recorded.texts.filter((sql) => sql.includes(SPLIT_PAGE_MARK)),
      ).toEqual([]);
      expect(
        recorded.texts.some((sql) =>
          sql.includes('FROM "public"."soko_bot_delegation"'),
        ),
      ).toBe(true);
    });

    it("returns from the split page statement exactly the pages origin/main's relation loader returns", async () => {
      const stranger = await createUser();
      const { botId, turnId } = await createBot(owner);
      const parentTurn = await prisma.sokoBotTurn.create({
        data: {
          ...turnData(botId, owner, randomUUID(), "mainnet"),
          source: "CHAT",
          chainDepth: 2,
          askedByUserId: stranger,
        },
      });
      const childTurn = await prisma.sokoBotTurn.create({
        data: {
          ...turnData(botId, null, randomUUID(), "mainnet"),
          parentTurnId: parentTurn.id,
          chainDepth: 3,
          askedByUserId: owner,
          capabilityNames: ["tasks.read", "jobs.read"],
        },
      });
      const tie = new Date("2091-01-01T00:00:00Z");
      // A Task with two events at one instant: the larger id is the newest.
      const tiedTask = await createTask({
        name: "Tied Task",
        eventId: "te-a",
        eventAt: tie,
      });
      await prisma.taskEvent.create({
        data: {
          id: "te-b",
          taskId: tiedTask,
          comment: "Second",
          sokoBotId: botId,
          createdAt: tie,
        },
      });
      await prisma.taskEvent.create({
        data: {
          id: "te-z",
          taskId: tiedTask,
          comment: "Older",
          createdAt: new Date("2090-01-01T00:00:00Z"),
        },
      });
      const quietTask = await createTask({ name: "No events", eventId: null });
      const archived = await createTask({ name: "Archived" });
      await prisma.task.update({
        where: { id: archived },
        data: { archivedAt: new Date("2026-01-02T00:00:00Z") },
      });
      const privateParent = await createTask({
        name: "Private parent",
        visibility: "PRIVATE",
        ownerId: stranger,
        eventId: null,
      });
      await createTask({ id: "", name: "Empty-id parent", eventId: null });
      const withParent = await createJob("mainnet", {
        name: "With parent",
        taskId: privateParent,
      });
      const emptyParent = await createJob("mainnet", {
        name: "Empty-id parent Job",
        taskId: "",
      });
      const orphan = await createJob("mainnet", { name: "Without parent" });
      const emptyJob = await createJob("mainnet", {
        id: "",
        name: "Empty-id Job",
      });
      // Three events, two at one instant, and an older one with a larger id.
      const tiedJob = await createJob("mainnet", {
        name: "Tied Job",
        eventId: "je-a",
        eventAt: tie,
        status: "RUNNING",
      });
      await createNetworkScope("mainnet").networkDb.jobEvent.createMany({
        data: [
          { id: "je-b", jobId: tiedJob.id, status: "FAILED", createdAt: tie },
          {
            id: "je-z",
            jobId: tiedJob.id,
            status: "COMPLETED",
            createdAt: new Date("2090-01-01T00:00:00Z"),
          },
        ],
      });
      const quietJob = await createJob("mainnet", { name: "No events" });
      await createNetworkScope("mainnet").networkDb.jobEvent.deleteMany({
        where: { jobId: quietJob.id },
      });
      const unnamed = await createJob("mainnet", { name: "unnamed" });
      await createNetworkScope("mainnet").networkDb.job.update({
        where: { id: unnamed.id },
        data: { name: null, ownerId: null },
      });
      const dualJob = await createJob("mainnet", {
        name: "Dual Job",
        ownerId: stranger,
      });
      const dualTask = await createTask({ name: "Dual Task" });
      const doomedJob = await createJob("mainnet", { name: "Deleted Job" });
      const doomedTask = await createTask({ name: "Task of a deleted Job" });
      await delegate(turnId, "mainnet", { taskId: tiedTask });
      await delegate(childTurn.id, null, { taskId: quietTask });
      await delegate(turnId, "preprod", { taskId: archived });
      await delegate(turnId, "mainnet", { jobId: withParent.id });
      await delegate(childTurn.id, null, { jobId: emptyParent.id });
      await delegate(turnId, "mainnet", { jobId: orphan.id });
      await delegate(turnId, "mainnet", { jobId: emptyJob.id });
      await delegate(childTurn.id, "mainnet", { jobId: tiedJob.id });
      await delegate(turnId, "mainnet", { jobId: quietJob.id });
      await delegate(turnId, null, { jobId: unnamed.id });
      await delegate(turnId, "mainnet", {
        taskId: dualTask,
        jobId: dualJob.id,
      });
      await delegate(turnId, "mainnet", {
        taskId: doomedTask,
        jobId: doomedJob.id,
      });
      await createNetworkScope("mainnet").networkDb.job.delete({
        where: { id: doomedJob.id },
      });
      const withPlan = await delegate(childTurn.id, "mainnet", {
        jobId: orphan.id,
      });
      await prisma.sokoBotDelegation.update({
        where: { id: withPlan.id },
        data: {
          followUp: "Give the findings to Alex",
          followUpTurnId: parentTurn.id,
          followUpAllows: { images: 2, maxCredits: 3.5 },
          authority: { version: 1, grants: ["jobs.read"] },
          lastSeenEventId: orphan.eventId,
          lastSeenEventAt: LATER,
        },
      });
      await prisma.sokoBotDelegation.create({
        data: {
          turnId,
          toolCallId: randomUUID(),
          kind: "TASK",
          action: "reply_to_task",
          taskId: quietTask,
        },
      });
      // A second page: the split statement must page on the same key.
      await seenJobDelegations(turnId, 500);
      const paused = await createBot(null);
      await prisma.sokoBot.update({
        where: { id: paused.botId },
        data: { proactivePaused: true },
      });
      await delegate(paused.turnId, "mainnet", { jobId: orphan.id });

      const pairs: [unknown, unknown][] = [];
      const real = prisma.sokoBotDelegation.findMany.bind(
        prisma.sokoBotDelegation,
      );
      const capture = (input: { sokoBotId?: string; turnIds?: string[] }) =>
        vi
          .spyOn(prisma.sokoBotDelegation, "findMany")
          .mockImplementation((async (args?: Parameters<typeof real>[0]) => {
            const page = await real(args);
            const cursor = (args?.where as { id?: { gt?: string } } | undefined)
              ?.id?.gt;
            // Cloned: the scoped scan appends later pages to the first one.
            pairs.push([
              structuredClone(
                (
                  page as Array<
                    (typeof page)[number] & {
                      jobLink?: { job: unknown } | null;
                    }
                  >
                ).map(({ jobLink, ...row }) => ({
                  ...row,
                  job: jobLink?.job ?? null,
                })),
              ),
              await readSplitDelegationPage(input, cursor),
            ]);
            return page;
          }) as typeof prisma.sokoBotDelegation.findMany);
      const scan = (input: { sokoBotId?: string; turnIds?: string[] }) =>
        sokoBotEventsSyncService.syncDelegatedWork({
          abortSignal: new AbortController().signal,
          // Read only: the pages are compared, no change is acted on.
          shouldContinue: () => false,
          ...input,
        });
      for (const input of [
        { sokoBotId: botId },
        { sokoBotId: botId, turnIds: [childTurn.id] },
        { sokoBotId: paused.botId },
      ]) {
        const spy = capture(input);
        await scan(input);
        spy.mockRestore();
      }

      expect(pairs.map(([page]) => (page as unknown[]).length)).toEqual([
        500, 11, 3, 0,
      ]);
      for (const [relationLoader, splitStatement] of pairs)
        expect(splitStatement).toStrictEqual(relationLoader);
    }, 60_000);

    it("skips a Job deleted during parent Task loading under pool contention", async () => {
      const { botId, turnId } = await createBot(owner);
      const parent = await createTask({
        name: "Contended parent",
        eventId: null,
      });
      await runContendedDeletionCheck(botId, turnId, parent);
    });

    it("keeps origin/main's unscoped failed-turn lookup statement", async () => {
      const { botId } = await createBot(owner);
      const retryTurn = await prisma.sokoBotTurn.create({
        data: {
          ...turnData(botId, owner, randomUUID(), "mainnet"),
          status: "RUNNING",
        },
      });
      await prisma.sokoBotEventInbox.create({
        data: {
          botId,
          turnId: retryTurn.id,
          network: "mainnet",
          eventId: `evt${FOLLOW_UP_RETRY_SUFFIX}`,
          entityId: "job-public",
          purpose: "JOB_EVENT",
          designatedHandlerBotId: botId,
        },
      });
      const recorded = recordStatements();
      await planTurnIds({
        turn: { id: retryTurn.id, sokoBotId: botId },
        scope: { network: "mainnet" },
      } as Parameters<typeof planTurnIds>[0]);
      recorded.restore();
      const lookupSql = recorded.texts.find(
        (sql) =>
          sql.includes('FROM "public"."soko_bot_event_inbox"') &&
          sql.includes('"soko_bot_turn"'),
      );
      expect(lookupSql).toBeDefined();
      expect(lookupSql).not.toContain('"purpose"');
      expect(lookupSql).not.toContain('"network"');
    });
  },
);

describe.runIf(onSplitLayout)("Mainnet page independence", () => {
  it.each([false, true])(
    "returns during Preprod maintenance with Preprod enabled %s",
    async (enabled) => {
      flag.on = enabled;
      const { botId, turnId } = await createBot(owner);
      const job = await createJob("mainnet");
      const delegation = await delegate(turnId, "mainnet", { jobId: job.id });
      const locker = new Client({ connectionString: process.env.DATABASE_URL });
      const observer = new Client({
        connectionString: process.env.DATABASE_URL,
      });
      await locker.connect();
      await observer.connect();
      try {
        await locker.query("BEGIN");
        const {
          rows: [{ pid }],
        } = await locker.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid",
        );
        await locker.query(
          'LOCK TABLE preprod."Job", preprod."jobEvent", preprod.soko_bot_delegation_job IN ACCESS EXCLUSIVE MODE',
        );
        let finished = false;
        const reading = readSplitDelegationPage({ sokoBotId: botId }).finally(
          () => {
            finished = true;
          },
        );
        let waiting = false;
        try {
          while (!finished && !waiting) {
            waiting = (
              await observer.query<{ waiting: boolean }>(
                "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS waiting",
                [pid],
              )
            ).rows[0].waiting;
            if (!finished && !waiting)
              await new Promise((resolve) => setTimeout(resolve, 10));
          }
        } finally {
          await locker.query("ROLLBACK");
        }
        expect((await reading).map((row) => row.id)).toEqual([delegation.id]);
        expect(waiting).toBe(false);
      } finally {
        await locker.end();
        await observer.end();
      }
    },
  );
});

describe.runIf(onSplitLayout)(
  "the failed-turn lookup of a follow-up retry on split layout",
  () => {
    it("collects the failed turns of the retry's own Network only", async () => {
      const { botId } = await createBot(owner);
      const jobId = "job-on-both";
      const turn = async (network: Network, status: "FAILED" | "RUNNING") =>
        (
          await prisma.sokoBotTurn.create({
            data: {
              ...turnData(botId, owner, randomUUID(), network, GENERATION),
              status,
            },
          })
        ).id;
      const inbox = (
        turnId: string,
        network: Network | null,
        eventId: string,
        entityId = jobId,
        purpose = "JOB_EVENT",
      ) =>
        prisma.sokoBotEventInbox.create({
          data: {
            botId,
            turnId,
            network,
            eventId,
            entityId,
            purpose,
            designatedHandlerBotId: botId,
          },
        });
      const mainnetFailed = await turn("mainnet", "FAILED");
      const legacyFailed = await turn("mainnet", "FAILED");
      const preprodFailed = await turn("preprod", "FAILED");
      const taskFailed = await turn("mainnet", "FAILED");
      await inbox(mainnetFailed, "mainnet", "evt");
      await inbox(legacyFailed, null, "evt-legacy");
      await inbox(preprodFailed, "preprod", "evt");
      await inbox(taskFailed, null, "task-evt", "task-on-both", "TASK_EVENT");
      const retry = async (network: Network) => {
        const id = await turn(network, "RUNNING");
        await inbox(id, network, `evt${FOLLOW_UP_RETRY_SUFFIX}`);
        await inbox(
          id,
          null,
          `task-evt-${network}${FOLLOW_UP_RETRY_SUFFIX}`,
          "task-on-both",
          "TASK_EVENT",
        );
        return id;
      };
      const lookup = async (network: Network) => {
        const id = await retry(network);
        const found = await planTurnIds({
          turn: { id, sokoBotId: botId },
          scope: { network },
        } as Parameters<typeof planTurnIds>[0]);
        return { id, found: found.slice().sort() };
      };

      const preprod = await lookup("preprod");
      expect(preprod.found).toEqual(
        [preprod.id, preprodFailed, taskFailed].sort(),
      );
      const mainnet = await lookup("mainnet");
      expect(mainnet.found).toEqual(
        [mainnet.id, mainnetFailed, legacyFailed, taskFailed].sort(),
      );
    });
  },
);

type Interruption = "a1" | "a2" | "b1" | "b2" | "b3" | "c1" | "c2" | "c3";

async function followPreprodJob(switchOff: boolean, variant?: Interruption) {
  flag.on = true;
  await setControl("open", String(GENERATION));
  const preprodRows = () => prisma.$queryRaw`
      SELECT tablename, query_to_xml(format('SELECT * FROM %I.%I r ORDER BY r::text',
        schemaname, tablename), true, false, '')::text AS rows
      FROM pg_tables WHERE schemaname='preprod' ORDER BY tablename`;
  const empty = await preprodRows();
  const preScope = createNetworkScope("preprod");
  const pre = preScope.networkDb;
  const main = createNetworkScope("mainnet").networkDb;
  const { botId: sokoBotId, turnId: origin } = await createBot(owner);
  const byId = (id: string) => ({ where: { id } });
  await prisma.user.update({ ...byId(owner), data: { preprodEnabled: true } });
  const agentId = await agentOn("preprod");
  const endpoint = "https://seller.example.invalid/preprod/";
  const paymentType = "WEB3_CARDANO_V1" as const;
  const data = { apiBaseUrl: endpoint, paymentType };
  const agent = await pre.agent.update({ ...byId(agentId), data });
  const price = { unit: "lovelace", amount: 1_000_000n };
  const fixedPricing = { create: { amounts: { create: price } } };
  const pricing = await pre.agentPricing.update({
    ...byId(agent.pricingId),
    data: { pricingType: "FIXED", fixedPricing },
  });
  const agentFixedPricingId = pricing.agentFixedPricingId!;
  jobCleanUps.push(
    () => pre.unitValue.deleteMany({ where: { agentFixedPricingId } }),
    () => pre.agentFixedPricing.delete(byId(agentFixedPricingId)),
  );
  for (const db of [pre, main]) {
    const data = { unit: price.unit, centsPerUnit: 10000n };
    const cost = await db.creditCost.create({ data });
    cleanUps.push(() => db.creditCost.delete(byId(cost.id)));
  }
  const fixture = [...jobCleanUps.splice(0), ...cleanUps.splice(0).reverse()];
  const removeP = async () => {
    for (const remove of fixture.splice(0)) await remove();
  };
  cleanUps.push(removeP);
  const mainWorkspace = uuidv7();
  const mainOwner = await createUser(mainWorkspace);
  const mainBot = await createBot(mainOwner, mainOwner, mainWorkspace);
  const amount = 100_000n * 10_000_000_000n;
  for (const userId of [owner, mainOwner]) {
    const sourceCreditBucket = { create: { userId, amount } };
    const data = { userId, amount, sourceCreditBucket };
    await main.transaction.create({ data });
  }
  const funding = (userId: string, db = main) =>
    db.transaction.findMany({
      where: { userId },
      include: { sourceCreditBucket: true, creditConsumptions: true },
    });
  const mainEndpoint = "https://seller.example.invalid/mainnet/";
  const name = "Preprod report";
  const schema = { input_data: [] };
  const answers = [
    { input_schema: schema, status: "awaiting_input" },
    { result: "Report delivered", status: "completed" },
  ];
  let stage = 0;
  cleanUps.push(async () => {
    vi.mocked(ssrfSafeFetch).mockReset();
    vi.unstubAllGlobals();
  });
  stubMasumiSyncHttp().emptyPurchaseDiff = true;
  const seller = vi.mocked(ssrfSafeFetch);
  const reply = decisionSellerResponse.bind(null, agent.blockchainIdentifier);
  seller.mockImplementation(async (url, { body }) => {
    const { origin, pathname } = new URL(url);
    const target = origin + pathname;
    if (target === mainEndpoint + "status")
      return Response.json(answers[stage]);
    if (target === endpoint + "status")
      return Response.json({ ...answers[stage], result: name });
    return reply(url, body);
  });
  const calls = (base: string, from = 0) =>
    seller.mock.calls
      .slice(from)
      .filter(([url]) => String(url).startsWith(base))
      .map(([url, init]) => [String(url), init.body]);
  const writes = () =>
    seller.mock.calls
      .filter(([, init]) => init.method === "POST")
      .map(([url]) => new URL(url).pathname);
  const expectedWrites = ["/preprod/start_job", "/preprod/provide_input"];
  const app = new Hono().basePath("/sync");
  for (const mount of [mountJobs, mountEvents, mountTurns]) mount(app);
  const run = async (path: string) => {
    const headers = { authorization: "Bearer test-cron-secret" };
    const response = await app.request("/sync/" + path, { headers });
    expect(response.status).toBe(200);
    expect(await drainWaitUntil()).toEqual([]);
    return response.json();
  };
  const followUp = "Send the owner the completed report.";
  const include = {
    events: { orderBy: { createdAt: "asc" }, include: { input: true } },
    delegationJobs: true,
    purchase: true,
  } as const;
  const hired = async () => {
    const jobs = await pre.job.findMany({ where: { agentId }, include });
    expect(jobs).toHaveLength(1);
    return jobs[0];
  };
  const cursor = (key: string) =>
    prisma.syncMetadata.findUniqueOrThrow({ where: { key } });
  const jobCursor = networkKey("preprod", SOKO_EVENTS_SYNC_KEY);
  const cursors = [jobCursor, jobCursor + ":task"];
  const control = { in: [PREPROD_PAUSE_KEY, PREPROD_GENERATION_KEY] };
  const where = { OR: [{ key: { startsWith: "preprod:" } }, { key: control }] };
  const cursorRows = () =>
    prisma.syncMetadata.findMany({ where, orderBy: { key: "asc" } });
  const oldKeys = (await cursorRows()).map((row) => row.key);
  const key = { in: cursors, notIn: oldKeys };
  const clearCursors = () => prisma.syncMetadata.deleteMany({ where: { key } });
  cleanUps.push(clearCursors);
  const asc = { orderBy: { id: "asc" } } as const;
  const children = { delegations: asc, pendingDecisions: asc, toolCalls: asc };
  const orderBy = { createdAt: "asc" } as const;
  const byBot = { where: { sokoBotId }, orderBy };
  const turns = () =>
    prisma.sokoBotTurn.findMany({ ...byBot, include: children });
  const wakesOf = async () =>
    (await turns()).filter(
      (turn) => turn.source === "EVENT" && turn.id !== origin,
    );
  // An interruption: the pause (a), the member's access (b), the generation (c).
  const atInput = variant === "b2" || variant === "b3";
  const inStart = variant === "a2" || variant === "b1" || variant === "c2";
  const setPause = (cursorId: string) =>
    prisma.syncMetadata.update({
      where: { key: PREPROD_PAUSE_KEY },
      data: { cursorId },
    });
  const interrupt = {
    a: () => setPause("paused"),
    b: () =>
      prisma.user.update({ ...byId(owner), data: { preprodEnabled: false } }),
    c: raisePreprodGeneration,
  }[(variant?.[0] ?? "a") as "a" | "b" | "c"];
  const delegatedWork = () =>
    coreLogEvents()
      .map((event) => event.result)
      .findLast(Boolean);
  const preprodState = async () => ({
    rows: await preprodRows(),
    cursors: await cursorRows(),
    turns: await turns(),
    calls: calls(endpoint),
  });
  let firstCall = 0;
  const mainState = async () => ({
    jobs: await main.job.findMany({ where: { ownerId: mainOwner }, include }),
    turns: await prisma.sokoBotTurn.findMany({
      where: { sokoBotId: mainBot.botId },
      orderBy,
      omit: {
        id: true,
        createdAt: true,
        updatedAt: true,
        deadlineAt: true,
        startedAt: true,
        completedAt: true,
        durationMs: true,
        reconcilerHeartbeatAt: true,
      },
      include: {
        ...children,
        originatedIntent: { select: { id: true } },
        delegations: { ...asc, omit: { updatedAt: true } },
      },
    }),
    funds: await funding(mainOwner),
    cursor: (await cursor(SOKO_EVENTS_SYNC_KEY)).cursorId,
    seller: calls(mainEndpoint, firstCall),
  });
  type Projection = Awaited<ReturnType<typeof mainState>>;
  let lastMain!: Projection;
  const runtime = getSokoBotRuntime();
  const createSession = runtime.createSession.bind(runtime);
  const denied: string[] = [];
  let failure: unknown;
  const agentInput = { inputSchema: schema, inputData: {}, maxCredits: 10 };
  const hire = { agentId, name, followUp, ...agentInput };
  let input: Record<string, unknown> = hire;
  let writer: "hire_agent" | "provide_job_input" = "hire_agent";
  vi.spyOn(runtime, "createSession").mockImplementation(async (start) => {
    const turnId = start.turnId;
    const stored = () => prisma.sokoBotTurn.findUniqueOrThrow(byId(turnId));
    const turn = await stored();
    if (turn.sokoBotId !== sokoBotId) return createSession(start);
    if (variant === "c3" && turn.source === "EVENT") {
      // The generation is raised while this turn's start is still held.
      try {
        await interrupt();
        await run("soko-bot-turns");
        const { status, errorKind } = await stored();
        expect([turn.status, status, errorKind]).toEqual([
          "STARTING",
          "STARTING",
          null,
        ]);
      } catch (error) {
        failure = error;
      }
      return createSession(start);
    }
    const session = await createSession(start);
    const call = { turnId, sessionId: session.sessionId };
    type Tool = typeof writer | "get_job_status";
    const tool = (capability: Tool, args = input) => {
      const command = { capability, input: args, toolCallId: uuidv7() };
      return runtimeTools.executeTool({ ...call, ...command });
    };
    try {
      if (turn.source === "EVENT") {
        for (const cap of ["hire_agent", "provide_job_input"])
          expect(turn.capabilityNames).not.toContain(cap);
        await expect(tool("provide_job_input")).rejects.toThrow(
          "Capability is not granted for this turn",
        );
        denied.push(turnId);
      } else {
        const accepted = { executed: true, status: "ACCEPTED" };
        if (atInput && writer !== "hire_agent") {
          await expect(tool(writer)).rejects.toMatchObject({
            kind: "preprod_access_required",
          });
          return session;
        }
        expect(await tool(writer)).toMatchObject(accepted);
        if (writer !== "hire_agent") return session;
        const job = await hired();
        const jobId = job.id;
        const [event] = job.events;
        expect(job.agentApiBaseUrl).toBe(endpoint);
        expect(await main.job.findUnique(byId(jobId))).toBeNull();
        await createJob("mainnet", {
          id: jobId,
          eventId: event.id,
          eventAt: event.createdAt,
          workspaceId: mainWorkspace,
          ownerId: mainOwner,
          agentApiBaseUrl: mainEndpoint,
          name: "Mainnet report",
          status: "RUNNING",
        });
        await delegate(mainBot.turnId, "mainnet", { jobId });
        lastMain = await mainState();
        const [twin] = lastMain.jobs;
        expect(twin.purchase).toBeNull();
        expect(twin.events).toMatchObject([
          { id: event.id, status: "RUNNING", input: null },
        ]);
        expect(twin.delegationJobs).toMatchObject([{ network: "mainnet" }]);
        const count = seller.mock.calls.length;
        const read = await tool("get_job_status", { jobId });
        const expected = { id: jobId, name, status: "payment_pending" };
        expect(read).toMatchObject(expected);
        expect(seller.mock.calls).toHaveLength(count);
      }
    } catch (error) {
      failure = error;
    }
    return session;
  });
  const hireRoute = { route: "HIRE_AGENT", reason: "Run the Job." } as const;
  const plane = new SokoBotControlPlane(runtime, undefined, {
    classify: async (message) => presetClassificationResult(message, hireRoute),
  });
  // check() after CHAT and Preprod Jobs proves M stayed still; the histories compare M after shared ticks.
  const check = async (afterPreprod = true) => {
    if (failure) throw failure;
    if (afterPreprod) expect(await mainState()).toEqual(lastMain);
    expect(await pre.sokoBotSchedule.count({ where: { workspaceId } })).toBe(0);
  };
  const chat = async (message: string) => {
    const member = { workspaceId, userId: owner, sokoBotId };
    const chatTurn = { source: "CHAT", network: "preprod", message } as const;
    const start = { ...chatTurn, ...member, clientTurnId: uuidv7() };
    const { turnId, reconciliationLeaseToken } = await plane.startTurn(start);
    if (failure) throw failure;
    await plane.reconcileTurn(turnId, undefined, reconciliationLeaseToken!);
    await check();
  };
  const decision = async (toolName: string, targetId: string) => {
    const { pendingDecisions, toolCalls } = (await turns()).at(-1)!;
    const result = { resultingEntityId: targetId };
    const accepted = { toolName, status: "ACCEPTED", ...result };
    expect(pendingDecisions).toMatchObject([accepted]);
    const [{ id }] = pendingDecisions;
    const receiptId = `decision:${id}`;
    const receipt = toolCalls.find((call) => call.toolCallId === receiptId);
    const applied = { status: "COMPLETED", disposition: "APPLIED", targetId };
    expect(receipt).toMatchObject({ ...applied, result });
    return () =>
      runtimeTools.resolveDecision(owner, id, true, true, undefined, preScope);
  };
  await chat("Hire the Agent and send me its report.");
  const initial = await hired();
  const jobId = initial.id;
  expect(initial.delegationJobs).toMatchObject([{ jobId, network: "preprod" }]);
  const delegation = () => row(initial.delegationJobs[0].delegationId);
  expect(await delegation()).toMatchObject({
    network: "preprod",
    preprodGeneration: GENERATION,
    followUp,
    followUpTurnId: null,
    outcome: "accepted",
    lastSeenStatus: null,
  });
  const funds = await funding(owner);
  expect(funds).toMatchObject([
    { amount, sourceCreditBucket: { amount }, creditConsumptions: [] },
  ]);
  const cards = [await decision("hire_agent", jobId)];
  expect(writes()).toEqual(expectedWrites.slice(0, 1));
  const seed = lastMain;
  const [twin] = seed.jobs;
  const { delegationId } = twin.delegationJobs[0];
  const { lastSeenStatus, lastSeenEventId, lastSeenEventAt } =
    seed.turns[0].delegations[0];
  const restore = {
    ...byId(delegationId),
    data: { lastSeenStatus, lastSeenEventId, lastSeenEventAt },
  };
  // Each run names its own Mainnet events by arrival, including the ids hashed into its turns.
  const histories = [];
  for (const mode of variant ? ["open", "absent"] : ["off", "open", "absent"]) {
    if (mode === "absent") {
      flag.on = true;
      await removeP();
      await clearCursors();
      expect(await preprodRows()).toEqual(empty);
    }
    let open = mode === "open";
    flag.on = open;
    firstCall = seller.mock.calls.length;
    expect(await mainState()).toEqual(seed);
    const frozen = mode === "off" ? await preprodState() : undefined;
    const history: Projection[] = [];
    const tick = async (path: string) => {
      await run(path);
      lastMain = await mainState();
      history.push(lastMain);
      if (open) await check(false);
    };
    await tick("soko-bot-events");
    if (open) {
      expect(await delegation()).toMatchObject({
        lastSeenStatus: "INITIATED",
        lastSeenEventId: initial.events[0].id,
      });
      expect(await turns()).toHaveLength(2);
    }
    for (const i of answers.keys()) {
      stage = i;
      await tick("jobs");
      if (open) await run("preprod/jobs");
      const before = open ? await hired() : undefined;
      if (open) await check();
      const count = seller.mock.calls.length;
      const sawEvent = {
        lastSeenStatus: before?.events.at(-1)?.status,
        lastSeenEventId: before?.events.at(-1)?.id,
      };
      if (before && variant && !atInput) {
        const start = sokoBotControlPlane.startTurn.bind(sokoBotControlPlane);
        let attempts = 0;
        // The change commits right before the real start, which then decides.
        vi.spyOn(sokoBotControlPlane, "startTurn").mockImplementation(
          async (args) => {
            if (args.sokoBotId === sokoBotId && ++attempts === 1 && inStart)
              await interrupt();
            return start(args);
          },
        );
        const wakeState = async () =>
          [await delegation(), await turns()] as const;
        const bare = (turn: (typeof unseen)[1][number]) => ({
          ...turn,
          delegations: [],
        });
        const funded = async () => [
          await funding(owner),
          await funding(owner, pre),
        ];
        const replay = async () => {
          for (const path of ["preprod/jobs", "soko-bot-events"])
            await run(path);
          await run("soko-bot-turns");
          return [attempts, ...(await wakeState())];
        };
        if (variant === "a1" || variant === "c1") await interrupt();
        const unseen = await wakeState();
        const jobPage = await cursor(jobCursor);
        const charged = await funded();
        await tick("soko-bot-events");
        const [seen, started] = await wakeState();
        if (variant === "b1" || variant === "c3")
          expect(seen).toMatchObject(sawEvent);
        else expect(seen).toEqual(unseen[0]);
        if (variant === "c3")
          expect(started.at(-1)).toMatchObject({
            source: "EVENT",
            preprodGeneration: GENERATION,
            status: "FAILED",
            errorKind: CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
            pendingDecisions: [],
            toolCalls: [],
          });
        // The refused change is seen on its delegation; no turn row differs.
        else if (variant === "b1")
          expect(started.map(bare)).toEqual(unseen[1].map(bare));
        else expect(started).toEqual(unseen[1]);
        expect(attempts).toBe(inStart || variant === "c3" ? 1 : 0);
        const counted = {
          a2: { deferred: 1 },
          b1: { failed: 1 },
          c2: { failed: 1 },
        }[variant as string];
        expect(delegatedWork()).toMatchObject({
          delegatedWork: { deferred: 0, failed: 0, ...counted },
        });
        if (variant[0] === "a") {
          expect(await cursor(jobCursor)).toEqual(jobPage);
          await setPause("open");
          const [tries] = await replay();
          expect(tries).toBe(variant === "a1" ? 1 : 2);
          expect(await wakesOf()).toMatchObject([
            {
              network: "preprod",
              preprodGeneration: GENERATION,
              status: "COMPLETED",
            },
          ]);
          expect(await delegation()).toMatchObject(sawEvent);
        }
        // Every later tick leaves the change as the first one settled it.
        const settled = [attempts, ...(await wakeState())];
        expect(await replay()).toEqual(settled);
        expect(await funded()).toEqual(charged);
        expect(writes()).toEqual(expectedWrites.slice(0, 1));
        vi.mocked(sokoBotControlPlane.startTurn).mockRestore();
        await check();
        open = false;
        continue;
      }
      await tick("soko-bot-events");
      expect(seller.mock.calls).toHaveLength(count);
      if (!before) continue;
      const statuses = ["INITIATED", "AWAITING_INPUT", "COMPLETED"];
      expect(before.events.map((event) => event.status)).toEqual(
        statuses.slice(0, i + 2),
      );
      const event = before.events[i + 1];
      expect(await hired()).toEqual(before);
      const wakes = await wakesOf();
      expect(wakes).toHaveLength(i + 1);
      const wake = wakes[i];
      expect(wake).toMatchObject({
        network: "preprod",
        preprodGeneration: GENERATION,
        status: "COMPLETED",
        pendingDecisions: [],
        toolCalls: [],
      });
      expect(denied).toEqual(wakes.map((turn) => turn.id));
      expect((await cursor(jobCursor)).cursorId).toBeNull();
      expect(await delegation()).toMatchObject({
        ...sawEvent,
        followUpTurnId: i === 0 ? null : wake.id,
      });
      if (i === 1) {
        expect(event.result).toBe(name);
        expect(wake.userMessage).toContain(`Your plan: "${followUp}"`);
      } else {
        expect(before.events.map((row) => row.input)).toEqual([
          expect.objectContaining({ eventId: initial.events[0].id }),
          null,
        ]);
        writer = "provide_job_input";
        input = { eventId: event.id, jobId, inputData: {} };
        if (atInput) {
          const reservation = () =>
            prisma.sokoBotDelegation.findFirst({
              where: { action: writer, turn: { sokoBotId } },
            });
          const when = variant === "b2" ? "before" : "after its first read";
          atLastAccessDecision({ reservation }, interrupt, when);
        }
        await chat("Provide the requested input for this report.");
        if (atInput) {
          const turn = (await turns()).at(-1)!;
          const [card] = turn.pendingDecisions;
          const receipt = turn.toolCalls.find(
            (call) => call.toolCallId === `decision:${card.id}`,
          );
          expect([
            card.status,
            turn.delegations.map((row) => row.outcome),
            receipt?.status,
            receipt?.disposition,
          ]).toEqual(
            variant === "b2"
              ? ["EXPIRED", ["failed"], "FAILED", "REJECTED"]
              : ["PROCESSING", ["ambiguous"], "PENDING", "UNKNOWN"],
          );
          expect(writes()).toEqual(
            expectedWrites.slice(0, variant === "b2" ? 1 : 2),
          );
          expect((await hired()).events).toEqual(before.events);
          expect(await funding(owner)).toEqual(funds);
          open = false;
          continue;
        }
        const supplied = (await hired()).events;
        expect(supplied.map((row) => row.input)).toEqual([
          initial.events[0].input,
          expect.objectContaining({ eventId: event.id }),
        ]);
        cards.push(await decision(writer, supplied[1].input!.id));
        expect(writes()).toEqual(expectedWrites);
      }
    }
    if (switchOff) flag.on = false;
    const beforeOff = open && switchOff ? await preprodState() : undefined;
    const beforeReplay = open ? await turns() : [];
    await tick("jobs");
    if (open) {
      const response = await run("preprod/jobs");
      if (switchOff)
        expect(response).toEqual({ message: "Sync skipped", reason: "off" });
      await check(false);
    }
    await tick("soko-bot-events");
    if (beforeOff) expect(await preprodState()).toEqual(beforeOff);
    flag.on = mode === "open";
    await tick("soko-bot-turns");
    if (open) {
      const preFunds = await funding(owner, pre);
      const count = seller.mock.calls.length;
      for (const repost of cards)
        await expect(repost()).rejects.toThrow("Pending decision not found");
      expect(await turns()).toEqual(beforeReplay);
      expect(await funding(owner)).toEqual(funds);
      expect(await funding(owner, pre)).toEqual(preFunds);
      expect(seller.mock.calls).toHaveLength(count);
      expect(writes()).toEqual(expectedWrites);
    }
    if (frozen) expect(await preprodState()).toEqual(frozen);
    const aliases = new Map<unknown, string>();
    for (const [i, event] of lastMain.jobs[0].events.slice(1).entries()) {
      const details = { name: twin.name ?? "", from: null, note: null };
      const job = { kind: "JOB", entityId: jobId, delegationId } as const;
      const { id: eventId, status: to, createdAt, updatedAt } = event;
      const change = { ...details, ...job, eventId, to };
      aliases.set(sokoBotEventClientTurnId([change], "mainnet"), `wake-${i}`);
      aliases.set(eventId, `event-${i}`);
      aliases.set(updatedAt.toISOString(), `updated-${i}`);
      aliases.set(createdAt.toISOString(), `arrival-${i}`);
    }
    for (const [i, turn] of lastMain.turns.entries()) {
      const intent = turn.originatedIntent;
      if (intent) aliases.set(intent.id, `intent-${i}`);
      if (turn.eveSessionId) aliases.set(turn.eveSessionId, `session-${i}`);
      if (turn.eveTurnId) aliases.set(turn.eveTurnId, `runtime-turn-${i}`);
    }
    const rename = (_: string, value: unknown) =>
      typeof value === "bigint" ? `${value}n` : (aliases.get(value) ?? value);
    histories.push(JSON.parse(JSON.stringify(history, rename)));
    if (mode === "absent") break;
    // Restore only the Mainnet fixture between independent runs.
    await prisma.sokoBotTurn.deleteMany({
      where: { sokoBotId: mainBot.botId, id: { not: mainBot.turnId } },
    });
    await main.jobEvent.deleteMany({
      where: { jobId, id: { not: twin.events[0].id } },
    });
    await prisma.sokoBotDelegation.update(restore);
  }
  const absent = histories.pop();
  for (const history of histories) expect(history).toEqual(absent);
  const progression = ["RUNNING", "AWAITING_INPUT", "COMPLETED"];
  const events = progression.map((status) => ({ status }));
  expect(absent[4].jobs[0].events).toMatchObject(events);
  expect(absent[4].turns).toHaveLength(3);
  expect(absent[1].seller).toHaveLength(1);
}

describe.runIf(onSplitLayout)("Preprod Job follow-up", () => {
  it.each([
    ["replays the completion wake and refuses both accepted decisions", false],
    [
      "skips Preprod Jobs after completion while Mainnet matches the reference",
      true,
    ],
  ] as const)("%s", (_rule, switchOff) => followPreprodJob(switchOff), 60_000);

  it.each([
    [
      "leaves a Job change unseen while paused and wakes once when reopened",
      "a1",
    ],
    [
      "defers a wake paused right before its start and wakes once when reopened",
      "a2",
    ],
    [
      "starts no turn for an asker without Preprod access and sees the change once",
      "b1",
    ],
    [
      "checks the member's current access before an attended input is sent",
      "b2",
    ],
    ["takes an attended input's last access decision from one moment", "b3"],
    [
      "leaves an older generation's delegation out of every tick after a raise",
      "c1",
    ],
    ["refuses a wake whose generation is raised right before its start", "c2"],
    [
      "ends a turn whose start is held across a generation raise as stale",
      "c3",
    ],
  ] as const)(
    "%s",
    (_rule, variant) => followPreprodJob(false, variant),
    60_000,
  );
});

describe.runIf(onSplitLayout)(
  "Preprod admission and split loader on split layout",
  () => {
    beforeEach(() => {
      flag.on = true;
    });

    it("skips a Job deleted while the page statement waits under pool contention", async () => {
      // The writer commits before the page statement runs: one snapshot
      // without the Job, so no wake.
      const { botId, turnId } = await createBot(owner);
      const parent = await createTask({
        name: "Contended split parent",
        eventId: null,
      });
      await runContendedDeletionCheck(botId, turnId, parent);
    });

    it("admits a Preprod Job wake only while Preprod is open at its generation, once", async () => {
      // The unreadable control is reported once, by the one tick that meets it.
      expectCoreLog("error", "Could not read the Preprod pause and generation");
      const { botId, turnId } = await createBot(owner);
      const preprodJob = await createJob("preprod", { name: "Preprod Job" });
      const preprod = await delegate(turnId, "preprod", {
        jobId: preprodJob.id,
      });
      const before = await row(preprod.id);
      recordStarts();
      const closed: [string, () => Promise<unknown>][] = [
        [
          "off",
          async () => {
            flag.on = false;
            await setControl("open", String(GENERATION));
          },
        ],
        ["paused", () => setControl("paused", String(GENERATION))],
        ["unreadable", () => setControl("open", "not a count")],
      ];
      for (const [state, transition] of closed) {
        await transition();
        const recorded = recordStatements();
        expect(await tick(botId), state).toMatchObject({
          scanned: 0,
          woken: 0,
          failed: 0,
        });
        recorded.restore();
        expect(
          recorded.texts.some(
            (sql) =>
              sql.includes('"preprod"."Job"') ||
              sql.includes('"preprod"."jobEvent"'),
          ),
          state,
        ).toBe(false);
        expect(starts, state).toEqual([]);
        expect(await row(preprod.id), state).toEqual(before);
        flag.on = true;
      }

      await setControl("open", String(GENERATION));
      expect(await tick(botId)).toMatchObject({
        scanned: 1,
        woken: 1,
        failed: 0,
      });
      expect(starts).toEqual([
        expect.objectContaining({
          network: "preprod",
          expectedPreprodGeneration: GENERATION,
          eventBatch: [
            expect.objectContaining({
              entityId: preprodJob.id,
              status: "COMPLETED",
            }),
          ],
        }),
      ]);
      expect(starts[0]?.message).toContain("Preprod Job");
      expect(await row(preprod.id)).toMatchObject({
        lastSeenStatus: "COMPLETED",
        lastSeenEventId: preprodJob.eventId,
      });
      starts = [];
      expect(await tick(botId)).toMatchObject({ woken: 0 });

      // A new generation leaves the old one's work out of every later tick.
      const job = await createJob("preprod", { name: "Older generation" });
      const older = await delegate(turnId, "preprod", { jobId: job.id });
      const olderBefore = await row(older.id);
      await raisePreprodGeneration();
      expect(await tick(botId)).toMatchObject({ scanned: 0, woken: 0 });
      expect(starts).toEqual([]);
      expect(await row(older.id)).toEqual(olderBefore);
    });

    it("leaves a paused Preprod bot's pending and baseline cursors byte-identical, then wakes once from the same status", async () => {
      const { botId, turnId } = await createBot(owner);
      const pendingJob = await createJob("preprod", { name: "Pending" });
      const pending = await delegate(turnId, "preprod", {
        jobId: pendingJob.id,
      });
      // A sibling seen for the first time: an ordinary, non-waking baseline.
      const siblingJob = await createJob("preprod", {
        name: "Sibling",
        status: "RUNNING",
      });
      const sibling = await createFixtureDelegation(
        {
          turnId,
          toolCallId: randomUUID(),
          kind: "JOB",
          action: "delegate",
          network: "preprod",
          preprodGeneration: GENERATION,
          lastSeenStatus: null,
        },
        siblingJob.id,
      );
      await setControl("open", String(GENERATION));
      const rows = async () => [await row(pending.id), await row(sibling.id)];
      const before = await rows();
      // The pause commits after the page read, before admission.
      recordStarts(async (input) => {
        if (input.network === "preprod")
          throw new DetachedNetworkRefusal(CORE_API_ERROR_KINDS.PREPROD_PAUSED);
      });
      for (let index = 0; index < 2; index++)
        expect(await tick(botId)).toMatchObject({ woken: 0, deferred: 1 });
      expect(await rows()).toEqual(before);

      vi.restoreAllMocks();
      vi.spyOn(proactive, "proactiveGate").mockResolvedValue({
        ok: true,
        usedToday: 0,
        limit: 20,
      });
      starts = [];
      recordStarts();
      expect(await tick(botId)).toMatchObject({ woken: 1, failed: 0 });
      expect(starts).toHaveLength(1);
      expect(starts[0]?.message).toContain("is now COMPLETED (was RUNNING)");
      expect(await row(sibling.id)).toMatchObject({
        lastSeenStatus: "RUNNING",
        lastSeenEventId: siblingJob.eventId,
      });
      starts = [];
      expect(await tick(botId)).toMatchObject({ woken: 0 });
    });

    // Astra, #8659: a final refusal for lost access was retried every tick.
    it("sees a Preprod Job change once when its asker lost access, and refuses it no more", async () => {
      const { botId, turnId } = await createBot(owner);
      const job = await createJob("preprod", { name: "Refused for access" });
      const refused = await delegate(turnId, "preprod", { jobId: job.id });
      const siblingJob = await createJob("preprod", { status: "RUNNING" });
      const sibling = await createFixtureDelegation(
        {
          turnId,
          toolCallId: randomUUID(),
          kind: "JOB",
          action: "delegate",
          network: "preprod",
          preprodGeneration: GENERATION,
          lastSeenStatus: null,
        },
        siblingJob.id,
      );
      await setControl("open", String(GENERATION));
      recordStarts(async (input) => {
        if (input.network === "preprod")
          throw new DetachedNetworkRefusal(
            CORE_API_ERROR_KINDS.PREPROD_ACCESS_REQUIRED,
          );
      });
      const perTick: unknown[] = [];
      for (let index = 0; index < 4; index++) perTick.push(await tick(botId));
      expect(perTick).toEqual([
        expect.objectContaining({ woken: 0, failed: 1 }),
        expect.objectContaining({ woken: 0, failed: 0 }),
        expect.objectContaining({ woken: 0, failed: 0 }),
        expect.objectContaining({ woken: 0, failed: 0 }),
      ]);
      expect(starts).toHaveLength(1);
      // The refused change and its sibling's baseline are seen, once.
      expect(await row(refused.id)).toMatchObject({
        lastSeenStatus: "COMPLETED",
        lastSeenEventId: job.eventId,
      });
      expect(await row(sibling.id)).toMatchObject({
        lastSeenStatus: "RUNNING",
        lastSeenEventId: siblingJob.eventId,
      });
    });

    it("leaves a stale Preprod Job change unseen for the next generation to drop", async () => {
      const { botId, turnId } = await createBot(owner);
      const job = await createJob("preprod", { name: "Raised during start" });
      const stale = await delegate(turnId, "preprod", { jobId: job.id });
      const before = await row(stale.id);
      await setControl("open", String(GENERATION));
      recordStarts(async (input) => {
        if (input.network !== "preprod") return;
        await raisePreprodGeneration();
        throw new DetachedNetworkRefusal(
          CORE_API_ERROR_KINDS.SOKO_BOT_NETWORK_STALE,
        );
      });
      expect(await tick(botId)).toMatchObject({ woken: 0, failed: 1 });
      expect(await row(stale.id)).toEqual(before);
    });

    it("counts an admitted Preprod start and drains it when a sibling's cursor vanished meanwhile", async () => {
      const { botId, turnId } = await createBot(owner);
      const pendingJob = await createJob("preprod", { name: "Pending" });
      const pending = await delegate(turnId, "preprod", {
        jobId: pendingJob.id,
      });
      const siblingJob = await createJob("preprod", { status: "RUNNING" });
      const sibling = await createFixtureDelegation(
        {
          turnId,
          toolCallId: randomUUID(),
          kind: "JOB",
          action: "delegate",
          network: "preprod",
          preprodGeneration: GENERATION,
          lastSeenStatus: null,
        },
        siblingJob.id,
      );
      await setControl("open", String(GENERATION));
      // The sibling is deleted after admission commits, before its cursor write.
      recordStarts(() =>
        prisma.sokoBotDelegation.delete({ where: { id: sibling.id } }),
      );
      const recorded = vi
        .mocked(sokoBotControlPlane.startTurn)
        .getMockImplementation();
      vi.mocked(sokoBotControlPlane.startTurn).mockImplementation(
        async (input) => ({
          ...(await recorded!(input)),
          status: "STARTING",
          reconciliationLeaseToken: "lease",
        }),
      );
      const reconcile = vi
        .spyOn(sokoBotControlPlane, "reconcileTurn")
        .mockResolvedValue(undefined as never);
      expectCoreLog("error", "", 0);
      expect(await tick(botId)).toMatchObject({ woken: 1, failed: 0 });
      expect(reconcile).toHaveBeenCalledTimes(1);
      expect(await row(pending.id)).toMatchObject({
        lastSeenStatus: "COMPLETED",
      });
    });

    it.each([0, 1, 200])(
      "starts all 20 waiting Mainnet wakes on a saturated 500-row page behind %i older refused Preprod Job delegations",
      async (preprodCount) => {
        await setControl("open", String(GENERATION));
        const cursor = await prisma.syncMetadata.findUniqueOrThrow({
          where: { key: SOKO_EVENTS_SYNC_KEY },
        });
        await prisma.syncMetadata.update({
          where: { key: SOKO_EVENTS_SYNC_KEY },
          data: { cursorId: null },
        });
        cleanUps.push(() =>
          prisma.syncMetadata.update({
            where: { key: SOKO_EVENTS_SYNC_KEY },
            data: { cursorId: cursor.cursorId },
          }),
        );
        // Older Preprod rows sort first by UUID when created with low prefix.
        workspaceId = randomUUID();
        const preprodUser = await createUser(workspaceId);
        const preprodBot = await createBot(preprodUser, preprodUser);
        const preprodJob = await createJob("preprod", { ownerId: preprodUser });
        await createLinkedFixtureDelegations(
          "preprod",
          Array.from({ length: preprodCount }, (_, index) => ({
            id: `00000000-0000-4000-8000-0000000${String(index + 1).padStart(5, "0")}`,
            turnId: preprodBot.turnId,
            toolCallId: randomUUID(),
            kind: "JOB" as const,
            action: "delegate",
            network: "preprod",
            preprodGeneration: GENERATION,
            lastSeenStatus: "RUNNING",
            jobId: preprodJob.id,
          })),
        );
        const preprodRows = () =>
          prisma.sokoBotDelegation.findMany({
            where: { turnId: preprodBot.turnId, network: "preprod" },
            orderBy: { id: "asc" },
          });
        const before = await preprodRows();

        // Fill the 500-row page with 480 already-seen Mainnet rows + 20 ready Mainnet bots.
        const seenJob = await createJob("mainnet", {
          ownerId: preprodUser,
          status: "RUNNING",
        });
        await createLinkedFixtureDelegations(
          "mainnet",
          Array.from({ length: 480 }, (_, index) => ({
            id: `00000000-0000-4000-8000-0000010${String(index + 1).padStart(5, "0")}`,
            turnId: preprodBot.turnId,
            toolCallId: randomUUID(),
            kind: "JOB" as const,
            action: "delegate",
            network: "mainnet",
            lastSeenStatus: "RUNNING",
            lastSeenEventId: seenJob.eventId,
            jobId: seenJob.id,
          })),
        );
        const mainnetBots = new Set<string>();
        for (let index = 0; index < 20; index++) {
          workspaceId = randomUUID();
          const user = await createUser(workspaceId);
          const bot = await createBot(user, user);
          mainnetBots.add(bot.botId);
          const job = await createJob("mainnet", { ownerId: user });
          await createFixtureDelegation(
            {
              id: `00000000-0000-4000-8000-0000020${String(index + 1).padStart(5, "0")}`,
              turnId: bot.turnId,
              toolCallId: randomUUID(),
              kind: "JOB",
              action: "delegate",
              network: "mainnet",
              lastSeenStatus: "RUNNING",
            },
            job.id,
          );
        }
        // Admitted to the page, the Preprod bot's start is refused each tick.
        recordStarts(async (input) => {
          if (input.network === "preprod")
            throw new DetachedNetworkRefusal(
              CORE_API_ERROR_KINDS.PREPROD_PAUSED,
            );
        });

        const perTick: number[] = [];
        // Astra, #8659: Mainnet's first wake waits on no Preprod statement.
        const recorded = recordStatements();
        let beforeFirstMainnetWake: string[] | undefined;
        let firstWakeMs: number | undefined;
        const tickStarted = performance.now();
        const counting = vi
          .mocked(sokoBotControlPlane.startTurn)
          .getMockImplementation();
        vi.mocked(sokoBotControlPlane.startTurn).mockImplementation(
          async (input) => {
            if (input.network === "mainnet" && !beforeFirstMainnetWake) {
              beforeFirstMainnetWake = [...recorded.texts];
              firstWakeMs = performance.now() - tickStarted;
            }
            return counting!(input);
          },
        );
        for (let index = 0; index < 4; index++) {
          starts = [];
          await tick();
          if (index === 0) recorded.restore();
          perTick.push(
            starts.filter(
              (start) =>
                start.network === "mainnet" &&
                mainnetBots.has(start.sokoBotId ?? ""),
            ).length,
          );
        }
        const recordingPath = process.env.SOKO_BOT_FIRST_WAKE_RECORDING;
        if (recordingPath)
          appendFileSync(
            recordingPath,
            `${JSON.stringify({ preprodCount, statements: beforeFirstMainnetWake?.length, ms: firstWakeMs })}\n`,
          );
        expect(perTick).toEqual([20, 0, 0, 0]);
        expect(beforeFirstMainnetWake).toBeDefined();
        expect(
          beforeFirstMainnetWake?.filter(
            (sql) =>
              sql.includes('"preprodGeneration" =') ||
              sql.includes('"preprod"."Job"'),
          ),
        ).toEqual([]);
        expect(await preprodRows()).toEqual(before);
      },
      120_000,
    );
  },
);
