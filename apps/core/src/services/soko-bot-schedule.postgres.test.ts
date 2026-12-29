import { randomUUID } from "node:crypto";
import type { createPrismaClient } from "@sokosumi/database/client";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { testNetworkScope } from "@/test-fixtures/network-scope";

vi.mock("@/lib/ably/publish", () => ({
  publishTaskEventData: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/helpers/task-notifications", () => ({
  notifyTaskStatusEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@vercel/functions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/functions")>()),
  waitUntil: vi.fn(),
}));

describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "true")(
  "schedule receipt transactions",
  () => {
    let db: ReturnType<typeof createPrismaClient>;
    let service: InstanceType<
      typeof import("./soko-bot-runtime.service").SokoBotRuntimeService
    >;
    const userId = randomUUID();
    const workspaceId = randomUUID();
    const botId = randomUUID();
    const sessionId = randomUUID();
    let turnId: string;

    beforeAll(async () => {
      db = (await import("@/lib/db/prisma")).default;
      service = new (
        await import("./soko-bot-runtime.service")
      ).SokoBotRuntimeService();
      await db.user.create({
        data: {
          id: userId,
          name: "Action fixture",
          email: `actions-${userId}@sokosumi.test`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      await db.workspace.create({ data: { id: workspaceId, userId } });
      await db.sokoBot.create({
        data: { id: botId, userId, workspaceId, status: "RUNNING" },
      });
    });
    // Vitest restores spies between tests.
    beforeEach(() => {
      vi.spyOn(service, "authorize").mockImplementation(async () => ({
        provenance: { network: "mainnet" },
        scope: testNetworkScope(),
        toolCallLimit: 64,
        turn: {
          id: turnId,
          actingUserId: userId,
          requestedByUserId: userId,
          workspaceId,
          sokoBotId: botId,
          eveSessionId: sessionId,
          versionId: "v16",
          source: "CHAT",
          chainDepth: 0,
        },
        askedByKind: "OWNER",
        reader: { userId, audience: "OWNER", sharedScope: null },
        classificationConfidence: 1,
        grant: {
          userId,
          workspaceId,
          sokoBotId: botId,
          issuer: "fixture",
          audience: "fixture",
          subject: botId,
          jwtId: randomUUID(),
          sessionId,
          turnId,
          contextSnapshotId: randomUUID(),
          memoryRevisionId: null,
          memoryVersion: 0,
          capabilities: [
            "create_schedule",
            "update_schedule",
            "delete_schedule",
          ],
          issuedAt: 0,
          expiresAt: 9999999999,
        },
      }));
    });
    afterAll(async () => {
      if (!db) return;
      await db.taskSchedule.deleteMany({ where: { workspaceId } });
      await db.task.deleteMany({ where: { workspaceId } });
      await db.user.deleteMany({ where: { id: userId } });
      await db.$disconnect();
    });
    async function fixture() {
      const turn = await db.sokoBotTurn.create({
        data: {
          contextSnapshot: {
            create: {
              generatedAt: new Date(),
              schemaVersion: 1,
              hash: "fixture",
              packet: { trigger: { askedBy: { kind: "OWNER" } } },
              byteSize: 2,
              tokenEstimate: 1,
              counts: {},
              omissions: [],
            },
          },
          network: "mainnet",
          sokoBotId: botId,
          requestedByUserId: userId,
          workspaceId,
          source: "CHAT",
          status: "RUNNING",
          clientTurnId: randomUUID(),
          userMessage: "Add my instruction",
          capabilityNames: [
            "create_schedule",
            "update_schedule",
            "delete_schedule",
          ],
          deadlineAt: new Date(Date.now() + 600_000),
          leaseExpiresAt: new Date(Date.now() + 600_000),
        },
      });
      turnId = turn.id;
    }

    const scheduleInput = {
      name: "Weekly briefing",
      prompt: "Review work",
      timezone: "UTC",
      cronExpression: "0 9 * * 1",
    };
    it("semantic retry commits one schedule and one applied receipt", async () => {
      await fixture();
      const input = {
        sessionId,
        turnId,
        capability: "create_schedule" as const,
        toolCallId: "create",
        input: scheduleInput,
      };
      await service.executeTool(input);
      await service.executeTool({ ...input, toolCallId: "retry" });
      expect(
        await testNetworkScope().networkDb.sokoBotSchedule.count({
          where: { sokoBotId: botId, name: scheduleInput.name },
        }),
      ).toBe(1);
      expect(
        await db.sokoBotToolCall.count({
          where: { turnId, disposition: "APPLIED" },
        }),
      ).toBe(1);
    });
    it("cancellation prevents schedule updates and applied receipts", async () => {
      await fixture();
      const { createSokoBotSchedule } = await import(
        "./soko-bot-schedule.service"
      );
      const schedule = await createSokoBotSchedule({
        network: "mainnet",
        ...scheduleInput,
        userId,
        workspaceId,
      });
      await db.sokoBotTurn.update({
        where: { id: turnId },
        data: { status: "CANCEL_REQUESTED" },
      });
      await expect(
        service.executeTool({
          sessionId,
          turnId,
          capability: "update_schedule",
          toolCallId: "cancelled",
          input: { scheduleId: schedule.id, prompt: "Must not persist" },
        }),
      ).rejects.toThrow("no longer writable");
      expect(
        await testNetworkScope().networkDb.sokoBotSchedule.findUnique({
          where: { id: schedule.id },
        }),
      ).toMatchObject({ prompt: scheduleInput.prompt });
      expect(
        await db.sokoBotToolCall.count({
          where: { turnId, disposition: "APPLIED" },
        }),
      ).toBe(0);
    });
    it("another workspace schedule cannot be changed through its ID", async () => {
      await fixture();
      const other = await db.user.create({
        data: {
          name: "Other",
          emailVerified: true,
          email: `schedule-other-${randomUUID()}@sokosumi.test`,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      try {
        const workspace = await db.workspace.create({
          data: { userId: other.id },
        });
        const bot = await db.sokoBot.create({
          data: { userId: other.id, workspaceId: workspace.id },
        });
        const schedule =
          await testNetworkScope().networkDb.sokoBotSchedule.create({
            data: {
              ...scheduleInput,
              requestedByUserId: other.id,
              workspaceId: workspace.id,
              sokoBotId: bot.id,
              nextRunAt: new Date(),
            },
          });
        await expect(
          service.executeTool({
            sessionId,
            turnId,
            capability: "update_schedule",
            toolCallId: "foreign",
            input: { scheduleId: schedule.id, enabled: false },
          }),
        ).rejects.toThrow("Schedule not found");
        expect(
          await testNetworkScope().networkDb.sokoBotSchedule.findUnique({
            where: { id: schedule.id },
          }),
        ).toMatchObject({ enabled: true });
      } finally {
        await db.user.delete({ where: { id: other.id } });
      }
    });
  },
);
