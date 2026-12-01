/**
 * Ticket 54, slice 15b: every statement the schedule's writers and a turn's
 * schedule tools send, driven once through their real callers on today's
 * layout. With SCHEDULE_WRITER_STATEMENTS_OUT set, every statement the pool
 * sends during a case is written there with its bound values, one JSON file
 * per case, so two checkouts' outputs compare with `diff -r`. Ids are replaced
 * by their order of first appearance; the clock is fixed. Imports only what
 * `origin/main` has, so the same file runs on both.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { createNestedOpenAPIHono } from "@/lib/hono";
import * as authority from "@/lib/soko-bot/owner-authority";
import * as taint from "@/lib/soko-bot/owner-schedule-taint";
import { mountSokoBotScheduleByIdRoutes } from "@/routes/v1/soko-bots/by-id/schedules";
import mountDeleteMe from "@/routes/v1/soko-bots/me/schedules/[scheduleId]/delete";
import mountPatchMe from "@/routes/v1/soko-bots/me/schedules/[scheduleId]/patch";
import mountPostMe from "@/routes/v1/soko-bots/me/schedules/post";
import { recordStatements } from "@/test/record-statements";
import { onSplitLayout } from "@/test/split-layout";

import {
  ensureSystemSchedules,
  retimeSystemSchedules,
} from "./soko-bot-proactive.service";
import { dispatchSchedulesTools } from "./soko-bot-runtime/dispatch-schedules";
import * as scheduleScope from "./soko-bot-runtime/schedule-scope";
import type { AuthorizedSokoBotRuntime } from "./soko-bot-runtime.service";
import * as scheduleService from "./soko-bot-schedule.service";

const { createSokoBotSchedule } = scheduleService;
const { requireOwnScheduleScope, requireScheduledRunMayEnd } = scheduleScope;
const {
  isScheduleAuthorityRevoked,
  loadRevokedAuthoritySources,
  resolveSocialWriteOrigin,
  resolveWorkItemParentAuthority,
} = authority;
const { isVerifiedOwnerScheduleTurn } = taint;

const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  process.env.DATABASE_URL?.startsWith("postgres") &&
  !onSplitLayout;
const OUT = process.env.SCHEDULE_WRITER_STATEMENTS_OUT;
const NOW = new Date("2030-01-07T00:30:00.000Z");
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * Runs `run`, writing every statement it sent to OUT; returns its result.
 * `unordered` sorts them: a call that reads two things at once sends them in
 * no fixed order.
 */
async function recorded<T>(
  name: string,
  run: () => Promise<T>,
  options: { unordered?: boolean } = {},
): Promise<T> {
  const recorder = recordStatements();
  let result: T;
  try {
    result = await run();
  } finally {
    recorder.restore();
  }
  const statements = recorder.texts.map((text, index) => ({
    text,
    values: recorder.statements[index],
  }));
  if (options.unordered)
    statements.sort((a, b) =>
      `${a.text}${JSON.stringify(a.values)}`.localeCompare(
        `${b.text}${JSON.stringify(b.values)}`,
      ),
    );
  if (OUT) {
    const ids = new Map<string, string>();
    const json = JSON.stringify(
      statements,
      (_, value) => (typeof value === "bigint" ? `${value}n` : value),
      2,
    ).replace(UUID, (id) => {
      const key = id.toLowerCase();
      if (!ids.has(key)) ids.set(key, `<id ${ids.size + 1}>`);
      return ids.get(key) as string;
    });
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, `${name}.json`), `${json}\n`);
  }
  return result;
}

