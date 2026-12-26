import type { Prisma } from "@sokosumi/database";
import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import {
  dueFollowUps,
  getSokoBotVersion,
  isCmoScheduleKey,
  parseSokoBotMemory,
  SOKO_BOT_CMO_RHYTHMS,
  SOKO_BOT_SYSTEM_SCHEDULES,
  type SokoBotCalendarEvent,
  type SokoBotInboxMessage,
  sokoBotSystemSchedulePrompt,
} from "@sokosumi/soko-bot";
import { buildChatMessagePreview } from "@sokosumi/utils";
import { getEnv } from "@/config/env";
import { computeNextRunWithMinimumInterval } from "@/helpers/cron";
import { isSharedSokoBot } from "@/helpers/soko-bot-kind";
import { databaseNow } from "@/lib/db/database-now";
import {
  createNetworkScope,
  type NetworkDb,
  networkUsesSharedSchema,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import {
  retriedTransaction,
  serializableTransaction,
} from "@/lib/db/transaction";
import { recordCoreWarning } from "@/lib/evlog";
import type { Network } from "@/lib/network";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  MAIL_TRIAGE_GUIDE,
  triagedMailLines,
  triageMail,
} from "@/lib/soko-bot/mail-triage";
import {
  foreignTasksBlock,
  memoryTasks,
  tasksIn,
} from "@/lib/soko-bot/memory-task-ownership";
import {
  type RhythmScopeBot,
  rhythmTaskScope,
} from "@/lib/soko-bot/rhythm-task-scope";
import {
  admittedTaskPreprodFilter,
  INVOLVING_DELEGATION,
} from "@/lib/soko-bot/task-involvement";
import { listChatOpenLoops } from "@/services/chat-signal-views.service";
import { connectedCalendarEvents } from "@/services/connected-calendar-events";
import { calendarPeopleBlock } from "@/services/contacts-context.service";
import { raiseBlock } from "@/services/fundraising-brief.service";
import {
  activityStats,
  activityStatsLines,
} from "@/services/soko-bot-activity-stats.service";
import {
  type BriefMeetingPrep,
  briefMeetingPrep,
} from "@/services/soko-bot-brief-meeting-prep.service";
import {
  activeIntegrationsForBot,
  fetchInboxMessages,
  withOwnerReplies,
} from "@/services/soko-bot-integrations.service";
import {
  MAX_KEPT_MESSAGES_PER_PACKET,
  ownerKeptMessages,
  triageKeptMessages,
} from "@/services/soko-bot-kept-inbox.service";
import {
  buildRhythmPacket,
  dueSoonBlock,
  RHYTHM_KEYS,
  type RhythmBot,
  rhythmInputFailed,
} from "@/services/soko-bot-rhythms.service";
import { SLACK_SOURCE } from "@/services/soko-bot-slack.service";
import {
  MAX_X_DMS_PER_PACKET,
  ownerXDms,
  triageXDms,
  X_DM_GUIDE,
} from "@/services/soko-bot-x-dms.service";

const HOUR_MS = 60 * 60 * 1_000;
const STANDUP_MAIL_LIMIT = 40;
const STALE_RUNNING_MS = 24 * HOUR_MS;
const UNANSWERED_MS = 4 * HOUR_MS;
const UNHANDLED_FAILURE_MS = 1 * HOUR_MS;
const MAX_ATTENTION = 6;
/** Older than this and it is history, not something to nudge about. */
const ATTENTION_MAX_AGE_MS = 7 * 24 * HOUR_MS;

/** Start of the bot's current local day, for the daily proactive cap. */
export function localDayStart(now: Date, timeZone: string): Date {
  return new Date(
    Temporal.Instant.fromEpochMilliseconds(now.getTime())
      .toZonedDateTimeISO(timeZone)
      .startOfDay().epochMilliseconds,
  );
}

/**
 * Built-in rhythms and the mailbox watch rest after this many days with no
 * chat. In the week to 2026-11-25, 80 of the 106 bots woken by schedules had
 * none for 14 days. The next chat wakes them again.
 */
export const SOKO_BOT_IDLE_PAUSE_DAYS = 14;

