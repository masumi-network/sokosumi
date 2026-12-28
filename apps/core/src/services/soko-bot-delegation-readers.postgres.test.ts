import { randomUUID } from "node:crypto";
import { Client } from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  readDelegationReservation,
  withDelegationJobIds,
} from "@/helpers/soko-bot-delegation-job";
import { sokoBotTurnReader } from "@/helpers/task-visibility";
import prisma from "@/lib/db/prisma";
import { buildSokoBotReaderJobVisibilitySql } from "@/lib/soko-bot/job-visibility";
import { sokoBotWriteScopeRefusal } from "@/lib/soko-bot/write-scope";
import { sokoBotControlPlane } from "@/services/soko-bot-control-plane.service";
import { loadLabScenarioTurn } from "@/services/soko-bot-lab-scenario.service";
import { repeatedPollRefusal } from "@/services/soko-bot-runtime/delegated-poll";
import { networkStatementInspector } from "@/test/network-statement-invariants";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";
import {
  decisionOrganization,
  seedDecisionJob,
} from "@/test-fixtures/decision-job";
import { delegation, link, net } from "@/test-fixtures/delegation-job";
import { checkDelegationReader } from "@/test-fixtures/delegation-job-reader";
import { readSplitDelegationPage } from "./soko-bot-events-sync.service";
import { saveChatAttachment } from "./soko-bot-runtime/drive-writes";
import type { RuntimeOperations } from "./soko-bot-runtime/operations";
import { purgeSokoBotSchedules } from "./soko-bot-schedule.service";
import { sokoBotUsageTotals } from "./soko-bot-usage.service";

vi.mock("@vercel/blob", async (original) => ({
  ...(await original<typeof import("@vercel/blob")>()),
  head: async () => ({ size: 12, contentType: "text/plain" }),
}));

vi.hoisted(() => {
  if (process.env.DATABASE_SCHEMA_PREPROD === "preprod")
    vi.stubEnv("NETWORK_PREPROD_ENABLED", "true");
});

const inspect = networkStatementInspector();

