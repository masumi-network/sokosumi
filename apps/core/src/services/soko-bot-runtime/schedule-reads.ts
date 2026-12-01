import type { Prisma, SharedDb } from "@sokosumi/database";
import {
  redactSokoBotSensitiveText,
  sokoBotListSchedulesInputSchema,
} from "@sokosumi/soko-bot";
import { visibleSokoBotWhere } from "@/helpers/visible-soko-bots";
import { sharedTxAsNetworkDb } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  canWriteTaskSchedule,
  SCHEDULE_ASSIGNEE_VENDOR,
  taskScheduleVisibilityWhere,
} from "@/services/task-schedule-read.service";
import {
  type AuthorizedSokoBotRuntime,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import { taskScheduleAccess } from "./task-schedule-access";

/**
 * `list_schedules`: who made each schedule, which bot runs it and how its
 * last run went. The workspace scope shows what the member sees on the
 * Schedules page and the calendar: Task Schedules they may read and the
 * schedules of the bots they reach. A bot changes only its own; the rest it
 * proposes (ADR 0057 keeps the Requester).
 */

/** Per kind: enough for "which are outdated", short enough for a turn. */
const LIMIT = 40;
const TEXT_CHARS = 200;

function clip(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = redactSokoBotSensitiveText(value).replaceAll(/\s+/g, " ").trim();
  return text.length > TEXT_CHARS ? `${text.slice(0, TEXT_CHARS)}…` : text;
}

const words = (query: string | undefined) =>
  (query ?? "").split(/\s+/).filter((word) => word.length >= 2);

const contains = (word: string) => ({
  contains: word,
  mode: "insensitive" as const,
});

/**
 * The split layout's join of a schedule to its requester and its bot, which
 * live on the shared side: both by id, in the rows' order.
 */
async function withShared<
  T extends { requestedByUserId: string | null; sokoBotId: string },
>(shared: SharedDb, rows: T[]) {
  const userIds = [
    ...new Set(rows.flatMap((row) => row.requestedByUserId ?? [])),
  ];
  const botIds = [...new Set(rows.map((row) => row.sokoBotId))];
  const [users, bots] = await Promise.all([
    shared.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, name: true },
    }),
    shared.sokoBot.findMany({
      where: { id: { in: botIds } },
      select: { id: true, name: true },
    }),
  ]);
  const userName = new Map(users.map((user) => [user.id, user.name]));
  const botName = new Map(bots.map((bot) => [bot.id, bot.name]));
  return rows.map((row) => ({
    ...row,
    requestedBy:
      row.requestedByUserId && userName.has(row.requestedByUserId)
        ? { name: userName.get(row.requestedByUserId) as string }
        : null,
    sokoBot: { name: botName.get(row.sokoBotId) as string },
  }));
}

/**
 * The bots the member sees, as a filter on a schedule. A bot is on the shared
 * side, so the split layout names their ids instead of joining.
 */
async function visibleBots(
  authorized: AuthorizedSokoBotRuntime,
  userId: string,
  workspaceId: string,
): Promise<Prisma.SokoBotScheduleWhereInput> {
  const { scope } = authorized;
  if (sharedTxAsNetworkDb(scope, scope.sharedDb))
    return { sokoBot: visibleSokoBotWhere(userId, workspaceId) };
  const bots = await scope.sharedDb.sokoBot.findMany({
    where: visibleSokoBotWhere(userId, workspaceId),
    select: { id: true },
  });
  return { sokoBotId: { in: bots.map((bot) => bot.id) } };
}