/** No chat for {@link SOKO_BOT_IDLE_PAUSE_DAYS} days, and not newly made. */
export async function isIdleSokoBot(
  sokoBotId: string,
  now: Date,
): Promise<boolean> {
  const since = new Date(
    now.getTime() - SOKO_BOT_IDLE_PAUSE_DAYS * 24 * HOUR_MS,
  );
  const [bot, chat] = await Promise.all([
    prisma.sokoBot.findUnique({
      where: { id: sokoBotId },
      select: { createdAt: true },
    }),
    prisma.sokoBotTurn.findFirst({
      where: { sokoBotId, source: "CHAT", createdAt: { gte: since } },
      select: { id: true },
    }),
  ]);
  return !!bot && bot.createdAt < since && !chat;
}

export interface ProactiveGate {
  ok: boolean;
  reason?: "paused" | "global-pause" | "daily-limit";
  usedToday: number;
  limit: number;
}

/**
 * Whether the bot may start another turn on its own right now: not paused
 * by the owner or the platform, and under its daily cap of self-started
 * turns (SCHEDULE, EVENT, INGEST) for its local day.
 */
export async function proactiveGate(sokoBotId: string): Promise<ProactiveGate> {
  // PostgreSQL time: the counted turns' createdAt is.
  const now = await databaseNow();
  const bot = await prisma.sokoBot.findUniqueOrThrow({
    where: { id: sokoBotId },
    select: {
      userId: true,
      proactivePaused: true,
      proactiveDailyLimit: true,
      ingestTimezone: true,
    },
  });
  const usedToday = await prisma.sokoBotTurn.count({
    where: {
      sokoBotId,
      createdAt: { gte: localDayStart(now, bot.ingestTimezone) },
      // Behaviour-lab turns are ours, not the owner's budget.
      clientTurnId: { not: { startsWith: "lab:" } },
      // Only what the bot decided to do by itself. A teammate mentioning it in
      // a shared room is a person asking a question, the same as the owner
      // typing one, and does not draw on the allowance for unprompted work —
      // but another bot mentioning it is a machine deciding, which is exactly
      // what this allowance is for.
      OR: [
        { source: { in: ["SCHEDULE", "EVENT", "INGEST"] } },
        { chainDepth: { gt: 0 } },
      ],
    },
  });
  const limit = bot.proactiveDailyLimit;
  if (getEnv().SOKO_BOT_PROACTIVE_PAUSED) {
    return { ok: false, reason: "global-pause", usedToday, limit };
  }
  if (bot.proactivePaused)
    return { ok: false, reason: "paused", usedToday, limit };
  if (usedToday >= limit)
    return { ok: false, reason: "daily-limit", usedToday, limit };
  return { ok: true, usedToday, limit };
}

/**
 * Creates the built-in rhythms a bot is missing; idempotent per (bot, key).
 * A shared bot gets only the rhythms with an owner-free prompt, all switched
 * off: no rhythm runs for a team until a member turns it on. A shared bot's
 * rhythms have no Requester: nobody asked for them (ADR 0057). Cuso, a shared
 * CMO bot, is the exception: hiring him asked for his rhythms, so they are on
 * and run as the member who hired him (ADR 0061).
 */