describe.skipIf(!enabled)("Soko Bot schedule writer statements", () => {
  let userId: string;
  let workspaceId: string;
  let botId: string;
  const created: string[] = [];

  const app = () => {
    const parent = createNestedOpenAPIHono().onError(errorHandler);
    parent.use("*", async (c, next) => {
      c.set("requestId", randomUUID());
      c.set("authContext", {
        actor: "user",
        userId,
        role: "user",
        organizationId: null,
      });
      c.set("workspaceContext", { workspaceId, organizationId: null, userId });
      await next();
    });
    const routes = createNestedOpenAPIHono();
    mountPostMe(routes);
    mountPatchMe(routes);
    mountDeleteMe(routes);
    mountSokoBotScheduleByIdRoutes(routes);
    parent.route("/v1/soko-bots", routes);
    return parent;
  };
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await app().request(`/v1/soko-bots${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };

  const seed = async (
    name: string,
    extra: Record<string, unknown> = {},
  ): Promise<{ id: string; name: string }> => {
    const row = await createSokoBotSchedule({
      network: "mainnet",
      userId,
      workspaceId,
      sokoBotId: botId,
      name,
      timezone: "UTC",
      cronExpression: "0 * * * *",
      prompt: "Check in.",
      ...extra,
    });
    created.push(row.id);
    return row;
  };

  beforeEach(async () => {
    // On today's layout no statement of the split layout may be sent: each is
    // replaced by a failure. `origin/main` has none of them, so nothing there.
    type Statements = Record<string, (...args: never[]) => unknown>;
    for (const statements of [
      (scheduleService as Record<string, unknown>).scheduleStatements,
      (scheduleScope as Record<string, unknown>).scheduleScopeReads,
      (authority as Record<string, unknown>).authorityScheduleReads,
      (taint as Record<string, unknown>).taintScheduleReads,
    ] as (Statements | undefined)[]) {
      if (!statements) continue;
      for (const name of Object.keys(statements)) {
        vi.spyOn(statements, name).mockImplementation(() => {
          throw new Error(`${name} ran on today's layout`);
        });
      }
    }
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    userId = randomUUID();
    await prisma.user.create({
      data: {
        id: userId,
        name: "Schedule owner",
        email: `${userId}@example.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    workspaceId = (await prisma.workspace.create({ data: { userId } })).id;
    botId = (
      await prisma.sokoBot.create({
        data: { userId, workspaceId, proactiveDailyLimit: 10_000 },
      })
    ).id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    await prisma.sokoBotToolCall.deleteMany({
      where: { turn: { sokoBotId: botId } },
    });
    await prisma.sokoBotSchedule.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBotTurn.deleteMany({ where: { sokoBotId: botId } });
    await prisma.sokoBot.deleteMany({ where: { id: botId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    created.length = 0;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const schedule = (name: string) =>
    prisma.sokoBotSchedule.findFirstOrThrow({
      where: { sokoBotId: botId, name },
    });

  it("row 1: the owner's console creates a schedule, with and without a stop rule", async () => {
    const withRule = await recorded("row1-create-by-id", () =>
      call("POST", `/${botId}/schedules`, {
        name: "Ruled",
        timezone: "UTC",
        cronExpression: "0 9 * * *",
        prompt: "Report.",
        stopRule: { mode: "ends_after_runs", maxRuns: 3 },
      }),
    );
    expect(withRule.status, JSON.stringify(withRule.body)).toBe(201);
    const plain = await recorded("row1-create-me", () =>
      call("POST", "/me/schedules", {
        name: "Plain",
        timezone: "UTC",
        cronExpression: "0 9 * * *",
        prompt: "Plain.",
      }),
    );
    expect(plain.status, JSON.stringify(plain.body)).toBe(201);
    expect((await schedule("Plain")).runOnce).toBe(false);
  });

  it("row 6: a Job or Task to follow that is not in the workspace is refused before the insert", async () => {
    await recorded("row6-watched-work-missing", async () => {
      await expect(
        seed("Follow a Job", { jobId: randomUUID() }),
      ).rejects.toThrow(/The Job to watch is not in this workspace/);
      await expect(
        seed("Follow a Task", { taskId: randomUUID() }),
      ).rejects.toThrow(/The Task to watch is not in this workspace/);
    });
  });

  it("row 2: the owner's console edits, re-enables and deletes", async () => {
    const row = await seed("Hourly");
    const renamed = await recorded("row2-update-name", () =>
      call("PATCH", `/me/schedules/${row.id}`, { name: "Renamed" }),
    );
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    const retimed = await recorded("row2-update-timing", () =>
      call("PATCH", `/${botId}/schedules/${row.id}`, {
        cronExpression: "30 * * * *",
        timezone: "Europe/Berlin",
        enabled: false,
      }),
    );
    expect(retimed.status, JSON.stringify(retimed.body)).toBe(200);
    const reenabled = await recorded("row2-update-reenable", () =>
      call("PATCH", `/me/schedules/${row.id}`, {
        enabled: true,
        prompt: "Check in again.",
      }),
    );
    expect(reenabled.status, JSON.stringify(reenabled.body)).toBe(200);
    const removed = await recorded("row2-delete", () =>
      call("DELETE", `/me/schedules/${row.id}`),
    );
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(await prisma.sokoBotSchedule.count({ where: { id: row.id } })).toBe(
      0,
    );
  });

  it("row 2: a recurring run is skipped, moved and put back; a one-time run is skipped, put back and moved", async () => {
    const recurring = await seed("Recurring");
    const change = (id: string, run: Record<string, unknown>) =>
      call("PATCH", `/me/schedules/${id}`, { run });
    const first = "2030-01-07T02:00:00.000Z";
    const second = "2030-01-07T03:00:00.000Z";
    await recorded("row2-run-change-recurring", async () => {
      const skipped = await change(recurring.id, {
        originalAt: first,
        expectedAt: first,
        action: "skip",
      });
      expect(skipped.status, JSON.stringify(skipped.body)).toBe(200);
      const moved = await change(recurring.id, {
        originalAt: second,
        expectedAt: second,
        action: "move",
        scheduledAt: "2030-01-07T03:30:00.000Z",
      });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      const moveAgain = await change(recurring.id, {
        originalAt: second,
        expectedAt: "2030-01-07T03:30:00.000Z",
        action: "move",
        scheduledAt: "2030-01-07T03:45:00.000Z",
      });
      expect(moveAgain.status, JSON.stringify(moveAgain.body)).toBe(200);
      const restored = await change(recurring.id, {
        originalAt: first,
        expectedAt: null,
        action: "restore",
      });
      expect(restored.status, JSON.stringify(restored.body)).toBe(200);
      const back = await change(recurring.id, {
        originalAt: second,
        expectedAt: "2030-01-07T03:45:00.000Z",
        action: "restore",
      });
      expect(back.status, JSON.stringify(back.body)).toBe(200);
    });
    expect(
      await prisma.sokoBotScheduleRunChange.count({
        where: { scheduleId: recurring.id },
      }),
    ).toBe(0);

    const once = await seed("Once", {
      cronExpression: undefined,
      runAt: "2030-01-20T10:00:00.000Z",
    });
    const at = "2030-01-20T10:00:00.000Z";
    await recorded("row2-run-change-one-time", async () => {
      const skipped = await change(once.id, {
        originalAt: at,
        expectedAt: at,
        action: "skip",
      });
      expect(skipped.status, JSON.stringify(skipped.body)).toBe(200);
      const restored = await change(once.id, {
        originalAt: at,
        expectedAt: null,
        action: "restore",
      });
      expect(restored.status, JSON.stringify(restored.body)).toBe(200);
      const moved = await change(once.id, {
        originalAt: at,
        expectedAt: at,
        action: "move",
        scheduledAt: "2030-01-21T10:00:00.000Z",
      });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    });
  });

  it("rows 7 to 9: the refusals send the statements they always did", async () => {
    for (let index = 0; index < 10; index += 1) await seed(`Active ${index}`);
    await prisma.sokoBotSchedule.create({
      data: {
        network: "mainnet",
        sokoBotId: botId,
        requestedByUserId: userId,
        workspaceId,
        name: "Standup",
        timezone: "UTC",
        cronExpression: "0 9 * * *",
        prompt: "Stand up.",
        systemKey: "standup",
        nextRunAt: NOW,
      },
    });
    const duplicate = await seed("Twin", { name: "Twin" }).catch(() => null);
    expect(duplicate).toBeNull();
    const statuses = await recorded("rows7-9-refusals", async () => {
      const results = [];
      results.push(
        await call("POST", `/${botId}/schedules`, {
          name: "Eleventh",
          timezone: "UTC",
          cronExpression: "0 9 * * *",
          prompt: "No.",
        }),
      );
      results.push(
        await call("POST", `/${botId}/schedules`, {
          name: "STANDUP",
          timezone: "UTC",
          cronExpression: "0 9 * * *",
          prompt: "No.",
        }),
      );
      const standup = await schedule("Standup");
      results.push(await call("DELETE", `/me/schedules/${standup.id}`));
      results.push(await call("DELETE", `/me/schedules/${randomUUID()}`));
      const first = await schedule("Active 0");
      results.push(
        await call("PATCH", `/me/schedules/${first.id}`, {
          run: {
            originalAt: "2030-01-07T02:00:00.000Z",
            expectedAt: "2030-01-07T05:00:00.000Z",
            action: "skip",
          },
        }),
      );
      return results.map((result) => result.status);
    });
    expect(statuses).toEqual([422, 422, 422, 404, 409]);
  });

  it("row 8: two schedules of one name are refused with their ids; a name finds its schedule", async () => {
    await seed("Same");
    await prisma.sokoBotSchedule.create({
      data: {
        network: "mainnet",
        sokoBotId: botId,
        requestedByUserId: userId,
        workspaceId,
        name: "same",
        timezone: "UTC",
        cronExpression: "0 9 * * *",
        prompt: "Twin.",
        nextRunAt: NOW,
      },
    });
    const { updateSokoBotSchedule, deleteSokoBotSchedule } = await import(
      "./soko-bot-schedule.service"
    );
    await seed("Unique");
    await recorded("row8-by-name", async () => {
      await expect(
        updateSokoBotSchedule({
          network: "mainnet",
          userId,
          scheduleName: "SAME",
          enabled: false,
        }),
      ).rejects.toThrow(/Multiple schedules are named/);
      await expect(
        deleteSokoBotSchedule(userId, {
          network: "mainnet",
          scheduleName: "missing",
        }),
      ).rejects.toThrow(/Schedule not found/);
      await updateSokoBotSchedule({
        network: "mainnet",
        userId,
        scheduleName: " unique ",
        enabled: false,
      });
    });
    expect((await schedule("Unique")).enabled).toBe(false);
  });

  const authorizedFor = (
    turn: { id: string; clientTurnId: string; source: string },
    capabilities: string[],
  ) => {
    const nowSeconds = Math.floor(Date.now() / 1_000);
    return {
      scope: createNetworkScope("mainnet"),
      provenance: { network: "mainnet" },
      askedByKind: "OWNER",
      classificationConfidence: 1,
      toolCallLimit: 40,
      reader: { userId, audience: "OWNER", sharedScope: null },
      grant: {
        issuer: "sokosumi-core",
        audience: "soko-bot-runtime",
        subject: userId,
        jwtId: randomUUID(),
        sokoBotId: botId,
        userId,
        workspaceId,
        sessionId: "sess-writer",
        turnId: turn.id,
        contextSnapshotId: randomUUID(),
        memoryRevisionId: null,
        memoryVersion: 1,
        capabilities,
        issuedAt: nowSeconds,
        expiresAt: nowSeconds + 3_600,
      },
      turn: {
        id: turn.id,
        clientTurnId: turn.clientTurnId,
        sokoBotId: botId,
        workspaceId,
        actingUserId: userId,
        requestedByUserId: userId,
        askedByUserId: null,
        parentTurnId: null,
        botProjectId: null,
        eveSessionId: "sess-writer",
        versionId: "v36",
        modelId: null,
        source: turn.source,
        chainDepth: 0,
        intentId: null,
        intentRevision: 0,
      },
    } as unknown as AuthorizedSokoBotRuntime;
  };

  const seedTurn = (source: "CHAT" | "SCHEDULE", clientTurnId: string) =>
    prisma.sokoBotTurn.create({
      data: {
        sokoBotId: botId,
        requestedByUserId: userId,
        workspaceId,
        versionId: "v36",
        source,
        status: "RUNNING",
        clientTurnId,
        userMessage: "Work.",
        capabilityNames: ["create_schedule"],
        deadlineAt: new Date(NOW.getTime() + 30 * 60_000),
        leaseExpiresAt: new Date(NOW.getTime() + 30 * 60_000),
      },
    });

  it("row 3: a turn's tools create, update, list and delete a schedule", async () => {
    const turn = await seedTurn("CHAT", `chat:${randomUUID()}`);
    const authorized = authorizedFor(
      { id: turn.id, clientTurnId: turn.clientTurnId, source: "CHAT" },
      [
        "create_schedule",
        "update_schedule",
        "delete_schedule",
        "list_schedules",
      ],
    );
    const runtime = {
      requireMutationAuthority: async () => undefined,
      commitReceipt: async <T>(
        _authorized: AuthorizedSokoBotRuntime,
        _toolCallId: string,
        _targetId: string,
        result: T,
      ) => result,
    } as unknown as Parameters<typeof dispatchSchedulesTools>[0];
    const tool = async (
      capability: "create_schedule" | "update_schedule" | "delete_schedule",
      input: Record<string, unknown>,
    ) => {
      const toolCallId = `call-${randomUUID()}`;
      await prisma.sokoBotToolCall.create({
        data: {
          turnId: turn.id,
          toolCallId,
          capability,
          actorBotId: botId,
          inputHash: `hash-${toolCallId}`,
          input: {},
          status: "PENDING",
        },
      });
      return dispatchSchedulesTools(
        runtime,
        {
          sessionId: "sess-writer",
          turnId: turn.id,
          capability,
          toolCallId,
          input,
        },
        authorized,
      ) as Promise<{ id: string }>;
    };
    await recorded("row3-tool-writes", async () => {
      const made = await tool("create_schedule", {
        name: "Tool made",
        timezone: "UTC",
        cronExpression: "0 9 * * *",
        prompt: "Report.",
      });
      const edited = await tool("update_schedule", {
        scheduleId: made.id,
        cronExpression: "15 9 * * *",
        enabled: false,
      });
      expect(edited.id).toBe(made.id);
      await tool("delete_schedule", { scheduleId: made.id });
    });
    await seed("Listed");
    await recorded(
      "row3-tool-list",
      async () => {
        const mine = (await dispatchSchedulesTools(
          runtime,
          {
            sessionId: "sess-writer",
            turnId: turn.id,
            capability: "list_schedules",
            toolCallId: "call-list",
            input: { scope: "mine" },
          },
          authorized,
        )) as { schedules: unknown[] };
        expect(mine.schedules).toHaveLength(1);
        await dispatchSchedulesTools(
          runtime,
          {
            sessionId: "sess-writer",
            turnId: turn.id,
            capability: "list_schedules",
            toolCallId: "call-list-workspace",
            input: { scope: "workspace", query: "listed" },
          },
          authorized,
        );
      },
      { unordered: true },
    );
  });

  it("rows 10 and 11: a bot's built-in rhythms are written once and retimed", async () => {
    await recorded("row10-ensure-system-schedules", async () => {
      await ensureSystemSchedules({
        id: botId,
        userId,
        workspaceId,
        ingestTimezone: "Europe/Berlin",
      });
      await ensureSystemSchedules({
        id: botId,
        userId,
        workspaceId,
        ingestTimezone: "Europe/Berlin",
      });
    });
    const rhythms = await prisma.sokoBotSchedule.count({
      where: { sokoBotId: botId, systemKey: { not: null } },
    });
    expect(rhythms).toBeGreaterThan(0);
    await recorded("row11-retime-system-schedules", () =>
      retimeSystemSchedules(botId, "America/New_York"),
    );
    expect(
      await prisma.sokoBotSchedule.count({
        where: { sokoBotId: botId, timezone: "America/New_York" },
      }),
    ).toBe(rhythms);
  });

  it("rows 12 and 13: the tools' authority, own-schedule and taint reads", async () => {
    const row = await seed("Owned", {
      resolveAuthority: undefined,
    });
    const via = await call("PATCH", `/me/schedules/${row.id}`, {
      stopRule: { mode: "ends_after_runs", maxRuns: 1 },
    });
    expect(via.status, JSON.stringify(via.body)).toBe(200);
    const stored = await prisma.sokoBotSchedule.findUniqueOrThrow({
      where: { id: row.id },
    });
    const turn = await seedTurn("SCHEDULE", `schedule:${row.id}:slot-1`);
    await prisma.sokoBotScheduleRun.create({
      data: {
        scheduleId: row.id,
        scheduledFor: NOW,
        status: "CLAIMED",
        turnId: turn.id,
        prompt: "Check in.",
      },
    });
    const authorized = authorizedFor(
      {
        id: turn.id,
        clientTurnId: turn.clientTurnId,
        source: "SCHEDULE",
      },
      ["delete_schedule", "update_schedule"],
    );
    await recorded("row12-own-schedule-reads", async () => {
      await prisma.$transaction(async (tx) => {
        await requireOwnScheduleScope(tx, turn.id, "delete_schedule", {
          scheduleId: row.id,
        });
        await expect(
          requireOwnScheduleScope(tx, turn.id, "delete_schedule", {
            scheduleId: randomUUID(),
          }),
        ).rejects.toThrow(/may only change its own schedule/);
        await expect(
          requireScheduledRunMayEnd(
            tx,
            turn.id,
            "delete_schedule",
            { scheduleId: row.id },
            authorized,
          ),
        ).rejects.toThrow();
      });
    });
    await recorded("row13-authority-reads", async () => {
      const revoked = await loadRevokedAuthoritySources([
        {
          origin: "schedule",
          sokoBotId: botId,
          scheduleId: row.id,
          rootTurnId: undefined,
        } as never,
        {
          origin: "schedule",
          sokoBotId: botId,
          scheduleId: randomUUID(),
          rootTurnId: undefined,
        } as never,
      ]);
      expect(revoked.revokedScheduleKeys.size).toBe(1);
      expect(await isScheduleAuthorityRevoked(stored)).toBe(false);
      const origin = await resolveSocialWriteOrigin({
        id: turn.id,
        sokoBotId: botId,
        source: "SCHEDULE",
        clientTurnId: turn.clientTurnId,
      });
      expect(origin.scheduleAuthority.kind).toBe("schedule");
      await resolveWorkItemParentAuthority({
        id: turn.id,
        sokoBotId: botId,
        workspaceId,
        versionId: "v36",
        source: "SCHEDULE",
        clientTurnId: turn.clientTurnId,
        parentTurnId: null,
        askedByUserId: null,
        requestedByUserId: userId,
        actingUserId: userId,
        chainDepth: 0,
        botProjectId: null,
      } as never);
      const retry = await seedTurn("CHAT", `admin-retry:${randomUUID()}:op`);
      await prisma.sokoBotTurn.update({
        where: { id: retry.id },
        data: { source: "ADMIN_RETRY" },
      });
      await resolveSocialWriteOrigin({
        id: retry.id,
        sokoBotId: botId,
        source: "ADMIN_RETRY",
        clientTurnId: `admin-schedule-retry:${randomUUID()}`,
      });
    });
    await recorded("row13-taint-reads", async () => {
      await isVerifiedOwnerScheduleTurn(turn.id);
    });
  });
});