describe.runIf(process.env.RUN_DATABASE_INTEGRATION_TESTS === "true")(
  "delegated Job readers",
  () => {
    let db: Client;
    let world: Awaited<ReturnType<typeof seedDecisionJob>>;
    beforeAll(async () => {
      db = new Client({ connectionString: process.env.DATABASE_URL });
      await db.connect();
    });
    beforeEach(async () => {
      world = await seedDecisionJob(db);
      return () => world.cleanup();
    });
    afterAll(async () => {
      vi.unstubAllEnvs();
      await db?.end();
      await prisma.$disconnect();
    });

    it("includes Preprod delegations only when Preprod is on and the viewer has workspace access", async () => {
      const { ids } = world;
      const mainJob = await world.scope.networkDb.job.create({
        data: {
          agentId: ids.agent,
          agentJobId: "other",
          jobType: "FREE",
          workspaceId: ids.workspace,
          ownerId: ids.user,
        },
      });
      await db.query(
        `INSERT INTO ${link("mainnet")} ("delegationId", network, "jobId") VALUES ($1,'mainnet',$2)`,
        [ids.mainnet, mainJob.id],
      );
      if (onSplitLayout)
        await db.query(
          `INSERT INTO ${link("preprod")} ("delegationId", network, "jobId") VALUES ($1,'preprod',$2)`,
          [ids.preprod, ids.job],
        );
      const deniedExpected = new Map<string, string | null>([
        [ids.untagged, null],
        [ids.mainnet, mainJob.id],
      ]);
      const entitledExpected = onSplitLayout
        ? new Map<string, string | null>([
            [ids.untagged, null],
            [ids.preprod, ids.job],
            [ids.mainnet, mainJob.id],
          ])
        : deniedExpected;
      function check(
        rows: { id: string; jobId: string | null }[],
        expected: Map<string, string | null>,
      ) {
        expect(new Map(rows.map((row) => [row.id, row.jobId]))).toEqual(
          expected,
        );
        for (const row of rows) {
          const keys = Object.keys(row);
          expect(keys.indexOf("taskId")).toBeGreaterThanOrEqual(0);
          expect(keys.indexOf("jobId")).toBe(keys.indexOf("taskId") + 1);
        }
        expect(rows.every((row) => !("jobLink" in row))).toBe(true);
      }
      // Without Preprod access, Preprod delegations are omitted while Mainnet rows stay unchanged.
      check(
        (await sokoBotControlPlane.listTurns(ids.user, ids.workspace)).turns[0]
          .delegations,
        deniedExpected,
      );
      check(
        (await sokoBotControlPlane.getTurn(ids.user, ids.turn)).delegations,
        deniedExpected,
      );
      check(
        (await sokoBotControlPlane.getForAdmin(ids.bot)).turns[0].delegations,
        deniedExpected,
      );
      check((await loadLabScenarioTurn(ids.turn)).delegations, deniedExpected);
      // With Preprod access on an active Preprod deployment, Preprod delegations and their linked Job IDs are present.
      await prisma.user.update({
        where: { id: ids.user },
        data: { preprodEnabled: true, role: "admin" },
      });
      check(
        (await sokoBotControlPlane.listTurns(ids.user, ids.workspace)).turns[0]
          .delegations,
        entitledExpected,
      );
      check(
        (await sokoBotControlPlane.getTurn(ids.user, ids.turn)).delegations,
        entitledExpected,
      );
      check(
        (
          await sokoBotControlPlane.getForAdmin(ids.bot, {
            userId: ids.user,
          })
        ).turns[0].delegations,
        entitledExpected,
      );
      check((await loadLabScenarioTurn(ids.turn)).delegations, deniedExpected);
      const argv = process.argv;
      const out = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        process.argv = [...argv.slice(0, 2), ids.turn];
        await import("../../scripts/soko-bot-trace.mjs");
        const lines = out.mock.calls
          .map((args) => args.join(" "))
          .filter((line) => line.includes(" task="));
        expect(
          lines.map((line) => line.match(/ job=(\S+)/)?.[1]).sort(),
        ).toEqual([...deniedExpected.values()].map((id) => id ?? "—").sort());
      } finally {
        process.argv = argv;
        out.mockRestore();
      }
    });

    it("batches displayed IDs once per represented Network and skips empty turns", async () => {
      const row = { id: world.ids.mainnet, network: "mainnet", taskId: null };
      const turns = [
        { delegations: [row, { ...row, id: world.ids.untagged }] },
      ];
      const trace = recordStatements();
      try {
        expect(await withDelegationJobIds([{ delegations: [] }])).toEqual([
          { delegations: [] },
        ]);
        expect(trace.texts).toHaveLength(0);
        await withDelegationJobIds(turns);
        const single = trace.texts.length;
        await withDelegationJobIds([...turns, ...turns, ...turns]);
        expect(trace.texts.length - single).toBe(single);
      } finally {
        trace.restore();
      }
      await inspect(trace, "mainnet");
    });

    it("reads and rechecks delegated work with only the current reader's columns", async () => {
      const { ids, scope } = world;
      const rows = await prisma.sokoBotDelegation.findMany({
        where: { turnId: ids.turn },
      });
      await db.query(
        `INSERT INTO ${link("mainnet")} ("delegationId", network, "jobId") VALUES ($1,'mainnet',$2)`,
        [ids.mainnet, ids.job],
      );
      const task = await prisma.task.create({
        data: {
          workspaceId: ids.workspace,
          name: "Watched Task",
          status: "COMPLETED",
        },
      });
      try {
        const old = new Date("1900-01-01");
        const scheduleData = {
          sokoBotId: ids.bot,
          workspaceId: ids.workspace,
          timezone: "UTC",
          cronExpression: "0 * * * *",
          prompt: "Work",
          updatedAt: old,
          lastRunAt: old,
          nextRunAt: old,
        };
        const protectedSchedule = await scope.networkDb.sokoBotSchedule.create({
          data: { ...scheduleData, name: "Protected", taskId: task.id },
        });
        await scope.networkDb.sokoBotSchedule.createMany({
          data: [
            { ...scheduleData, name: "Spent", enabled: false, runOnce: true },
            { ...scheduleData, name: "Watched", taskId: task.id },
          ],
        });
        await prisma.sokoBotDelegation.update({
          where: { id: ids.mainnet },
          data: {
            followUp: "Report completion",
            authority: { scheduleId: protectedSchedule.id },
          },
        });
        const trace = recordStatements();
        try {
          await sokoBotWriteScopeRefusal(
            prisma,
            scope,
            { workspaceId: ids.workspace, sokoBotId: ids.bot, projectId: null },
            { jobId: ids.job },
          );
          await readDelegationReservation(
            scope,
            { turnId: ids.turn, toolCallId: "main" },
            "replay",
          );
          await readDelegationReservation(
            scope,
            { turnId: ids.turn, toolCallId: "main" },
            "otherRecovery",
          );
          await repeatedPollRefusal(ids.turn, {
            kind: "JOB",
            scope,
            jobId: ids.job,
            status: "processing",
            changedAt: null,
          });
          await sokoBotUsageTotals(ids.bot);
          if (onSplitLayout) {
            await withDelegationJobIds([{ delegations: rows }]);
            await readSplitDelegationPage({ turnIds: [ids.turn] });
            await readSplitDelegationPage({ turnIds: [ids.turn] }, null, 3);
          }
          const result = await purgeSokoBotSchedules(
            scope,
            new Date("1901-01-01"),
          );
          expect(result).toMatchObject({
            spentOneTime: 1,
            watchedWorkFinished: 1,
          });
        } finally {
          trace.restore();
        }
        expect(
          (
            await db.query(
              `SELECT enabled FROM ${net("mainnet", "soko_bot_schedule")} WHERE id=$1`,
              [protectedSchedule.id],
            )
          ).rows,
        ).toEqual([{ enabled: false }]);
        await checkDelegationReader(
          db,
          trace.texts.map((text, index) => ({
            text,
            values: trace.statements[index],
          })),
        );
      } finally {
        await prisma.task.delete({ where: { id: task.id } });
      }
    });

    it.each(["before", "after"] as const)(
      "rechecks a spent schedule when delegated work commits %s its final delete",
      async (order) => {
        const { ids, scope } = world;
        const old = new Date("1900-01-01");
        const schedule = await scope.networkDb.sokoBotSchedule.create({
          data: {
            sokoBotId: ids.bot,
            workspaceId: ids.workspace,
            name: "Spent",
            timezone: "UTC",
            cronExpression: "0 * * * *",
            prompt: "Work",
            nextRunAt: old,
            lastRunAt: old,
            updatedAt: old,
            enabled: false,
            runOnce: true,
          },
        });
        const execute = prisma.$executeRaw.bind(prisma);
        let committed = false;
        await db.query("BEGIN");
        const commit = async () => {
          await db.query("COMMIT");
          committed = true;
        };
        const gate = vi.spyOn(prisma, "$executeRaw").mockImplementation((async (
          ...args: Parameters<typeof execute>
        ) => {
          const selected = args.some(
            (arg) => Array.isArray(arg) && arg.includes(schedule.id),
          );
          if (!selected || committed) return execute(...args);
          if (order === "before") await commit();
          const count = await execute(...args);
          if (order === "after") await commit();
          return count;
        }) as typeof execute);
        try {
          await db.query(
            `UPDATE ${delegation} SET "followUp"='Report completion',authority=jsonb_build_object('scheduleId',$1::text) WHERE id=$2`,
            [schedule.id, ids.mainnet],
          );
          await db.query(
            `INSERT INTO ${link("mainnet")} ("delegationId",network,"jobId") VALUES ($1,'mainnet',$2)`,
            [ids.mainnet, ids.job],
          );
          const result = await purgeSokoBotSchedules(
            scope,
            new Date("1901-01-01"),
          );
          expect(committed).toBe(true);
          expect(result.spentOneTime).toBe(order === "before" ? 0 : 1);
          expect(
            await scope.networkDb.sokoBotSchedule.count({
              where: { id: schedule.id },
            }),
          ).toBe(order === "before" ? 1 : 0);
        } finally {
          gate.mockRestore();
          if (!committed) await db.query("ROLLBACK");
        }
      },
    );

    it.each([
      {
        rule: "copies a ready file of a personal bot owner's visible Job",
        kind: "personal",
        audience: "OWNER",
        visibility: "PUBLIC",
        otherJob: false,
        otherTask: false,
        visible: true,
      },
      {
        rule: "copies a personal owner's Job file without a parent Task",
        kind: "personal",
        audience: "OWNER",
        visibility: null,
        otherJob: false,
        otherTask: false,
        visible: true,
      },
      {
        rule: "copies a personal owner's private Task Job file for OWNER",
        kind: "personal",
        audience: "OWNER",
        visibility: "PRIVATE",
        otherJob: false,
        otherTask: false,
        visible: true,
      },
      {
        rule: "refuses another member's private Task Job file for OWNER",
        kind: "personal",
        audience: "OWNER",
        visibility: "PRIVATE",
        otherJob: false,
        otherTask: true,
        visible: false,
      },
      {
        rule: "refuses another member's Job file for a personal bot",
        kind: "personal",
        audience: "OWNER",
        visibility: "PUBLIC",
        otherJob: true,
        otherTask: false,
        visible: false,
      },
      {
        rule: "refuses a personal owner's private Task Job file for TEAMMATE",
        kind: "personal",
        audience: "TEAMMATE",
        visibility: "PRIVATE",
        otherJob: false,
        otherTask: false,
        visible: false,
      },
      {
        rule: "refuses a personal owner's private Task Job file for ASSISTANT",
        kind: "personal",
        audience: "ASSISTANT",
        visibility: "PRIVATE",
        otherJob: false,
        otherTask: false,
        visible: false,
      },
      {
        rule: "refuses a personal owner's private Task Job file without an audience",
        kind: "personal",
        audience: undefined,
        visibility: "PRIVATE",
        otherJob: false,
        otherTask: false,
        visible: false,
      },
      {
        rule: "copies a personal owner's public Task Job file for TEAMMATE",
        kind: "personal",
        audience: "TEAMMATE",
        visibility: "PUBLIC",
        otherJob: false,
        otherTask: false,
        visible: true,
      },
      {
        rule: "copies a personal owner's public Task Job file for ASSISTANT",
        kind: "personal",
        audience: "ASSISTANT",
        visibility: "PUBLIC",
        otherJob: false,
        otherTask: false,
        visible: true,
      },
      {
        rule: "copies a personal owner's public Task Job file without an audience",
        kind: "personal",
        audience: undefined,
        visibility: "PUBLIC",
        otherJob: false,
        otherTask: false,
        visible: true,
      },
      {
        rule: "copies a shared bot's own delegated Job file without a parent Task",
        kind: "shared",
        audience: "TEAMMATE",
        visibility: null,
        otherJob: false,
        otherTask: false,
        visible: true,
      },
      {
        rule: "copies a shared bot's public Task Job file",
        kind: "shared",
        audience: "TEAMMATE",
        visibility: "PUBLIC",
        otherJob: false,
        otherTask: false,
        visible: true,
      },
      {
        rule: "refuses another member's private Job file for a shared bot",
        kind: "shared",
        audience: "TEAMMATE",
        visibility: "PRIVATE",
        otherJob: true,
        otherTask: true,
        visible: false,
      },
      {
        rule: "refuses a private Task Job file outside a shared bot's audience",
        kind: "shared",
        audience: "TEAMMATE",
        visibility: "PRIVATE",
        otherJob: false,
        otherTask: false,
        visible: false,
      },
      {
        rule: "copies another member's public Task Job file for a shared bot",
        kind: "shared",
        audience: "TEAMMATE",
        visibility: "PUBLIC",
        otherJob: true,
        otherTask: true,
        visible: true,
      },
    ] as const)(
      "$rule",
      async ({ kind, audience, visibility, otherJob, otherTask, visible }) => {
        const { ids, scope } = world;
        const org = await decisionOrganization(ids);
        const memberId = randomUUID();
        try {
          await prisma.user.create({
            data: {
              id: memberId,
              name: "Member",
              email: `${memberId}@example.invalid`,
              emailVerified: false,
              createdAt: new Date(),
              updatedAt: new Date(),
              members: { create: { organizationId: org.id, role: "member" } },
            },
          });
          if (kind === "shared")
            await prisma.sokoBot.update({
              where: { id: ids.bot },
              data: { userId: null },
            });
          const task =
            visibility === null
              ? null
              : await prisma.task.create({
                  data: {
                    workspaceId: ids.workspace,
                    name: "Document",
                    ownerId: otherTask ? memberId : ids.user,
                    visibility,
                  },
                });
          await scope.networkDb.job.update({
            where: { id: ids.job },
            data: {
              taskId: task?.id ?? null,
              ownerId: otherJob ? memberId : ids.user,
            },
          });
          if (kind === "shared" && visibility === null)
            await db.query(
              `INSERT INTO ${link("mainnet")} ("delegationId", network, "jobId") VALUES ($1,'mainnet',$2)`,
              [ids.mainnet, ids.job],
            );
          const url =
            "https://fixture.public.blob.vercel-storage.com/jobs/personal-report.txt";
          await scope.networkDb.blob.create({
            data: {
              sourceUrl: "fixture",
              fileUrl: url,
              status: "READY",
              eventId: world.eventId,
            },
          });
          await prisma.sokoBotToolCall.create({
            data: {
              turnId: ids.turn,
              toolCallId: "personal-file",
              capability: "get_job_status",
              inputHash: "personal-file",
              input: { jobId: ids.job },
              status: "COMPLETED",
              result: { id: ids.job },
            },
          });
          const reader = sokoBotTurnReader(
            ids.user,
            audience,
            kind === "shared"
              ? {
                  workspaceId: ids.workspace,
                  sokoBotId: ids.bot,
                  projectId: null,
                }
              : null,
          );
          const runtime: Partial<RuntimeOperations> = {
            ownerDrive: vi
              .fn()
              .mockResolvedValue({ key: { workspaceId: ids.workspace } }),
            saveFileBytes: vi.fn().mockResolvedValue({ id: "copy" }),
          };
          const copy = saveChatAttachment(
            runtime as RuntimeOperations,
            {
              scope,
              turn: { id: ids.turn, workspaceId: ids.workspace },
              reader,
            } as Parameters<typeof saveChatAttachment>[1],
            { filename: "report.txt", folder: "", url },
          );
          if (visible) await expect(copy).resolves.toEqual({ id: "copy" });
          else {
            await expect(copy).rejects.toThrow(
              "That link is not a file attached",
            );
            expect(runtime.saveFileBytes).not.toHaveBeenCalled();
          }
          const rows = await scope.networkDb.$queryRaw<{ id: string }[]>`
            SELECT j.id FROM ${scope.networkTable("Job")} j
            WHERE j.id = ${ids.job}
            ${buildSokoBotReaderJobVisibilitySql(reader, scope.network)}
          `;
          expect(rows).toEqual(visible ? [{ id: ids.job }] : []);
        } finally {
          await prisma.task.deleteMany({
            where: { workspaceId: ids.workspace },
          });
          await prisma.workspace.update({
            where: { id: ids.workspace },
            data: { organizationId: null, userId: ids.user },
          });
          await prisma.organization.delete({ where: { id: org.id } });
          await prisma.user.deleteMany({ where: { id: memberId } });
        }
      },
    );

    it("copies a ready file only for a Job the turn read and the shared bot can still see", async () => {
      const { ids, scope } = world;
      const url =
        "https://fixture.public.blob.vercel-storage.com/jobs/report.txt";
      const event = await scope.networkDb.jobEvent.findFirstOrThrow({
        where: { jobId: ids.job },
      });
      await scope.networkDb.blob.create({
        data: {
          sourceUrl: "fixture",
          fileUrl: url,
          status: "READY",
          eventId: event.id,
        },
      });
      const file = { filename: "report.txt", folder: "", url };
      const saveFileBytes = vi.fn().mockResolvedValue({ id: "copy" });
      const runtime = {
        ownerDrive: async () => ({ key: { workspaceId: ids.workspace } }),
        saveFileBytes,
      };
      function save(workspaceId = ids.workspace, sokoBotId = ids.bot) {
        const authorized = {
          scope,
          turn: { id: ids.turn, workspaceId },
          reader: {
            sharedScope: { workspaceId, sokoBotId, projectId: null },
            userId: null,
          },
        };
        return saveChatAttachment(
          runtime as unknown as Parameters<typeof saveChatAttachment>[0],
          authorized as Parameters<typeof saveChatAttachment>[1],
          file,
        );
      }
      const refusal = "That link is not a file attached";
      await db.query(
        `INSERT INTO ${link("mainnet")} ("delegationId", network, "jobId") VALUES ($1,'mainnet',$2)`,
        [ids.mainnet, ids.job],
      );
      await expect(save()).rejects.toThrow(refusal);
      await prisma.sokoBotToolCall.create({
        data: {
          turnId: ids.turn,
          toolCallId: "file",
          capability: "get_job_status",
          inputHash: "file",
          input: { jobId: ids.job },
          status: "COMPLETED",
          result: { id: ids.job },
        },
      });
      await expect(save(randomUUID())).rejects.toThrow(refusal);
      await expect(save(ids.workspace, randomUUID())).rejects.toThrow(refusal);
      const trace = recordStatements();
      try {
        await expect(save()).resolves.toEqual({ id: "copy" });
      } finally {
        trace.restore();
      }
      await checkDelegationReader(
        db,
        trace.texts.map((text, index) => ({
          text,
          values: trace.statements[index],
        })),
      );
      await db.query(`DELETE FROM ${link("mainnet")} WHERE "delegationId"=$1`, [
        ids.mainnet,
      ]);
      await expect(save()).rejects.toThrow(refusal);
      const task = await prisma.task.create({
        data: {
          workspaceId: ids.workspace,
          name: "Document",
          ownerId: ids.user,
          visibility: "PUBLIC",
        },
      });
      try {
        await scope.networkDb.job.update({
          where: { id: ids.job },
          data: { taskId: task.id },
        });
        await expect(save()).resolves.toEqual({ id: "copy" });
        await prisma.task.update({
          where: { id: task.id },
          data: { visibility: "PRIVATE" },
        });
        await expect(save()).rejects.toThrow(refusal);
        expect(saveFileBytes).toHaveBeenCalledTimes(2);
      } finally {
        await prisma.task.delete({ where: { id: task.id } });
      }
    });

    it("uses a pending plan for the linked Job in the request chain", async () => {
      const { ids, scope } = world;
      const plans = ["Prepare the receipt", "Send the summary"];
      const poll = () =>
        repeatedPollRefusal(ids.turn, {
          kind: "JOB",
          scope,
          jobId: ids.job,
          status: "processing",
          changedAt: null,
        });
      await prisma.sokoBotToolCall.create({
        data: {
          turnId: ids.turn,
          toolCallId: "status",
          capability: "get_job_status",
          inputHash: "read",
          input: { jobId: ids.job },
          status: "COMPLETED",
          result: { status: "processing" },
        },
      });
      await db.query(`UPDATE ${delegation} SET "followUp"=$1 WHERE id=$2`, [
        plans[0],
        ids.mainnet,
      ]);
      await expect(poll()).resolves.toBeNull();
      const second = await prisma.sokoBotDelegation.create({
        data: {
          turnId: ids.turn,
          toolCallId: "second",
          kind: "JOB",
          action: "hire_agent",
          network: "mainnet",
          followUp: plans[1],
        },
      });
      await db.query(
        `INSERT INTO ${link("mainnet")} ("delegationId",network,"jobId") VALUES ($1,'mainnet',$3),($2,'mainnet',$3)`,
        [second.id, ids.mainnet, ids.job],
      );
      const trace = recordStatements();
      try {
        const answer = await poll();
        expect(plans).toContain(answer?.match(/your plan \("(.*?)"\)/)?.[1]);
        // The business reply above, plus ownership, is independent of incidental reads.
      } finally {
        trace.restore();
      }
      await inspect(trace, "mainnet");
      await db.query(`DELETE FROM ${link("mainnet")} WHERE "delegationId"=$1`, [
        ids.mainnet,
      ]);
      expect(plans).toContain(
        (await poll())?.match(/your plan \("(.*?)"\)/)?.[1],
      );
    });
  },
);