export async function ensureSystemSchedules(bot: {
  id: string;
  userId: string | null;
  /** Who hired Cuso: his rhythms run as that member. */
  createdByUserId?: string | null;
  workspaceId: string;
  ingestTimezone: string;
  versionId?: string | null;
}): Promise<void> {
  const shared = isSharedSokoBot(bot);
  const scope = createNetworkScope("mainnet");
  const existing = await (
    sharedTxAsNetworkDb(scope, scope.sharedDb) ?? scope.networkDb
  ).sokoBotSchedule.findMany({
    where: { sokoBotId: bot.id, systemKey: { not: null } },
    select: { systemKey: true },
  });
  const have = new Set(existing.map((row) => row.systemKey));
  const versionId =
    bot.versionId !== undefined
      ? bot.versionId
      : (
          await prisma.sokoBot.findUnique({
            where: { id: bot.id },
            select: { versionId: true },
          })
        )?.versionId;
  // A CMO bot runs marketing rhythms and the nightly dream, never the
  // personal stand-up and wrap. They are the work Cuso was hired for, so they
  // run on his shared bot too (ADR 0061).
  const cmo = getSokoBotVersion(versionId).profile === "cmo";
  const rhythms = cmo ? SOKO_BOT_CMO_RHYTHMS : SOKO_BOT_SYSTEM_SCHEDULES;
  for (const schedule of rhythms) {
    if (have.has(schedule.key) || "retired" in schedule) continue;
    const prompt = cmo
      ? schedule.prompt
      : sokoBotSystemSchedulePrompt(schedule, shared);
    if (prompt === null) continue;
    const nextRunAt = computeNextRunWithMinimumInterval(
      { cron: schedule.cronExpression, timezone: bot.ingestTimezone },
      60_000,
    );
    if (!nextRunAt) continue;
    // Retried on a deadlock: its foreign keys lock the bot, then the
    // Workspace, while a Project close locks them the other way round.
    const createRhythm = (tx: Prisma.TransactionClient | NetworkDb) =>
      tx.sokoBotSchedule.create({
        data: {
          network: "mainnet" satisfies Network,
          sokoBotId: bot.id,
          requestedByUserId:
            bot.userId ?? (cmo ? (bot.createdByUserId ?? null) : null),
          workspaceId: bot.workspaceId,
          name: schedule.name,
          ...(shared && !cmo ? { enabled: false } : {}),
          timezone: bot.ingestTimezone,
          cronExpression: schedule.cronExpression,
          prompt,
          systemKey: schedule.key,
          nextRunAt,
        },
      });
    const conflictMessage =
      "A Soko Bot built-in rhythm kept colliding with another write";
    await (networkUsesSharedSchema()
      ? retriedTransaction(createRhythm, conflictMessage)
      : scope.netTransaction(createRhythm, conflictMessage)
    ).catch((error: unknown) => {
      // Raced by another tick: the unique key holds.
      if (isPrismaUniqueViolation(error)) return;
      recordCoreWarning(
        {
          operation: "soko_bot_system_schedules",
          sokoBot: { id: bot.id },
          systemKey: schedule.key,
        },
        {
          message: "A Soko Bot built-in rhythm was not created",
          why: "Creating the schedule failed, or kept deadlocking with other writes after its retries",
          fix: "The next tick tries again; read the failure fields if it repeats, since the bot runs without this rhythm until then.",
          details: { failure: messageSafeErrorFields(error) },
        },
      );
    });
  }
}

/** Moves the built-in rhythms to a new timezone and recomputes their next run. */
export async function retimeSystemSchedules(
  sokoBotId: string,
  timeZone: string,
): Promise<void> {
  const scope = createNetworkScope("mainnet");
  const schedules =
    sharedTxAsNetworkDb(scope, scope.sharedDb) ?? scope.networkDb;
  const rows = await schedules.sokoBotSchedule.findMany({
    where: { sokoBotId, systemKey: { not: null } },
    select: { id: true, cronExpression: true },
  });
  for (const row of rows) {
    const nextRunAt = computeNextRunWithMinimumInterval(
      { cron: row.cronExpression, timezone: timeZone },
      60_000,
    );
    if (!nextRunAt) continue;
    await schedules.sokoBotSchedule.update({
      where: { id: row.id },
      data: { timezone: timeZone, nextRunAt },
    });
  }
}

export interface AttentionItem {
  key: string;
  taskId: string;
  name: string;
  line: string;
}

/**
 * Deterministic "needs attention" rules over the Tasks a bot follows.
 * Returns items not raised in the last 24h; call `stageSokoBotNudges` after they
 * were handed to the bot.
 */
