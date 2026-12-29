import { randomUUID } from "node:crypto";
import {
  CHAT_DIRECT_MESSAGE_MESSAGE_KEY,
  CHAT_MENTION_MESSAGE_KEY,
} from "@sokosumi/utils";
import { v5 as uuidv5 } from "uuid";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { publishChatRoomMessageRealtimeById } from "@/helpers/chat-room-message-realtime";
import { dispatchNotificationPublish } from "@/helpers/notification-publish";
import { publishNotificationEvent } from "@/lib/ably/publish";
import prisma from "@/lib/db/prisma";
import {
  actionInputHash,
  commitActionReceipt,
} from "@/lib/soko-bot/action-receipts";
import { deliverSokoBotEffect } from "@/services/soko-bot-effect-outbox.service";
import {
  type AuthorizedSokoBotRuntime,
  SokoBotRuntimeService,
} from "@/services/soko-bot-runtime.service";
import { expectCoreLog } from "@/test/core-log";
import { testNetworkScope } from "@/test-fixtures/network-scope";

vi.mock("@/lib/soko-bot/action-receipts", { spy: true });

const pending = vi.hoisted(() => [] as Promise<unknown>[]);

// Exercise actual publication, effects and notification persistence.
vi.mock("@/helpers/chat-room-message-realtime", () => ({
  publishChatRoomMessageRealtimeById: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/ably/publish", () => ({
  publishTaskEventData: vi.fn().mockResolvedValue(undefined),
  publishChatRoomsChanged: vi.fn().mockResolvedValue(undefined),
  publishNotificationEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@vercel/functions", () => ({
  attachDatabasePool: vi.fn(),
  waitUntil: vi.fn((promise: Promise<unknown>) => pending.push(promise)),
}));

const userId = randomUUID(),
  workspaceId = randomUUID(),
  sokoBotId = randomUUID();
const capabilities = [
  "create_table",
  "write_table_rows",
  "update_table_columns",
] as const;
// A created table's link is posted under its own chat or task capability.
const grantedCapabilities = [
  ...capabilities,
  "post_chat",
  "reply_to_task",
] as const;

// The first scheduled attempt can run before its writer's transaction commits.
// Exercise the real retry dispatcher and require publication, never just removal.
async function publishQueuedNotification(id: string) {
  const notification = await prisma.notification.findUniqueOrThrow({
    where: { id },
  });
  if (notification.publishId) {
    expect(notification.publishNextAttemptAt).not.toBeNull();
    expect(
      await dispatchNotificationPublish(
        id,
        new Date(notification.publishNextAttemptAt!.getTime() + 61_000),
      ),
    ).toBe("published");
  }
}

async function drainPending(pending: Promise<unknown>[]) {
  while (pending.length > 0) {
    await Promise.all(pending.splice(0));
  }
}

describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "true")(
  "R2 durable table runtime recovery",
  () => {
    beforeAll(async () => {
      await prisma.user.create({
        data: {
          id: userId,
          name: "Receipt fixture",
          email: `${userId}@fixture.invalid`,
          emailVerified: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
      await prisma.workspace.create({ data: { id: workspaceId, userId } });
      await prisma.sokoBot.create({
        data: { id: sokoBotId, userId, workspaceId },
      });
    });
    afterEach(async () => {
      await drainPending(pending);
      vi.restoreAllMocks();
      vi.clearAllMocks();
    });
    afterAll(async () => {
      await prisma.chatRoom.deleteMany({ where: { createdByUserId: userId } });
      await prisma.task.deleteMany({ where: { workspaceId } });
      await prisma.workspace.delete({ where: { id: workspaceId } });
      await prisma.user.delete({ where: { id: userId } });
      await prisma.$disconnect();
    });
    async function setup() {
      const turn = await prisma.sokoBotTurn.create({
        data: {
          network: "mainnet",
          requestedByUserId: userId,
          workspaceId,
          sokoBotId,
          source: "CHAT",
          status: "RUNNING",
          leaseExpiresAt: new Date(Date.now() + 600000),
          clientTurnId: randomUUID(),
          userMessage: "Research",
          capabilityNames: [...grantedCapabilities],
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
          deadlineAt: new Date(Date.now() + 600000),
          eveSessionId: randomUUID(),
        },
      });
      const authorized: AuthorizedSokoBotRuntime = {
        provenance: { network: "mainnet" },
        scope: testNetworkScope(),
        toolCallLimit: 64,
        turn: { ...turn, actingUserId: userId },
        classificationConfidence: 1,
        reader: { userId, audience: undefined, sharedScope: null },
        grant: {
          userId,
          workspaceId,
          sokoBotId,
          issuer: "test",
          audience: "test",
          subject: sokoBotId,
          jwtId: randomUUID(),
          sessionId: turn.eveSessionId!,
          turnId: turn.id,
          contextSnapshotId: randomUUID(),
          memoryRevisionId: null,
          memoryVersion: 0,
          capabilities: [...grantedCapabilities],
          issuedAt: 0,
          expiresAt: 9999999999,
        },
      };
      const runtime = new SokoBotRuntimeService();
      const authorize = vi
        .spyOn(runtime, "authorize")
        .mockResolvedValue(authorized);
      const request = {
        turnId: turn.id,
        sessionId: turn.eveSessionId!,
        toolCallId: randomUUID(),
      };
      return { runtime, authorize, authorized, request, turn };
    }
    const createdSchema = z.object({
      table: z.object({
        id: z.uuid(),
        columns: z.array(z.object({ id: z.uuid() })),
      }),
      url: z.string(),
    });
    function createInput() {
      return {
        key: randomUUID(),
        title: "Recovery",
        columns: [{ id: randomUUID(), name: "Company", type: "text" }],
      };
    }
    it.each(capabilities)(
      "recovers %s after receipt failure without duplicate changes",
      async (capability) => {
        const { runtime, authorize, request } = await setup();
        const initial = createdSchema.parse(
          await runtime.executeTool({
            ...request,
            toolCallId: randomUUID(),
            capability: "create_table",
            input: createInput(),
          }),
        );
        const input =
          capability === "create_table"
            ? createInput()
            : capability === "write_table_rows"
              ? {
                  tableId: initial.table.id,
                  key: randomUUID(),
                  insert: [
                    { values: { [initial.table.columns[0].id]: "Acme" } },
                  ],
                }
              : {
                  tableId: initial.table.id,
                  key: randomUUID(),
                  version: 1,
                  columns: [
                    {
                      id: initial.table.columns[0].id,
                      name: "Renamed",
                      type: "text",
                    },
                  ],
                };
        const call = { ...request, capability, input };
        const counts = async () => [
          await prisma.dataTable.count({ where: { workspaceId } }),
          await prisma.tableRow.count({ where: { tableId: initial.table.id } }),
          await prisma.tableChange.count({
            where: { tableId: initial.table.id },
          }),
        ];
        const before = await counts();
        vi.mocked(commitActionReceipt).mockRejectedValueOnce(
          new Error("receipt interrupted"),
        );
        await expect(runtime.executeTool(call)).rejects.toThrow(
          "receipt interrupted",
        );
        // The change and its receipt commit together or not at all.
        expect(await counts()).toEqual(before);
        const where = {
          turnId_toolCallId: {
            turnId: request.turnId,
            toolCallId: request.toolCallId,
          },
        };
        expect(
          (await prisma.sokoBotToolCall.findUniqueOrThrow({ where })).status,
        ).toBe("FAILED");
        await expect(
          runtime.executeTool({
            ...call,
            input: { ...input, key: randomUUID() },
          }),
        ).rejects.toThrow("different input");
        await expect(
          runtime.executeTool({ ...call, capability: "read_table" }),
        ).rejects.toThrow("different input");
        authorize.mockRejectedValueOnce(new Error("grant revoked"));
        await expect(runtime.executeTool(call)).rejects.toThrow(
          "grant revoked",
        );
        const result = await runtime.executeTool(call);
        const applied = await counts();
        expect(applied).not.toEqual(before);
        expect(await runtime.executeTool(call)).toEqual(result);
        expect(await counts()).toEqual(applied);
        expect(
          (await prisma.sokoBotToolCall.findUniqueOrThrow({ where })).status,
        ).toBe("COMPLETED");
        if (capability === "create_table") {
          const recovered = createdSchema.parse(result);
          expect(recovered.url).toBe(`/tables/${recovered.table.id}`);
          expect(
            await prisma.dataTable.findUnique({
              where: { id: recovered.table.id },
            }),
          ).not.toBeNull();
        } else if (capability === "write_table_rows") {
          const recovered = z
            .object({
              batchId: z.uuid(),
              rows: z.array(z.object({ id: z.uuid() })),
            })
            .parse(result);
          expect(
            await prisma.tableRow.findUnique({
              where: { id: recovered.rows[0].id },
            }),
          ).not.toBeNull();
          expect(recovered.rows).toHaveLength(1);
        } else {
          expect(result).toMatchObject({
            id: initial.table.id,
            version: 2,
            columns: [expect.objectContaining({ name: "Renamed" })],
          });
        }
      },
    );
    it.each([false, true])(
      "recovers publication failure (already published: %s)",
      async (published) => {
        const { runtime, request, turn } = await setup();
        const room = await prisma.chatRoom.create({
          data: {
            name: "Recovery",
            kind: "direct",
            createdByUserId: userId,
            directKey: randomUUID(),
          },
        });
        const message = await prisma.chatRoomMessage.create({
          data: { roomId: room.id, content: "Research", senderUserId: userId },
        });
        const mention = await prisma.chatRoomMention.create({
          data: { messageId: message.id, sokoBotId },
        });
        await prisma.sokoBotTurn.update({
          where: { id: turn.id },
          data: { chatMentionId: mention.id },
        });
        await prisma.chatRoomSokoBotMember.create({
          data: { roomId: room.id, sokoBotId },
        });
        const originalPost = runtime["postChat"].bind(runtime);
        let first = true;
        vi.spyOn(runtime, "postChat").mockImplementation(async (...args) => {
          if (first && !published) {
            first = false;
            throw Error("publication interrupted");
          }
          const result = await originalPost(...args);
          if (first) {
            first = false;
            throw Error("publication interrupted");
          }
          return result;
        });
        const call = {
          ...request,
          capability: "create_table" as const,
          input: createInput(),
        };
        const count = await prisma.dataTable.count({ where: { workspaceId } });
        await expect(runtime.executeTool(call)).rejects.toThrow(
          "publication interrupted",
        );
        expect(await prisma.dataTable.count({ where: { workspaceId } })).toBe(
          count,
        );
        expect(
          await prisma.chatRoomMessage.count({
            where: { roomId: room.id, senderSokoBotId: sokoBotId },
          }),
        ).toBe(0);
        const result = createdSchema.parse(await runtime.executeTool(call));
        expect(await prisma.dataTable.count({ where: { workspaceId } })).toBe(
          count + 1,
        );
        const links = await prisma.chatRoomMessage.findMany({
          where: { roomId: room.id, senderSokoBotId: sokoBotId },
        });
        expect(links).toHaveLength(1);
        expect(await queuedLink(links[0].id)).toContain(result.url);
        expect(
          await prisma.dataTable.findUnique({ where: { id: result.table.id } }),
        ).not.toBeNull();
      },
    );
    // A link is unreadable in the room until its queued effect is delivered.
    async function linkEffect(messageId: string) {
      return prisma.sokoBotEffectOutbox.findFirstOrThrow({
        where: { receipt: { effectEventId: messageId } },
      });
    }
    async function queuedLink(messageId: string) {
      return z
        .object({ content: z.string() })
        .parse((await linkEffect(messageId)).payload).content;
    }
    async function chatDestination(turnId: string, roomId?: string) {
      const room = roomId
        ? { id: roomId }
        : await prisma.chatRoom.create({
            data: {
              name: "Publication",
              kind: "direct",
              createdByUserId: userId,
              directKey: randomUUID(),
            },
          });
      if (!roomId)
        await prisma.chatRoomSokoBotMember.create({
          data: { roomId: room.id, sokoBotId },
        });
      const message = await prisma.chatRoomMessage.create({
        data: { roomId: room.id, content: "Research", senderUserId: userId },
      });
      const mention = await prisma.chatRoomMention.create({
        data: { messageId: message.id, sokoBotId },
      });
      await prisma.sokoBotTurn.update({
        where: { id: turnId },
        data: { chatMentionId: mention.id },
      });
      return room.id;
    }
    async function taskDestination() {
      return (
        await prisma.task.create({
          data: {
            ownerId: userId,
            creatorUserId: userId,
            workspaceId,
            name: "Publication",
            status: "RUNNING",
            assigneeSokoBotId: sokoBotId,
          },
        })
      ).id;
    }
    async function reply(
      { runtime, authorized }: Awaited<ReturnType<typeof setup>>,
      taskId: string,
      comment: string,
    ) {
      const toolCallId = randomUUID();
      await prisma.sokoBotToolCall.create({
        data: {
          turnId: authorized.turn.id,
          toolCallId,
          capability: "reply_to_task",
          inputHash: toolCallId,
        },
      });
      return runtime["replyToTask"](
        authorized,
        { taskId, comment },
        toolCallId,
      );
    }
    it("publishes a table link past the comment budget, once per table", async () => {
      const fixture = await setup();
      const taskId = await taskDestination();
      for (let i = 0; i < 3; i++) await reply(fixture, taskId, `Ordinary ${i}`);
      const call = {
        ...fixture.request,
        capability: "create_table" as const,
        input: { ...createInput(), taskId },
      };
      const result = createdSchema.parse(
        await fixture.runtime.executeTool(call),
      );
      await expect(
        reply(fixture, taskId, `[Open table](${result.url})`),
      ).rejects.toThrow("already commented");
      expect(
        createdSchema.parse(
          await fixture.runtime.executeTool({
            ...call,
            toolCallId: randomUUID(),
          }),
        ),
      ).toEqual(result);
      expect(
        await prisma.taskEvent.count({
          where: { taskId, comment: `[Open table](${result.url})` },
        }),
      ).toBe(1);
      await prisma.task.update({
        where: { id: taskId },
        data: { assigneeSokoBotId: null },
      });
      await expect(
        fixture.runtime.executeTool({ ...call, toolCallId: randomUUID() }),
      ).rejects.toThrow("not assigned");
    });
    // Known bug: `replyToTask` recognizes only the former `/drive/tables/` link,
    // so a table link uses up one of the three daily comments.
    it.fails("a table link does not use up the comment budget", async () => {
      const fixture = await setup();
      const taskId = await taskDestination();
      await fixture.runtime.executeTool({
        ...fixture.request,
        capability: "create_table",
        input: { ...createInput(), taskId },
      });
      for (let i = 0; i < 3; i++) await reply(fixture, taskId, `Ordinary ${i}`);
    });
    it("counts noncanonical text even with a deterministic publication ID", async () => {
      const fixture = await setup();
      const taskId = await taskDestination();
      const tableId = randomUUID();
      await prisma.taskEvent.create({
        data: {
          id: uuidv5(`table-created:task:${taskId}:${sokoBotId}`, tableId),
          taskId,
          sokoBotId,
          channel: "SOKOSUMI",
          comment: `[Open table](/tables/${tableId})\n`,
        },
      });
      for (let i = 0; i < 2; i++) await reply(fixture, taskId, `Ordinary ${i}`);
      await expect(
        reply(fixture, taskId, "Fourth ordinary reply"),
      ).rejects.toThrow("already commented 3 times");
    });
    it.each([
      { destination: "chat", separateTurns: false },
      { destination: "task", separateTurns: false },
      { destination: "chat", separateTurns: true },
      { destination: "task", separateTurns: true },
    ])(
      "R3: concurrent distinct calls publish one $destination reference (separate turns: $separateTurns)",
      async ({ destination, separateTurns }) => {
        const { runtime, request, turn, authorized } = await setup();
        const other = separateTurns
          ? await setup()
          : { runtime: new SokoBotRuntimeService(), request, turn };
        const otherRuntime = other.runtime;
        if (!separateTurns)
          vi.spyOn(otherRuntime, "authorize").mockResolvedValue(authorized);
        const destinationId =
          destination === "chat"
            ? await chatDestination(turn.id)
            : await taskDestination();
        if (destination === "chat" && separateTurns)
          await chatDestination(other.turn.id, destinationId);
        const input = {
          ...createInput(),
          ...(destination === "task" && { taskId: destinationId }),
        };
        const before = await prisma.dataTable.count({ where: { workspaceId } });
        const attempts = await Promise.allSettled(
          [runtime, otherRuntime].map((service, index) =>
            service.executeTool({
              ...(index ? other.request : request),
              toolCallId: `concurrent-${index}`,
              capability: "create_table",
              input,
            }),
          ),
        );
        const results = attempts.flatMap((attempt) =>
          attempt.status === "fulfilled" ? [attempt.value] : [],
        );
        // One turn runs an operation once at a time; its twin may be refused.
        for (const attempt of attempts) {
          if (attempt.status === "rejected") {
            expect(separateTurns).toBe(false);
            expect(String(attempt.reason)).toContain("already executing");
          }
        }
        expect(results.length).toBeGreaterThan(0);
        for (const result of results) expect(result).toEqual(results[0]);
        expect(await prisma.dataTable.count({ where: { workspaceId } })).toBe(
          before + 1,
        );
        const result = createdSchema.parse(results[0]);
        if (destination === "chat") {
          const links = await prisma.chatRoomMessage.findMany({
            where: { roomId: destinationId, senderSokoBotId: sokoBotId },
          });
          expect(links).toHaveLength(1);
          expect(await queuedLink(links[0].id)).toContain(result.url);
        } else {
          const links = await prisma.taskEvent.findMany({
            where: { taskId: destinationId, sokoBotId },
          });
          expect(links).toHaveLength(1);
          expect(links[0].comment).toContain(result.url);
          expect(
            await prisma.sokoBotDelegation.count({
              where: { taskId: destinationId },
            }),
            // Each turn records its own work on the task.
          ).toBe(separateTurns ? 2 : 1);
        }
        expect(
          await runtime.executeTool({
            ...request,
            toolCallId: "concurrent-0",
            capability: "create_table",
            input,
          }),
        ).toEqual(results[0]);
        const count =
          destination === "chat"
            ? await prisma.chatRoomMessage.count({
                where: { roomId: destinationId, senderSokoBotId: sokoBotId },
              })
            : await prisma.taskEvent.count({
                where: { taskId: destinationId, sokoBotId },
              });
        expect(count).toBe(1);
      },
    );
    it.each([false, true])(
      "R3: task publication recovers before/after persistence (committed: %s)",
      async (committed) => {
        const { runtime, request } = await setup();
        const taskId = await taskDestination();
        const original = runtime["replyToTask"].bind(runtime);
        let first = true;
        vi.spyOn(runtime, "replyToTask").mockImplementation(async (...args) => {
          if (first && !committed) {
            first = false;
            throw Error("publication interrupted");
          }
          const result = await original(...args);
          if (first) {
            first = false;
            throw Error("publication interrupted");
          }
          return result;
        });
        const call = {
          ...request,
          capability: "create_table" as const,
          input: { ...createInput(), taskId },
        };
        await expect(runtime.executeTool(call)).rejects.toThrow(
          "publication interrupted",
        );
        const recovered = await runtime.executeTool({
          ...call,
          toolCallId: randomUUID(),
        });
        expect(await runtime.executeTool(call)).toEqual(recovered);
        const result = createdSchema.parse(recovered);
        const events = await prisma.taskEvent.findMany({
          where: { taskId, sokoBotId },
        });
        expect(events).toHaveLength(1);
        expect(events[0].comment).toContain(result.url);
        expect(
          await prisma.sokoBotDelegation.count({ where: { taskId } }),
        ).toBe(1);
      },
    );
    it("R3: chat publication is isolated by table and destination, with fresh membership checks", async () => {
      const first = await setup(),
        second = await setup();
      const a = await chatDestination(first.turn.id),
        b = await chatDestination(second.turn.id);
      const input = createInput();
      const call = {
        ...first.request,
        capability: "create_table" as const,
        input,
      };
      const result = await first.runtime.executeTool(call);
      expect(
        await second.runtime.executeTool({
          ...second.request,
          capability: "create_table",
          input,
        }),
      ).toEqual(result);
      await first.runtime.executeTool({
        ...call,
        toolCallId: randomUUID(),
        input: createInput(),
      });
      const aLinks = await prisma.chatRoomMessage.findMany({
        where: { roomId: a, senderSokoBotId: sokoBotId },
      });
      const bLinks = await prisma.chatRoomMessage.findMany({
        where: { roomId: b, senderSokoBotId: sokoBotId },
      });
      expect(aLinks).toHaveLength(2);
      expect(bLinks).toHaveLength(1);
      expect(new Set([...aLinks, ...bLinks].map((link) => link.id)).size).toBe(
        3,
      );
      const bLink = await queuedLink(bLinks[0].id);
      expect(
        (await Promise.all(aLinks.map((link) => queuedLink(link.id)))).filter(
          (link) => link === bLink,
        ),
      ).toHaveLength(1);
      await prisma.chatRoomSokoBotMember.deleteMany({
        where: { roomId: a, sokoBotId },
      });
      expect(await first.runtime.executeTool(call)).toEqual(result);
      await expect(
        first.runtime.executeTool({
          ...call,
          toolCallId: randomUUID(),
          input: createInput(),
        }),
      ).rejects.toThrow("not a member");
      expect(
        await prisma.chatRoomMessage.count({
          where: { roomId: a, senderSokoBotId: sokoBotId },
        }),
      ).toBe(2);
    });
    it("R3: task publication cannot cross changed task authority or replay a terminal task", async () => {
      const { runtime, request } = await setup();
      const a = await taskDestination(),
        b = await taskDestination();
      const input = { ...createInput(), taskId: a };
      const call = { ...request, capability: "create_table" as const, input };
      await runtime.executeTool(call);
      await expect(
        runtime.executeTool({
          ...call,
          toolCallId: randomUUID(),
          input: { ...input, taskId: b },
        }),
      ).rejects.toThrow("Retry key");
      expect(await prisma.taskEvent.count({ where: { taskId: b } })).toBe(0);
      await runtime.executeTool({
        ...call,
        toolCallId: randomUUID(),
        input: { ...createInput(), taskId: b },
      });
      const links = await prisma.taskEvent.findMany({
        where: { taskId: { in: [a, b] } },
      });
      expect(links).toHaveLength(2);
      expect(links[0].id).not.toBe(links[1].id);
      await prisma.task.update({
        where: { id: a },
        data: { status: "COMPLETED" },
      });
      await expect(runtime.executeTool(call)).rejects.toThrow("not assigned");
      expect(await prisma.taskEvent.count({ where: { taskId: a } })).toBe(1);
    });
    it.each([
      { title: "Recovery", messageKey: CHAT_DIRECT_MESSAGE_MESSAGE_KEY },
      { title: "Recovery @all now", messageKey: CHAT_MENTION_MESSAGE_KEY },
    ])(
      "R4: an interrupted link delivery for $title recovers with one message and one notification",
      async ({ title, messageKey }) => {
        const { runtime, request, turn } = await setup();
        const roomId = await chatDestination(turn.id);
        await prisma.chatRoomUserMember.create({ data: { roomId, userId } });
        const call = {
          ...request,
          capability: "create_table" as const,
          input: { ...createInput(), title },
        };
        const result = createdSchema.parse(await runtime.executeTool(call));
        const link = await prisma.chatRoomMessage.findFirstOrThrow({
          where: { roomId, senderSokoBotId: sokoBotId },
        });
        expect(link).toMatchObject({
          content: "",
          deletedAt: expect.any(Date),
        });
        const effect = await linkEffect(link.id);

        expectCoreLog("error", "A committed Soko Bot effect was not published");
        vi.mocked(publishChatRoomMessageRealtimeById).mockRejectedValueOnce(
          new Error("execution interrupted after message commit"),
        );
        expect(await deliverSokoBotEffect(effect.id)).toBe(false);
        await drainPending(pending);
        expect(
          await prisma.notification.count({ where: { eventId: link.id } }),
        ).toBe(0);
        await prisma.sokoBotEffectOutbox.update({
          where: { id: effect.id },
          data: { nextAttemptAt: new Date(0) },
        });
        expect(await deliverSokoBotEffect(effect.id)).toBe(true);
        await drainPending(pending);

        const [notification, ...others] = await prisma.notification.findMany({
          where: { eventId: link.id },
        });
        expect(others).toEqual([]);
        expect(notification).toMatchObject({ userId, messageKey });
        await publishQueuedNotification(notification.id);
        expect(publishNotificationEvent).toHaveBeenCalledTimes(1);
        const readAt = new Date();
        await prisma.notification.update({
          where: { id: notification.id },
          data: { isRead: true, readAt },
        });

        // Replays must preserve read state and never send a second banner.
        await Promise.all([
          runtime.executeTool(call),
          runtime.executeTool(call),
          deliverSokoBotEffect(effect.id),
        ]);
        await drainPending(pending);
        expect(
          await prisma.notification.findMany({ where: { eventId: link.id } }),
        ).toEqual([
          expect.objectContaining({
            id: notification.id,
            isRead: true,
            readAt,
            publishId: null,
          }),
        ]);
        expect(publishNotificationEvent).toHaveBeenCalledTimes(1);
        const links = await prisma.chatRoomMessage.findMany({
          where: { roomId, senderSokoBotId: sokoBotId },
        });
        expect(links).toHaveLength(1);
        expect(links[0]).toMatchObject({ id: link.id, deletedAt: null });
        expect(links[0].content).toContain(result.url);
      },
    );
    it("never replays a failed non-table side effect", async () => {
      const { runtime, request } = await setup();
      const input = { roomId: randomUUID(), content: "Do not send twice" };
      await prisma.sokoBotToolCall.create({
        data: {
          turnId: request.turnId,
          toolCallId: request.toolCallId,
          capability: "post_chat",
          inputHash: actionInputHash(input),
          status: "FAILED",
        },
      });
      const post = vi.spyOn(runtime, "postChat");
      await expect(
        runtime.executeTool({ ...request, capability: "post_chat", input }),
      ).rejects.toThrow("previously failed");
      expect(post).not.toHaveBeenCalled();
    });
    it("does not steal a currently executing table receipt", async () => {
      const { runtime, request } = await setup();
      const input = createInput();
      await prisma.sokoBotToolCall.create({
        data: {
          turnId: request.turnId,
          toolCallId: request.toolCallId,
          capability: "create_table",
          inputHash: actionInputHash(input),
          status: "PENDING",
        },
      });
      const before = await prisma.dataTable.count({ where: { workspaceId } });
      await expect(
        runtime.executeTool({ ...request, capability: "create_table", input }),
      ).rejects.toThrow("already executing");
      expect(await prisma.dataTable.count({ where: { workspaceId } })).toBe(
        before,
      );
    });
  },
);
