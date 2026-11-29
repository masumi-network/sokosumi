import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import prisma from "@/lib/db/prisma";
import { createTaskInputIdentity, onlyEventTask } from "./task-policy";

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