export async function findAttentionItems(
  bot: RhythmScopeBot & {
    followWholeBoard: boolean;
    now: Date;
    cutoverAt?: Date;
  },
): Promise<AttentionItem[]> {
  await prisma.sokoBotNudge.updateMany({
    where: {
      sokoBotId: bot.id,
      state: { in: ["ACTIVE", "SNOOZED", "ACKNOWLEDGED"] },
      expiresAt: { lte: bot.now },
    },
    data: { state: "EXPIRED", pendingTurnId: null, revision: { increment: 1 } },
  });
  await prisma.sokoBotNudge.updateMany({
    where: {
      sokoBotId: bot.id,
      state: "SNOOZED",
      snoozedUntil: { lte: bot.now },
    },
    data: {
      state: "ACTIVE",
      snoozedUntil: null,
      nextCheckAt: null,
      revision: { increment: 1 },
    },
  });
  const since = new Date(bot.now.getTime() - 30 * 24 * HOUR_MS);
  const scope = rhythmTaskScope(bot);
  const { delegationWhere } =
    await admittedTaskPreprodFilter("soko_bot_proactive");
  const delegated = await prisma.sokoBotDelegation.findMany({
    where: {
      taskId: { not: null },
      createdAt: { gte: since },
      ...INVOLVING_DELEGATION,
      ...delegationWhere,
      // Work done for a teammate is the teammate's to chase, not the owner's.
      // A shared bot's work is all the team's, whoever asked.
      turn: {
        sokoBotId: bot.id,
        ...(scope.ownerUserId === null
          ? {}
          : {
              OR: [
                { askedByUserId: null },
                { askedByUserId: scope.ownerUserId },
              ],
            }),
      },
    },
    select: { taskId: true },
    distinct: ["taskId"],
  });
  const delegatedIds = delegated.flatMap((d) => (d.taskId ? [d.taskId] : []));
  const tasks = await prisma.task.findMany({
    where: {
      workspaceId: bot.workspaceId,
      archivedAt: null,
      status: { in: ["RUNNING", "INPUT_REQUIRED", "FAILED"] },
      updatedAt: {
        gte: new Date(
          Math.max(
            bot.now.getTime() - ATTENTION_MAX_AGE_MS,
            bot.cutoverAt?.getTime() ?? 0,
          ),
        ),
      },
      // Nudges stay on work this bot owns or delegated, whatever
      // `followWholeBoard` says. Following the board is for awareness — it
      // lets the bot answer when a comment names it. Sweeping every stuck or
      // failed Task in the workspace made it chase a week of other people's
      // abandoned work and, now that it can act rather than draft, restart it.
      id: { in: delegatedIds },
      ...scope.chased,
      OR: [{ assigneeSokoBotId: null }, { assigneeSokoBotId: { not: bot.id } }],
    },
    select: {
      id: true,
      name: true,
      status: true,
      assigneeId: true,
      assigneeSokoBotId: true,
      assignee: { select: { name: true } },
      assigneeSokoBot: { select: { name: true } },
      events: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { id: true, createdAt: true, status: true, sokoBotId: true },
      },
    },
    take: 100,
  });
  const candidates: AttentionItem[] = [];
  for (const task of tasks) {
    const last = task.events[0];
    const age = bot.now.getTime() - (last?.createdAt ?? bot.now).getTime();
    if (age > ATTENTION_MAX_AGE_MS) continue;
    const name = task.name ?? "Untitled task";
    const who =
      task.assignee?.name ?? task.assigneeSokoBot?.name ?? "the assignee";
    if (task.status === "RUNNING" && age > STALE_RUNNING_MS) {
      candidates.push({
        key: `stale:${task.id}:${last?.id ?? "initial"}`,
        taskId: task.id,
        name,
        line: `"${name}" (id ${task.id}) has been RUNNING with ${who} for ${Math.round(age / HOUR_MS)}h without an update.`,
      });
    } else if (task.status === "INPUT_REQUIRED" && age > UNANSWERED_MS) {
      candidates.push({
        key: `unanswered:${task.id}:${last?.id ?? "initial"}`,
        taskId: task.id,
        name,
        line: `"${name}" (id ${task.id}) has been waiting for input for ${Math.round(age / HOUR_MS)}h.`,
      });
    } else if (task.status === "FAILED" && age > UNHANDLED_FAILURE_MS) {
      candidates.push({
        key: `failed:${task.id}:${last?.id ?? "initial"}`,
        taskId: task.id,
        name,
        line: `"${name}" (id ${task.id}) FAILED ${Math.round(age / HOUR_MS)}h ago and nobody picked it up.`,
      });
    }
  }
  if (candidates.length === 0) return [];
  const recent = await prisma.sokoBotNudge.findMany({
    where: {
      sokoBotId: bot.id,
      key: { in: candidates.map((c) => c.key) },
      OR: [
        // Once per state: the key changes when the Task does. Re-asking daily
        // about an unchanged failure nagged Crypto's owner five days running
        // after they had said "Stopped".
        { lastDeliveredAt: { not: null } },
        { state: { in: ["ACKNOWLEDGED", "CANCELLED", "RESOLVED", "EXPIRED"] } },
        { state: "SNOOZED", snoozedUntil: { gt: bot.now } },
        { nextCheckAt: { gt: bot.now } },
        { pendingTurnId: { not: null } },
      ],
    },
    select: { key: true },
  });
  const cooled = new Set(recent.map((r) => r.key));
  return candidates.filter((c) => !cooled.has(c.key)).slice(0, MAX_ATTENTION);
}

