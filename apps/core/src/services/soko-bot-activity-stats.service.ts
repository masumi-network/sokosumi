import { sharedTable } from "@sokosumi/database/sql-tables";
import { convertCentsToCredits } from "@sokosumi/utils";
import { buildSokoBotTaskWhere } from "@/helpers/task-visibility";
import {
  createNetworkScope,
  type MainnetScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { roundCredits } from "@/lib/soko-bot/task-charges";

/**
 * A shared bot has no owner, so nothing counts as "own", and must name its
 * Project (null for a workspace bot) so team numbers stay in its scope.
 */
export type ActivityStatsBot = {
  id: string;
  name?: string | null;
  workspaceId: string;
} & (
  | { userId: string; projectId?: string | null }
  | { userId: null; projectId: string | null }
);

export interface ActivityStats {
  /** Null for a shared bot. */
  own: {
    created: number;
    completed: number;
    failed: number;
    viaBot: number;
  } | null;
  /** Null for a shared bot. */
  ownerMessages: number | null;
  botTurns: number;
  botMessages: number;
  botCredits: number;
  coworkerCredits: { name: string; credits: number }[];
  team: { name: string; completed: number; created: number }[];
}

const TEAM_LIMIT = 8;

interface Window {
  gte: Date;
  lt: Date;
}

async function splitCoworkerDebits(
  scope: MainnetScope,
  bot: ActivityStatsBot,
  ownerId: string,
  window: Window,
) {
  const debits = await scope.networkDb.$queryRaw<
    { assigneeId: string | null; amount: bigint }[]
  >`
      SELECT task."assigneeId", debit.amount
      FROM ${sharedTable("taskEvent")} event
      JOIN ${sharedTable("task")} task ON task.id = event."taskId"
      JOIN ${scope.networkTable("task_event_charge")} link ON link."taskEventId" = event.id
    JOIN ${scope.networkTable("Transaction")} debit ON debit.id = link."transactionId"
      WHERE event."createdAt" >= ${window.gte} AND event."createdAt" < ${window.lt}
        AND task."workspaceId" = ${bot.workspaceId}::uuid AND task."ownerId" = ${ownerId}
        AND (event.network IS NULL OR event.network = 'mainnet')
        AND debit.amount < 0
    `;
  const assigneeIds = [
    ...new Set(
      debits.flatMap(({ assigneeId }) =>
        assigneeId === null ? [] : [assigneeId],
      ),
    ),
  ];
  const assignees = assigneeIds.length
    ? await prisma.$queryRaw<{ id: string; name: string }[]>`
        SELECT id, name FROM ${sharedTable("coworker")}
        WHERE id = ANY(${assigneeIds}::text[])
      `
    : [];
  const names = new Map(assignees.map(({ id, name }) => [id, name]));
  const totals = new Map<string, bigint>();
  for (const { amount, assigneeId } of debits) {
    const name =
      (assigneeId === null ? undefined : names.get(assigneeId)) ?? "Unassigned";
    totals.set(name, (totals.get(name) ?? 0n) + amount);
  }
  return totals;
}

/** The owner's Tasks in the window, and how many the bot completed for them. */
async function ownActivity(
  scope: MainnetScope,
  bot: ActivityStatsBot,
  ownerId: string,
  window: Window,
) {
  const ownTask = { workspaceId: bot.workspaceId, ownerId };
  const finished = (status: "COMPLETED" | "FAILED", extra: object = {}) =>
    prisma.taskEvent
      .findMany({
        where: { status, createdAt: window, task: { ...ownTask, ...extra } },
        select: { taskId: true },
        distinct: ["taskId"],
      })
      .then((rows) => rows.length);
  const [created, completed, failed, viaBot, debits] = await Promise.all([
    prisma.task.count({ where: { ...ownTask, createdAt: window } }),
    finished("COMPLETED"),
    finished("FAILED"),
    finished("COMPLETED", {
      sokoBotDelegations: { some: { turn: { sokoBotId: bot.id } } },
    }),
    networkUsesSharedSchema()
      ? prisma.taskEvent.findMany({
          where: {
            createdAt: window,
            task: ownTask,
            charge: { transaction: { amount: { lt: 0 } } },
          },
          select: {
            charge: { select: { transaction: { select: { amount: true } } } },
            task: { select: { assignee: { select: { name: true } } } },
          },
        })
      : splitCoworkerDebits(scope, bot, ownerId, window),
  ]);
  return { own: { created, completed, failed, viaBot }, debits };
}

/**
 * What happened in a window, counted in Core so a review leads with numbers
 * instead of the bot guessing from a page of Tasks. A shared bot has no
 * owner: it gets no "own" numbers, and every visible Task is the team's.
 */
export async function activityStats(
  bot: ActivityStatsBot,
  since: Date,
  until: Date,
): Promise<ActivityStats> {
  const scope = createNetworkScope("mainnet");
  const window = { gte: since, lt: until };
  // Null for a shared bot, which has no owner.
  const ownerId = bot.userId;
  const visible = buildSokoBotTaskWhere(bot);
  // Work without an Owner (ADR 0057) is the team's too; `NOT` drops it.
  const others =
    ownerId === null
      ? {}
      : { OR: [{ ownerId: { not: ownerId } }, { ownerId: null }] };
  const [
    owner,
    ownerMessages,
    botTurns,
    botMessages,
    botUsage,
    teamCreated,
    teamCompleted,
  ] = await Promise.all([
    ownerId === null ? null : ownActivity(scope, bot, ownerId, window),
    ownerId === null
      ? null
      : prisma.chatRoomMessage.count({
          where: { senderUserId: ownerId, createdAt: window, deletedAt: null },
        }),
    prisma.sokoBotTurn.count({
      where: { sokoBotId: bot.id, createdAt: window },
    }),
    prisma.chatRoomMessage.count({
      where: { senderSokoBotId: bot.id, createdAt: window, deletedAt: null },
    }),
    scope.networkDb.sokoBotUsage.aggregate({
      where: { sokoBotId: bot.id, createdAt: window },
      _sum: { cents: true },
    }),
    prisma.task.findMany({
      where: {
        workspaceId: bot.workspaceId,
        createdAt: window,
        ...others,
        AND: [visible],
      },
      select: { owner: { select: { name: true } } },
      take: 1000,
    }),
    prisma.taskEvent.findMany({
      where: {
        status: "COMPLETED",
        createdAt: window,
        task: {
          workspaceId: bot.workspaceId,
          ...others,
          AND: [visible],
        },
      },
      select: {
        taskId: true,
        task: { select: { owner: { select: { name: true } } } },
      },
      distinct: ["taskId"],
      take: 1000,
    }),
  ]);
  const debits = owner?.debits ?? [];

  const byCoworker = new Map<string, number>();
  if (debits instanceof Map) {
    for (const [who, amount] of debits)
      byCoworker.set(who, convertCentsToCredits(-amount));
  } else {
    for (const debit of debits) {
      const amount = debit.charge?.transaction.amount;
      if (amount == null) continue;
      const who = debit.task.assignee?.name ?? "Unassigned";
      byCoworker.set(
        who,
        (byCoworker.get(who) ?? 0) + convertCentsToCredits(-amount),
      );
    }
  }

  const team = new Map<string, { completed: number; created: number }>();
  const person = (name: string | null) => name?.trim() || "A teammate";
  for (const task of teamCreated) {
    const row = team.get(person(task.owner?.name ?? null)) ?? {
      completed: 0,
      created: 0,
    };
    row.created += 1;
    team.set(person(task.owner?.name ?? null), row);
  }
  for (const event of teamCompleted) {
    const name = person(event.task.owner?.name ?? null);
    const row = team.get(name) ?? { completed: 0, created: 0 };
    row.completed += 1;
    team.set(name, row);
  }

  return {
    own: owner?.own ?? null,
    ownerMessages,
    botTurns,
    botMessages,
    botCredits: roundCredits(convertCentsToCredits(botUsage._sum.cents ?? 0n)),
    coworkerCredits: [...byCoworker]
      .map(([name, credits]) => ({ name, credits: roundCredits(credits) }))
      .sort((a, b) => b.credits - a.credits),
    team: [...team]
      .map(([name, row]) => ({ name, ...row }))
      .sort((a, b) => b.completed + b.created - (a.completed + a.created))
      .slice(0, TEAM_LIMIT),
  };
}

/** The numbers as packet lines, headed with the window they cover. */
export function activityStatsLines(
  stats: ActivityStats,
  heading: string,
  botName: string | null,
): string[] {
  const bot = botName?.trim() || "your assistant";
  const coworkerTotal = stats.coworkerCredits.reduce(
    (total, row) => total + row.credits,
    0,
  );
  const botChat = `${bot} ran ${stats.botTurns} turns and posted ${stats.botMessages} messages`;
  const lines = [
    `## ${heading}`,
    ...(stats.own
      ? [
          `- Your Tasks: ${stats.own.created} created, ${stats.own.completed} completed, ${stats.own.failed} failed (${stats.own.viaBot} completed through ${bot})`,
        ]
      : []),
    stats.ownerMessages === null
      ? `- Chat: ${botChat}`
      : `- Chat: you sent ${stats.ownerMessages} messages; ${botChat}`,
    `- Credits: ${roundCredits(stats.botCredits + coworkerTotal)} in total, ${stats.botCredits} for ${bot}${stats.coworkerCredits.length ? `, ${stats.coworkerCredits.map((row) => `${row.name} ${row.credits}`).join(", ")}` : ""}`,
  ];
  if (stats.team.length > 0)
    lines.push(
      `- Team: ${stats.team.map((row) => `${row.name} ${row.completed} completed / ${row.created} created`).join("; ")}`,
    );
  lines.push("");
  return lines;
}
