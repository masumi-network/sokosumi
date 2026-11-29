import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Channel } from "@sokosumi/database";
import { DEFAULT_SOKO_BOT_VERSION_ID } from "@sokosumi/soko-bot";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import prisma from "@/lib/db/prisma";
import { sokoBotRuntimeService } from "../soko-bot-runtime.service";
import { createTaskInputIdentity, onlyEventTask } from "./task-policy";

// A created Task is published over Ably; the test env has no real key.
vi.mock("@/lib/ably/client", async () =>
  (await import("@/test/ably-client")).fakeAblyClientModule(),
);

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres");

describe.skipIf(!enabled)(
  "task-policy event inbox TASK_EVENT filtering",
  () => {
    let userId: string;
    let workspaceId: string;
    let botId: string;

    beforeEach(async () => {
      userId = randomUUID();
      workspaceId = randomUUID();
      await prisma.user.create({
        data: {
          id: userId,
          name: "Task policy test owner",
          email: `${userId}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          workspace: { create: { id: workspaceId } },
        },
      });
      botId = (await prisma.sokoBot.create({ data: { userId, workspaceId } }))
        .id;
    });

    afterEach(async () => {
      await prisma.sokoBot.deleteMany({ where: { id: botId } });
      await prisma.user.deleteMany({ where: { id: userId } });
    });

    async function seedEventTurn(
      rows: Array<{
        purpose: "TASK_EVENT" | "JOB_EVENT";
        entityId: string;
        network: string | null;
      }>,
    ) {
      const turn = await prisma.sokoBotTurn.create({
        data: {
          network: "mainnet",
          sokoBotId: botId,
          requestedByUserId: userId,
          workspaceId,
          source: "EVENT",
          status: "RUNNING",
          clientTurnId: `task-policy:${randomUUID()}`,
          userMessage: "Event wake",
          capabilityNames: [],
          deadlineAt: new Date(Date.now() + 60_000),
        },
        select: { id: true, sokoBotId: true, source: true },
      });
      for (const [index, row] of rows.entries()) {
        await prisma.sokoBotEventInbox.create({
          data: {
            botId,
            turnId: turn.id,
            eventId: `evt-${turn.id}-${index}`,
            entityId: row.entityId,
            purpose: row.purpose,
            network: row.network,
          },
        });
      }
      return turn;
    }

    it("resolves the sole Task on a Task-only wake", async () => {
      const taskId = "task-only-1";
      const turn = await seedEventTurn([
        { purpose: "TASK_EVENT", entityId: taskId, network: null },
      ]);

      await expect(
        prisma.$transaction((tx) => onlyEventTask(tx, turn)),
      ).resolves.toBe(taskId);

      const omitted = await createTaskInputIdentity(prisma, turn, {
        name: "Follow-up",
      });
      const explicit = await createTaskInputIdentity(prisma, turn, {
        name: "Follow-up",
        triggeringTaskId: taskId,
      });
      expect(omitted.singleEventTaskId).toBe(taskId);
      expect(omitted.candidateHashes).toContain(explicit.primaryHash);
      expect(explicit.candidateHashes).toContain(omitted.primaryHash);
    });

    it("ignores JOB_EVENT rows on a mixed Task and Job wake", async () => {
      const taskId = "task-mixed-1";
      const jobId = "job-mixed-1";
      const turn = await seedEventTurn([
        { purpose: "TASK_EVENT", entityId: taskId, network: null },
        { purpose: "JOB_EVENT", entityId: jobId, network: "mainnet" },
      ]);

      await expect(
        prisma.$transaction((tx) => onlyEventTask(tx, turn)),
      ).resolves.toBe(taskId);

      const omitted = await createTaskInputIdentity(prisma, turn, {
        name: "Follow-up",
      });
      const explicit = await createTaskInputIdentity(prisma, turn, {
        name: "Follow-up",
        triggeringTaskId: taskId,
      });
      expect(omitted.singleEventTaskId).toBe(taskId);
      expect(omitted.candidateHashes).toContain(explicit.primaryHash);
      expect(explicit.candidateHashes).toContain(omitted.primaryHash);
    });

    it("returns no Task on a Job-only wake instead of using the Job id", async () => {
      const jobId = "job-only-1";
      const turn = await seedEventTurn([
        { purpose: "JOB_EVENT", entityId: jobId, network: "mainnet" },
      ]);

      await expect(
        prisma.$transaction((tx) => onlyEventTask(tx, turn)),
      ).rejects.toThrow(
        "This event turn has no Task to follow up, so it cannot create one.",
      );

      const identity = await createTaskInputIdentity(prisma, turn, {
        name: "Follow-up",
      });
      expect(identity.singleEventTaskId).toBeNull();
    });
  },
);

/**
 * `create_task` through the real runtime on a Mainnet EVENT turn: what
 * `origin/main` writes and answers, kept in `task-policy.base.json`, and
 * what head does with it. The base was written by this file while
 * `task-policy.ts` was `origin/main`'s:
 * RECORD_TASK_POLICY_BASE=true RUN_DATABASE_INTEGRATION_TESTS=true DATABASE_URL=postgresql://… pnpm --filter core test src/services/soko-bot-runtime/task-policy.postgres.test.ts
 * The ids are fixed so a recorded receipt's digests and operation key hold
 * on any database.
 */
const RECORDING = process.env.RECORD_TASK_POLICY_BASE === "true";
const BASE_PATH = fileURLToPath(
  new URL("./task-policy.base.json", import.meta.url),
);
const FIXED = "0196002a-0024-7007-8001-0000000";
const fixedId = (n: number) => `${FIXED}${String(n).padStart(5, "0")}`;
const OWNER = fixedId(1);
const WORKSPACE = fixedId(2);
const BOT = fixedId(3);

type Wake = "task-only" | "mixed" | "job-only";
interface RecordedReceipt {
  outcome: Outcome;
  toolCall?: Record<string, unknown>;
  claim?: Record<string, unknown> | null;
  task?: { id: string; name: string; status: string };
}
type Outcome =
  | { ok: true; id: string; name: string; status: string }
  | { ok: false; error: string };
interface Base {
  receipts: Record<string, RecordedReceipt>;
  omitted: Record<Wake, Outcome>;
}

/** Each case has its own Task, event and turn: a claim is per Task event. */
const caseIds = (n: number) => ({
  turn: fixedId(100 + n * 10),
  task: fixedId(101 + n * 10),
  event: fixedId(102 + n * 10),
  job: `task-policy-job-${n}`,
});

async function cleanFixture() {
  await prisma.sokoBotTaskActionClaim.deleteMany({
    where: { handlerBotId: BOT },
  });
  await prisma.sokoBotEventInbox.deleteMany({ where: { botId: BOT } });
  await prisma.sokoBotDelegation.deleteMany({
    where: { turn: { sokoBotId: BOT } },
  });
  await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: BOT } });
  await prisma.taskEvent.deleteMany({
    where: { task: { workspaceId: WORKSPACE } },
  });
  await prisma.task.deleteMany({ where: { workspaceId: WORKSPACE } });
  await prisma.sokoBot.deleteMany({ where: { id: BOT } });
  await prisma.workspace.deleteMany({ where: { id: WORKSPACE } });
  await prisma.user.deleteMany({ where: { id: OWNER } });
}

/** A running EVENT turn woken by the Task's latest event, a Job's, or both. */
async function seedWake(n: number, wake: Wake) {
  const ids = caseIds(n);
  await prisma.task.create({
    data: {
      id: ids.task,
      workspaceId: WORKSPACE,
      ownerId: OWNER,
      name: `Woken Task ${n}`,
      status: "COMPLETED",
      assigneeSokoBotId: BOT,
    },
  });
  await prisma.taskEvent.create({
    data: {
      id: ids.event,
      taskId: ids.task,
      status: "COMPLETED",
      channel: Channel.SOKOSUMI,
      userId: OWNER,
    },
  });
  await prisma.sokoBotTurn.create({
    data: {
      network: "mainnet",
      id: ids.turn,
      sokoBotId: BOT,
      workspaceId: WORKSPACE,
      requestedByUserId: OWNER,
      source: "EVENT",
      status: "RUNNING",
      versionId: DEFAULT_SOKO_BOT_VERSION_ID,
      capabilityNames: ["create_task"],
      deadlineAt: new Date(Date.now() + 3_600_000),
      leaseExpiresAt: new Date(Date.now() + 3_600_000),
      clientTurnId: `task-policy:${ids.turn}`,
      userMessage: "Event wake",
      contextSnapshot: {
        create: {
          generatedAt: new Date(),
          schemaVersion: 1,
          hash: ids.turn,
          packet: { trigger: { askedBy: { kind: "OWNER" } } },
          byteSize: 2,
          tokenEstimate: 1,
          counts: {},
          omissions: {},
        },
      },
    },
  });
  if (wake !== "job-only")
    await prisma.sokoBotEventInbox.create({
      data: {
        botId: BOT,
        turnId: ids.turn,
        eventId: ids.event,
        entityId: ids.task,
        purpose: "TASK_EVENT",
        designatedHandlerBotId: BOT,
      },
    });
  if (wake !== "task-only")
    await prisma.sokoBotEventInbox.create({
      data: {
        botId: BOT,
        turnId: ids.turn,
        eventId: `${ids.job}-event`,
        entityId: ids.job,
        purpose: "JOB_EVENT",
        network: "mainnet",
        designatedHandlerBotId: BOT,
      },
    });
  return ids;
}

function createTask(turnId: string, toolCallId: string, input: unknown) {
  return sokoBotRuntimeService.executeTool({
    sessionId: `session-${turnId}`,
    turnId,
    capability: "create_task",
    toolCallId,
    input,
  } as never) as Promise<{ id: string; name: string; status: string }>;
}

async function outcome(
  call: Promise<{ id: string; name: string; status: string }>,
): Promise<Outcome> {
  try {
    const task = await call;
    return { ok: true, id: task.id, name: task.name, status: task.status };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

/** Over the 16 KB audit copy, inside the 20,000 characters the tool takes. */
const LONG = "x".repeat(17_000);
const explicitInput = (n: number, taskId: string, clipped: boolean) => ({
  name: `Follow-up ${n}`,
  description: clipped ? LONG : "Short brief",
  triggeringTaskId: taskId,
  coworkerId: null,
});
/** The same Task request, spelled without the default `coworkerId: null`. */
const respelled = (n: number, taskId: string, clipped: boolean) => {
  const { coworkerId: _default, ...rest } = explicitInput(n, taskId, clipped);
  return rest;
};

const RECEIPT_CASES = (["task-only", "mixed", "job-only"] as const).flatMap(
  (wake, w) =>
    [false, true].map((clipped, c) => ({
      key: `${wake}/${clipped ? "clipped" : "unclipped"}`,
      n: 1 + w * 2 + c,
      wake,
      clipped,
    })),
);
const OMITTED_CASES = (["task-only", "mixed", "job-only"] as const).map(
  (wake, w) => ({ wake, n: 10 + w }),
);
const omittedInput = (n: number) => ({ name: `Omitted follow-up ${n}` });

describe.skipIf(!enabled)(
  "create_task receipts across the TASK_EVENT filter",
  () => {
    beforeAll(async () => {
      await cleanFixture();
      await prisma.user.create({
        data: {
          id: OWNER,
          name: "Task policy replay owner",
          email: `${OWNER}@example.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          workspace: { create: { id: WORKSPACE } },
        },
      });
      await prisma.sokoBot.create({
        data: { id: BOT, userId: OWNER, workspaceId: WORKSPACE },
      });
    });
    afterAll(cleanFixture);

    it.runIf(RECORDING)(
      "records origin/main's receipts and answers",
      async () => {
        const base: Base = { receipts: {}, omitted: {} as Base["omitted"] };
        for (const { key, n, wake, clipped } of RECEIPT_CASES) {
          const ids = await seedWake(n, wake);
          const result = await outcome(
            createTask(
              ids.turn,
              "original",
              explicitInput(n, ids.task, clipped),
            ),
          );
          if (!result.ok) {
            base.receipts[key] = { outcome: result };
            continue;
          }
          const {
            createdAt: _c,
            updatedAt: _u,
            turnId: _t,
            ...toolCall
          } = await prisma.sokoBotToolCall.findUniqueOrThrow({
            where: {
              turnId_toolCallId: { turnId: ids.turn, toolCallId: "original" },
            },
          });
          const claim = await prisma.sokoBotTaskActionClaim.findFirst({
            where: { turnId: ids.turn },
            select: {
              taskId: true,
              triggeringEventId: true,
              actionKind: true,
              handlerBotId: true,
              receiptId: true,
              fencingToken: true,
            },
          });
          base.receipts[key] = {
            outcome: result,
            toolCall: JSON.parse(JSON.stringify(toolCall)),
            claim,
            task: await prisma.task.findUniqueOrThrow({
              where: { id: result.id },
              select: { id: true, name: true, status: true },
            }),
          };
        }
        for (const { wake, n } of OMITTED_CASES) {
          const ids = await seedWake(n, wake);
          const result = await outcome(
            createTask(ids.turn, "omitted", omittedInput(n)),
          );
          base.omitted[wake] = result.ok
            ? { ...result, id: "<new Task>" }
            : result;
        }
        writeFileSync(BASE_PATH, `${JSON.stringify(base, null, 2)}\n`);
      },
    );

    describe.skipIf(RECORDING)("on head", () => {
      const base = (): Base =>
        JSON.parse(readFileSync(BASE_PATH, "utf8")) as Base;

      /** The rows origin/main committed for the call, as it wrote them. */
      async function seedRecorded(turnId: string, recorded: RecordedReceipt) {
        const { task, toolCall, claim } = recorded;
        if (!task || !toolCall) throw new Error("No receipt was recorded");
        await prisma.task.create({
          data: {
            ...task,
            workspaceId: WORKSPACE,
            ownerId: OWNER,
            creatorSokoBotId: BOT,
          } as never,
        });
        await prisma.sokoBotToolCall.create({
          data: { ...toolCall, turnId } as never,
        });
        if (claim)
          await prisma.sokoBotTaskActionClaim.create({
            data: { ...claim, turnId } as never,
          });
      }

      it.each(RECEIPT_CASES.filter(({ wake }) => wake !== "job-only"))(
        "replays the $key receipt origin/main committed, for its own and a fresh call id",
        async ({ key, n, wake, clipped }) => {
          const recorded = base().receipts[key];
          expect(recorded?.outcome.ok).toBe(true);
          const ids = await seedWake(n, wake);
          await seedRecorded(ids.turn, recorded!);
          const taskId = recorded!.task!.id;

          for (const input of [
            explicitInput(n, ids.task, clipped),
            respelled(n, ids.task, clipped),
          ]) {
            await expect(
              createTask(ids.turn, "original", input),
            ).resolves.toMatchObject({ id: taskId });
          }
          for (const [callId, input] of [
            ["retry-exact", explicitInput(n, ids.task, clipped)],
            ["retry-respelled", respelled(n, ids.task, clipped)],
          ] as const) {
            await expect(
              createTask(ids.turn, callId, input),
            ).resolves.toMatchObject({ id: taskId });
            await expect(
              prisma.sokoBotToolCall.findUniqueOrThrow({
                where: {
                  turnId_toolCallId: { turnId: ids.turn, toolCallId: callId },
                },
                select: { disposition: true },
              }),
            ).resolves.toEqual({ disposition: "ALREADY_SATISFIED" });
          }
          await expect(
            prisma.task.count({
              where: { workspaceId: WORKSPACE, name: `Follow-up ${n}` },
            }),
          ).resolves.toBe(1);
        },
      );

      it.each(RECEIPT_CASES.filter(({ wake }) => wake === "job-only"))(
        "refuses the $key explicit call as origin/main did",
        async ({ key, n, wake, clipped }) => {
          const recorded = base().receipts[key];
          expect(recorded?.outcome.ok).toBe(false);
          const ids = await seedWake(n, wake);
          await expect(
            outcome(
              createTask(
                ids.turn,
                "original",
                explicitInput(n, ids.task, clipped),
              ),
            ),
          ).resolves.toEqual(recorded!.outcome);
        },
      );

      it("answers an omitted trigger as origin/main on a Task-only wake, and selects the one Task beside a Job", async () => {
        const recorded = base().omitted;
        const now: Partial<Record<Wake, Outcome>> = {};
        const claimed: Partial<Record<Wake, string | null>> = {};
        for (const { wake, n } of OMITTED_CASES) {
          const ids = await seedWake(n, wake);
          const result = await outcome(
            createTask(ids.turn, "omitted", omittedInput(n)),
          );
          now[wake] = result.ok ? { ...result, id: "<new Task>" } : result;
          claimed[wake] =
            (
              await prisma.sokoBotTaskActionClaim.findFirst({
                where: { turnId: ids.turn },
              })
            )?.taskId ?? null;
          if (wake === "mixed") expect(claimed[wake]).toBe(ids.task);
        }
        expect(now["task-only"]).toEqual(recorded["task-only"]);
        // origin/main asked the model to choose between the Task and the Job.
        expect(recorded.mixed).toMatchObject({ ok: false });
        expect(now.mixed).toEqual({
          ok: true,
          id: "<new Task>",
          name: "Omitted follow-up 11",
          status: "DRAFT",
        });
        // origin/main took the Job's id for a Task id; head finds no Task.
        expect(recorded["job-only"]).toMatchObject({ ok: false });
        expect(now["job-only"]).toEqual({
          ok: false,
          error:
            "This event turn has no Task to follow up, so it cannot create one.",
        });
        expect(claimed["job-only"]).toBeNull();
      });

      it.each([
        { order: "omitted, then explicit", n: 20, explicitFirst: false },
        { order: "explicit, then omitted", n: 21, explicitFirst: true },
      ])(
        "keeps one Task on a mixed wake when a call is retried $order",
        async ({ n, explicitFirst }) => {
          const ids = await seedWake(n, "mixed");
          const omitted = {
            name: `Follow-up ${n}`,
            description: "Short brief",
          };
          const explicit = { ...omitted, triggeringTaskId: ids.task };
          const [first, second] = explicitFirst
            ? [explicit, omitted]
            : [omitted, explicit];
          const made = await createTask(ids.turn, "first", first);
          await expect(
            createTask(ids.turn, "second", second),
          ).resolves.toMatchObject({
            id: made.id,
          });
          await expect(
            prisma.task.count({
              where: { workspaceId: WORKSPACE, name: `Follow-up ${n}` },
            }),
          ).resolves.toBe(1);
        },
      );
    });
  },
);