export async function stageSokoBotNudges(
  sokoBotId: string,
  keys: string[],
  at: Date,
  turnId: string,
): Promise<void> {
  await serializableTransaction(async (tx) => {
    const turn = await tx.sokoBotTurn.findUnique({
      where: { id: turnId },
      select: { destinationRoomId: true },
    });
    const delivered = await tx.sokoBotDelivery.findFirst({
      where: {
        turnId,
        purpose: "FINAL",
        destinationKind: "CHAT_ROOM",
        destinationId: turn?.destinationRoomId ?? "NONE",
      },
      select: { id: true, updatedAt: true, status: true, reason: true },
    });
    const published =
      delivered?.status === "PUBLISHED" && delivered.reason !== "SILENT";
    const terminal =
      delivered &&
      ["SUPPRESSED", "BLOCKED", "DEAD_LETTER", "PUBLISHED"].includes(
        delivered.status,
      );
    const data = {
      lastAt: at,
      pendingTurnId: terminal ? null : turnId,
      ...(published
        ? { lastDeliveryId: delivered.id, lastDeliveredAt: delivered.updatedAt }
        : {}),
      ...(terminal && !published
        ? { nextCheckAt: new Date(at.getTime() + 60_000) }
        : {}),
    };
    for (const key of keys) {
      await tx.sokoBotNudge.upsert({
        where: { sokoBotId_key: { sokoBotId, key } },
        create: {
          sokoBotId,
          key,
          ...data,
          expiresAt: new Date(at.getTime() + 7 * 24 * HOUR_MS),
        },
        update: data,
      });
    }
  }, "Reminder staging collided with delivery");
}

const OPEN_LOOP_LIMIT = 8;
const OPEN_LOOP_LABEL = {
  question: "Unanswered question for you",
  decision: "Decision waiting on you",
  commitment: "Your commitment, now due",
} as const;

/**
 * The owner's open chat loops, as Jev read them: questions and decisions
 * asked of them a few hours ago and still unanswered, and their own promises
 * whose date passed. The stand-up offers to close them; it never answers in
 * the owner's name.
 */
export async function chatOpenLoopsBlock(
  bot: { userId: string | null; workspaceId: string },
  now: Date,
): Promise<string[]> {
  if (!bot.userId) return [];
  const workspace = await prisma.workspace.findUnique({
    where: { id: bot.workspaceId },
    select: { organizationId: true },
  });
  const loops = (
    await listChatOpenLoops(bot.userId, workspace?.organizationId ?? null, now)
  ).slice(0, OPEN_LOOP_LIMIT);
  if (loops.length === 0) return [];
  return [
    "## Open loops in chat",
    "Offer to help close these (draft a reply, make a Task); never reply in the owner's name.",
    ...loops.map((loop) => {
      const author =
        loop.message.senderUser?.name ??
        loop.message.senderCoworker?.name ??
        "Someone";
      const text = buildChatMessagePreview(loop.message.content, new Map())
        .replace(/\s+/g, " ")
        .slice(0, 200);
      const label =
        loop.kind === "needsYou"
          ? OPEN_LOOP_LABEL.question
          : OPEN_LOOP_LABEL[loop.kind];
      const due = loop.dueAt
        ? ` · due ${loop.dueAt.toISOString().slice(0, 10)}`
        : "";
      return `- ${label} · ${author} in ${loop.room.name}${due}: "${text}" (room ${loop.room.id}, message ${loop.message.id})`;
    }),
    "",
  ];
}

export function attentionBlock(items: AttentionItem[]): string[] {
  if (items.length === 0) return [];
  return ["## Needs attention", ...items.map((item) => `- ${item.line}`), ""];
}