async function botSchedules(
  authorized: AuthorizedSokoBotRuntime,
  where: Prisma.SokoBotScheduleWhereInput,
  query: string | undefined,
) {
  const { sokoBotId, actingUserId } = authorized.turn;
  const { scope } = authorized;
  const args = {
    where: {
      AND: [
        where,
        // A one-time schedule that already ran is history, not a follow-up.
        { NOT: { runOnce: true, enabled: false, lastRunAt: { not: null } } },
        ...words(query).map((word) => ({
          OR: [{ name: contains(word) }, { prompt: contains(word) }],
        })),
      ],
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: LIMIT + 1,
  } satisfies Prisma.SokoBotScheduleFindManyArgs;
  const select = {
    id: true,
    name: true,
    enabled: true,
    timezone: true,
    cronExpression: true,
    runOnce: true,
    prompt: true,
    systemKey: true,
    createdAt: true,
    nextRunAt: true,
    lastRunAt: true,
    consecutiveFailures: true,
    taskId: true,
    jobId: true,
    sokoBotId: true,
    requestedByUserId: true,
  } satisfies Prisma.SokoBotScheduleSelect;
  const runs = {
    where: { status: { in: ["COMPLETED", "FAILED", "DEAD_LETTER"] } },
    orderBy: { scheduledFor: "desc" },
    take: 1,
    select: { status: true, errorKind: true },
  } satisfies Prisma.SokoBotScheduleRunFindManyArgs;
  const net = sharedTxAsNetworkDb(scope, scope.sharedDb);
  const rows = net
    ? await net.sokoBotSchedule.findMany({
        ...args,
        select: {
          ...select,
          requestedBy: { select: { name: true } },
          sokoBot: { select: { name: true } },
          runs,
        },
      })
    : await withShared(
        scope.sharedDb,
        await scope.networkDb.sokoBotSchedule.findMany({
          ...args,
          select: { ...select, runs },
        }),
      );
  return {
    more: rows.length > LIMIT,
    schedules: rows.slice(0, LIMIT).map((row) => {
      const own = row.sokoBotId === sokoBotId;
      return {
        kind: "bot",
        id: row.id,
        name: row.name,
        runsOn: own ? "you" : row.sokoBot.name,
        createdBy: row.systemKey
          ? "built-in rhythm"
          : (row.requestedBy?.name ??
            (row.requestedByUserId ? "a former member" : "the bot itself")),
        ...(own &&
        row.requestedByUserId &&
        actingUserId &&
        row.requestedByUserId !== actingUserId
          ? { createdBySomeoneElse: true }
          : {}),
        createdAt: row.createdAt.toISOString(),
        enabled: row.enabled,
        when: row.runOnce ? "once" : row.cronExpression,
        timezone: row.timezone,
        nextRunAt: row.enabled ? row.nextRunAt.toISOString() : null,
        lastRunAt: row.lastRunAt?.toISOString() ?? null,
        lastResult: row.runs[0]
          ? row.runs[0].status === "COMPLETED"
            ? "done"
            : `failed${row.runs[0].errorKind ? ` (${row.runs[0].errorKind})` : ""}`
          : null,
        ...(row.consecutiveFailures
          ? { failuresInARow: row.consecutiveFailures }
          : {}),
        ...(row.taskId ? { watchesTaskId: row.taskId } : {}),
        ...(row.jobId ? { watchesJobId: row.jobId } : {}),
        prompt: clip(row.prompt),
        youCanChange: own,
      };
    }),
  };
}

async function taskSchedules(
  authorized: AuthorizedSokoBotRuntime,
  userId: string,
  workspaceId: string,
  query?: string,
) {
  const reader = { kind: "user" as const, userId };
  const rows = await prisma.taskSchedule.findMany({
    where: {
      AND: [
        { workspaceId, ...taskScheduleVisibilityWhere(reader) },
        ...words(query).map((word) => ({
          OR: [{ name: contains(word) }, { description: contains(word) }],
        })),
      ],
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: LIMIT + 1,
    include: {
      ...SCHEDULE_ASSIGNEE_VENDOR,
      assignee: { select: { vendorId: true, name: true } },
      owner: { select: { name: true } },
      project: { select: { name: true } },
      assigneeUser: { select: { name: true } },
      assigneeSokoBot: { select: { name: true } },
      runs: {
        where: { effectiveScheduledAt: { lte: new Date() } },
        orderBy: { effectiveScheduledAt: "desc" },
        take: 1,
        select: {
          effectiveScheduledAt: true,
          state: true,
          releasedTask: { select: { status: true } },
        },
      },
    },
  });
  return {
    more: rows.length > LIMIT,
    schedules: rows.slice(0, LIMIT).map((row) => ({
      kind: "task",
      id: row.id,
      name: row.name,
      runsOn:
        row.assignee?.name ??
        row.assigneeSokoBot?.name ??
        row.assigneeUser?.name ??
        "unassigned",
      createdBy:
        row.creatorUser?.name ??
        (row.creatorSokoBot
          ? `${row.creatorSokoBot.name}${row.creatorSokoBot.user?.name ? ` (${row.creatorSokoBot.user.name}'s assistant)` : ""}`
          : (row.creatorCoworker?.name ?? "unknown")),
      owner: row.owner?.name ?? null,
      project: row.project?.name ?? null,
      createdAt: row.createdAt.toISOString(),
      state: row.state,
      when: row.expr,
      timezone: row.timezone,
      nextRunAt: row.nextRunAt?.toISOString() ?? null,
      lastRunAt: row.runs[0]?.effectiveScheduledAt.toISOString() ?? null,
      lastResult: row.runs[0]
        ? (row.runs[0].releasedTask?.status ?? row.runs[0].state)
        : null,
      description: clip(row.description),
      // The same rule save_task_schedule and delete_task_schedule apply.
      ...taskScheduleAccess(authorized, row, canWriteTaskSchedule(reader, row)),
    })),
  };
}

export async function listSchedules(
  authorized: AuthorizedSokoBotRuntime,
  raw: unknown,
): Promise<unknown> {
  const parsed = sokoBotListSchedulesInputSchema.safeParse(raw ?? {});
  if (!parsed.success)
    throw new SokoBotRuntimeValidationError(
      'list_schedules takes scope ("mine" or "workspace") and query, both optional.',
    );
  const { scope = "mine", query } = parsed.data;
  const { sokoBotId, workspaceId, actingUserId } = authorized.turn;
  if (scope === "mine") return botSchedules(authorized, { sokoBotId }, query);
  // The workspace is the member's view: only for the member's own turn.
  if (!actingUserId || (authorized.askedByKind ?? "OWNER") !== "OWNER")
    throw new SokoBotRuntimeValidationError(
      "The workspace's schedules are read only on your owner's own turn; list yours with scope mine.",
    );
  const visible = await visibleBots(authorized, actingUserId, workspaceId);
  const [bots, tasks] = await Promise.all([
    botSchedules(
      authorized,
      {
        workspaceId,
        OR: [
          { sokoBotId },
          // Other bots: what the member set up, not their built-in rhythms
          // or the follow-ups that watch one Task.
          {
            systemKey: null,
            taskId: null,
            jobId: null,
            ...visible,
          },
        ],
      },
      query,
    ),
    taskSchedules(authorized, actingUserId, workspaceId, query),
  ]);
  return {
    botSchedules: bots.schedules,
    taskSchedules: tasks.schedules,
    visibility:
      "Includes your schedules, shared workspace schedules, and Task Schedules you can see. Other workspace members' personal bot schedules are private and are not shown here.",
    ...(bots.more || tasks.more
      ? { more: "Only the first 40 of a kind: narrow with query." }
      : {}),
  };
}