/** "Follow-ups due" lines from the bot's latest memory. */
export async function followUpsBlock(
  bot: RhythmScopeBot,
  timeZone: string,
  now: Date,
): Promise<string[]> {
  const revision = await prisma.sokoBotMemoryRevision.findFirst({
    where: { sokoBotId: bot.id },
    orderBy: { version: "desc" },
    select: { markdown: true },
  });
  if (!revision) return [];
  const memory = parseSokoBotMemory(revision.markdown);
  const known = await memoryTasks([revision.markdown], bot);
  // A follow-up about a closed Task is done; one about someone else's Task
  // was never the owner's to answer.
  const due = dueFollowUps(memory.followUps, now, timeZone).filter(
    (item) =>
      !tasksIn(item.text, known).some((task) => task.closed || task.foreign),
  );
  const lines = foreignTasksBlock(known);
  if (due.length === 0) return lines;
  return [
    ...lines,
    "## Follow-ups due (from your memory)",
    ...due.map(
      (item) => `- ${item.overdue ? "overdue" : "today"}: ${item.text}`,
    ),
    "A follow-up about a Task that is no longer open is done: drop it from memory instead of raising it.",
    "A follow-up is yours and your owner's to act on: read the Task with get_task_status and tell your owner what changed. Never comment on a Task to ask its people for a status update.",
    "",
  ];
}

/** The live packet for a built-in rhythm turn. */
export async function buildSystemBeatMessage(input: {
  bot: RhythmBot & {
    coworkerId?: string | null;
    followWholeBoard: boolean;
  };
  key: string;
  prompt: string;
  now: Date;
}): Promise<{
  message: string;
  nudgeKeys: string[];
  skip?: boolean;
  meetingPrep?: BriefMeetingPrep;
}> {
  const { bot, now } = input;
  if (isCmoScheduleKey(input.key)) {
    const { buildCmoBeatPacket } = await import(
      "@/services/cmo-context.service"
    );
    const { packet, skip } = await buildCmoBeatPacket(bot.id, now, input.key);
    return {
      message: [input.prompt, "", packet].join("\n").trim(),
      nudgeKeys: [],
      ...(skip ? { skip: true } : {}),
    };
  }
  const lines: string[] = [input.prompt, ""];
  const nudgeKeys: string[] = [];
  let meetingPrep: BriefMeetingPrep | undefined;
  if (RHYTHM_KEYS.has(input.key)) {
    const packet = await buildRhythmPacket({
      key: input.key,
      bot,
      now,
      dayStart: localDayStart(now, bot.ingestTimezone),
    });
    lines.push(...packet.lines);
    return {
      message: lines.join("\n").trim(),
      nudgeKeys,
      skip: packet.skip,
    };
  }
  if (input.key === "weekly-wrap") {
    lines.push(
      ...activityStatsLines(
        await activityStats(
          bot,
          new Date(now.getTime() - 7 * 24 * HOUR_MS),
          now,
        ),
        "This week in numbers",
        bot.name ?? null,
      ),
    );
  }
  if (input.key === "standup") {
    lines.push(...(await dueSoonBlock(bot, now)));
    lines.push(
      ...(await chatOpenLoopsBlock(bot, now).catch(
        rhythmInputFailed([], bot.id, "chat_open_loops"),
      )),
    );
    lines.push(
      ...(await raiseBlock(bot, now).catch(
        rhythmInputFailed([], bot.id, "raise"),
      )),
    );
    const events: SokoBotCalendarEvent[] = [];
    for (const read of await connectedCalendarEvents.readForBot(bot.id, {
      from: new Date(now.getTime() - HOUR_MS),
      to: new Date(now.getTime() + 36 * HOUR_MS),
    })) {
      events.push(
        ...("error" in read
          ? rhythmInputFailed([], bot.id, "calendar")(read.error)
          : read.events.slice(0, 15)),
      );
    }
    if (events.length > 0) {
      lines.push(`## Calendar (${bot.ingestTimezone})`);
      for (const event of events.slice(0, 15)) {
        const when = event.allDay
          ? "all day"
          : new Intl.DateTimeFormat("en-GB", {
              timeZone: bot.ingestTimezone,
              weekday: "short",
              hour: "2-digit",
              minute: "2-digit",
            }).format(new Date(event.startsAt));
        const listed = event.attendees.slice(0, 12);
        const extra = event.attendees.length - listed.length;
        lines.push(
          `- ${when}: ${event.title}${listed.length ? ` · with ${listed.join(", ")}${extra > 0 ? ` (+${extra} more)` : ""}` : ""} [${event.provider}:${event.id}]`,
        );
      }
      lines.push("");
      lines.push(
        ...(await calendarPeopleBlock({
          workspaceId: bot.workspaceId,
          attendees: events.slice(0, 15).flatMap((event) => event.attendees),
          timeZone: bot.ingestTimezone,
        }).catch(rhythmInputFailed([], bot.id, "calendar_people"))),
      );
    }
    const dayStart = localDayStart(now, bot.ingestTimezone);
    meetingPrep =
      (await briefMeetingPrep(
        bot,
        now,
        localDayStart(
          new Date(dayStart.getTime() + 30 * HOUR_MS),
          bot.ingestTimezone,
        ),
      ).catch(rhythmInputFailed(null, bot.id, "meeting_prep"))) ?? undefined;
    lines.push(...(meetingPrep?.lines ?? []));
    const mail: SokoBotInboxMessage[] = [];
    const dayAgo = new Date(now.getTime() - 24 * HOUR_MS);
    for (const integration of await activeIntegrationsForBot(bot.id, "email")) {
      const received = await fetchInboxMessages(integration, {
        since: dayAgo,
        limit: STANDUP_MAIL_LIMIT,
      }).catch(rhythmInputFailed([], bot.id, "mail"));
      mail.push(...(await withOwnerReplies(integration, received, dayAgo)));
    }
    if (mail.length > 0) {
      const triage = await triageMail({
        sokoBotId: bot.id,
        mail: mail.slice(0, STANDUP_MAIL_LIMIT),
        source: "standup",
      });
      triage.log.emit();
      lines.push(
        `The mail below is from the last 24 hours. ${MAIL_TRIAGE_GUIDE}`,
        "",
        ...triagedMailLines({
          timeZone: bot.ingestTimezone,
          mail: triage.mail,
          limit: STANDUP_MAIL_LIMIT,
        }),
      );
    }
    const version = bot.userId
      ? await prisma.sokoBot.findUnique({
          where: { id: bot.id },
          select: { versionId: true },
        })
      : null;
    const xDms = await ownerXDms(
      { ...bot, versionId: version?.versionId ?? null },
      { briefing: true, since: dayAgo },
    );
    const xMessages = await triageXDms(bot.id, xDms.messages, "standup");
    if (xMessages.length > 0)
      lines.push(
        X_DM_GUIDE,
        "",
        ...triagedMailLines({
          timeZone: bot.ingestTimezone,
          mail: xMessages,
          limit: MAX_X_DMS_PER_PACKET,
          title: "X direct messages",
        }),
      );
    const slack = await ownerKeptMessages(
      SLACK_SOURCE,
      { ...bot, versionId: version?.versionId ?? null },
      { briefing: true, since: dayAgo },
    );
    const slackMessages = await triageKeptMessages(
      SLACK_SOURCE,
      bot.id,
      slack.messages,
      "standup",
    );
    if (slackMessages.length > 0)
      lines.push(
        SLACK_SOURCE.guide,
        "",
        ...triagedMailLines({
          timeZone: bot.ingestTimezone,
          mail: slackMessages,
          limit: MAX_KEPT_MESSAGES_PER_PACKET,
          title: SLACK_SOURCE.title,
        }),
      );
  }
  {
    const items = await findAttentionItems({ ...bot, now });
    lines.push(...attentionBlock(items));
    nudgeKeys.push(...items.map((item) => item.key));
  }
  const { visible, own: ownTasks, notOwn: notOwnTasks } = rhythmTaskScope(bot);
  const open = await prisma.task.findMany({
    where: {
      workspaceId: bot.workspaceId,
      archivedAt: null,
      status: { notIn: ["COMPLETED", "CANCELED"] },
      OR: ownTasks,
      AND: [visible],
    },
    select: {
      id: true,
      name: true,
      status: true,
      assigneeSokoBotId: true,
      assignee: { select: { name: true } },
      assigneeUser: { select: { name: true } },
      assigneeSokoBot: { select: { name: true } },
    },
    orderBy: { updatedAt: "desc" },
    take: 12,
  });
  if (open.length > 0) {
    lines.push("## Your open Tasks");
    for (const task of open) {
      lines.push(
        `- ${task.status} · "${task.name ?? "Untitled task"}" (id ${task.id}) · ${openTaskHolder(task, bot.id, isSharedSokoBot(bot))}`,
      );
    }
    lines.push("");
  }
  if (input.key === "standup") {
    const team = await prisma.task.findMany({
      where: {
        workspaceId: bot.workspaceId,
        archivedAt: null,
        updatedAt: { gte: new Date(now.getTime() - 24 * HOUR_MS) },
        AND: [visible, ...notOwnTasks],
      },
      select: {
        name: true,
        status: true,
        owner: { select: { name: true } },
        assignee: { select: { name: true } },
      },
      orderBy: { updatedAt: "desc" },
      take: 8,
    });
    if (team.length > 0) {
      lines.push("## Team activity (last 24h)");
      for (const task of team) {
        lines.push(
          `- ${task.owner?.name ?? "A teammate"} · ${task.status} · "${task.name ?? "Untitled task"}"${task.assignee ? ` · with ${task.assignee.name}` : ""}`,
        );
      }
      lines.push("");
    }
  }
  lines.push(...(await followUpsBlock(bot, bot.ingestTimezone, now)));
  return {
    message: lines.join("\n").trim(),
    nudgeKeys,
    ...(meetingPrep ? { meetingPrep } : {}),
  };
}

/** Called inside the runtime mutation transaction, after owner authority checks. */
export async function manageSokoBotReminder(
  tx: Prisma.TransactionClient,
  input: {
    sokoBotId: string;
    key: string;
    action: "ACKNOWLEDGE" | "SNOOZE" | "CANCEL";
    revision: number;
    snoozedUntil?: string;
  },
  now = new Date(),
) {
  const until = input.snoozedUntil ? new Date(input.snoozedUntil) : null;
  if (
    input.action === "SNOOZE" &&
    (!until ||
      until <= now ||
      until.getTime() > now.getTime() + 30 * 24 * HOUR_MS)
  ) {
    return {
      applied: false,
      reason: "Snooze must end within the next 30 days.",
    };
  }
  const changed = await tx.sokoBotNudge.updateMany({
    where: {
      sokoBotId: input.sokoBotId,
      key: input.key,
      revision: input.revision,
      state: { in: ["ACTIVE", "ACKNOWLEDGED", "SNOOZED"] },
    },
    data: {
      state:
        input.action === "ACKNOWLEDGE"
          ? "ACKNOWLEDGED"
          : input.action === "SNOOZE"
            ? "SNOOZED"
            : "CANCELLED",
      ...(input.action === "ACKNOWLEDGE" ? { acknowledgedAt: now } : {}),
      snoozedUntil: input.action === "SNOOZE" ? until : null,
      nextCheckAt: input.action === "SNOOZE" ? until : null,
      revision: { increment: 1 },
    },
  });
  const reminder =
    changed.count === 1
      ? await tx.sokoBotNudge.findUnique({
          where: {
            sokoBotId_key: { sokoBotId: input.sokoBotId, key: input.key },
          },
          select: { id: true },
        })
      : null;
  return {
    id: reminder?.id ?? null,
    applied: changed.count === 1,
    key: input.key,
    revision: input.revision + (changed.count === 1 ? 1 : 0),
  };
}

/**
 * Who does an open Task. An unassigned one is its owner's own work: Jarvis
 * read "READY · <task>" as work waiting for him and gave it to a Coworker.
 */
export function openTaskHolder(
  task: {
    assigneeSokoBotId: string | null;
    assignee: { name: string | null } | null;
    assigneeUser: { name: string | null } | null;
    assigneeSokoBot: { name: string | null } | null;
  },
  sokoBotId: string,
  shared: boolean,
): string {
  if (task.assigneeSokoBotId === sokoBotId) return "assigned to you";
  const holder =
    task.assignee?.name ??
    task.assigneeUser?.name ??
    task.assigneeSokoBot?.name;
  if (holder) return `with ${holder}`;
  return shared
    ? "unassigned: the team's, not yours to hand out"
    : "unassigned: your owner's own work, not yours to hand out";
}
