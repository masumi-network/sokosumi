import type { Prisma, SokoBotScheduleRunStatus } from "@sokosumi/database";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { CronDate, type CronExpression } from "cron-parser";

import { LIMITS } from "@/config/constants";
import { getEnv } from "@/config/env";
import { visibleSokoBotWhere } from "@/helpers/visible-soko-bots";
import {
  createNetworkScope,
  type NetworkScope,
  sharedTxAsNetworkDb,
} from "@/lib/db/network-scope";
import {
  countEffectiveRuns,
  type EffectiveRun,
  iterateEffectiveRuns,
  prepareScheduleCron,
} from "@/lib/soko-bot/schedule-run-changes";
import { sokoBotRunCalendarItemSchema } from "@/schemas/workspace-calendar.schema";
import { RUN_HORIZON_MS } from "@/services/task-schedule-runs.service";

import {
  type CalendarEntry,
  type CalendarReader,
  calendarEntrySource,
  calendarPerson,
  pageInMemory,
} from "./read-shared.js";

const RUN_STATE = {
  PENDING: "running",
  CLAIMED: "running",
  RUNNING: "running",
  COMPLETED: "done",
  FAILED: "failed",
  DEAD_LETTER: "failed",
} as const satisfies Record<SokoBotScheduleRunStatus, string>;

// Schedules are Mainnet's: the admin console and the Calendar read Mainnet's schedule tables.
function mainnetScope(): NetworkScope {
  return createNetworkScope("mainnet");
}

const SCHEDULE_FIELDS = {
  id: true,
  name: true,
  enabled: true,
  timezone: true,
  cronExpression: true,
  runOnce: true,
  nextRunAt: true,
  runChanges: { select: { originalAt: true, scheduledAt: true } },
} as const satisfies Prisma.SokoBotScheduleSelect;

const BOT_FIELDS = {
  id: true,
  name: true,
  userId: true,
  projectId: true,
  versionId: true,
  status: true,
  proactivePaused: true,
  project: { select: { name: true } },
  user: { select: { id: true, name: true, image: true } },
  createdByUser: { select: { id: true, name: true, image: true } },
} as const satisfies Prisma.SokoBotSelect;

/**
 * Split layout: the bots the member may see from the shared side, then
 * Mainnet's schedules of those bots, each joined to its bot: the object the
 * relation read returns on today's layout. Unordered, as that read is.
 */
async function readSchedulesOnSplit(
  scope: NetworkScope,
  { workspaceId, userId, options }: Parameters<CalendarReader>[0],
) {
  const bots = await scope.sharedDb.sokoBot.findMany({
    where: visibleSokoBotWhere(userId, workspaceId, options),
    select: BOT_FIELDS,
  });
  if (bots.length === 0) return [];
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  const schedules = await scope.networkDb.sokoBotSchedule.findMany({
    where: {
      workspaceId,
      systemKey: null,
      taskId: null,
      jobId: null,
      sokoBotId: { in: [...byId.keys()] },
    },
    select: { ...SCHEDULE_FIELDS, sokoBotId: true },
  });
  return schedules.map(({ sokoBotId, ...schedule }) => ({
    ...schedule,
    // The read names only these bots' ids.
    sokoBot: byId.get(sokoBotId) as (typeof bots)[number],
  }));
}

/**
 * Soko Bot schedule runs the member may see: the ones still to come, from
 * `nextRunAt` and the cron, and the ones that already ran, from their run
 * rows (kept for a week). Only schedules a member or the bot set up; built-in
 * rhythms and schedules that follow a Task or Job are housekeeping. Runs to
 * come leave out a bot the runner would skip: paused by an admin or the
 * runtime, by its owner, or by the platform kill switch.
 *
 * Runs still to come in the next 90 days, the Task Schedule planning window,
 * can be moved, skipped or restored (`canChange`); a recurring schedule's
 * moved and skipped runs come from its run changes, exactly as the scheduler
 * fires them. Cuso's schedules are CMO's and stay read-only, as on his
 * console.
 *
 * A schedule may fire every minute, so each one is walked from the page's
 * cursor and only as far as one page can use; later pages continue the walk.
 * Large pages count the whole range separately from that walk. Smaller
 * pages keep the historical total of at most `limit + 2` runs per schedule.
 */
export const readSokoBot: CalendarReader = async (ctx) => {
  const { workspaceId, userId, query, options } = ctx;
  const scope = mainnetScope();
  const net = sharedTxAsNetworkDb(scope, scope.sharedDb);
  const schedules = net
    ? await net.sokoBotSchedule.findMany({
        where: {
          workspaceId,
          systemKey: null,
          taskId: null,
          jobId: null,
          sokoBot: visibleSokoBotWhere(userId, workspaceId, options),
        },
        select: { ...SCHEDULE_FIELDS, sokoBot: { select: BOT_FIELDS } },
      })
    : await readSchedulesOnSplit(scope, ctx);
  if (schedules.length === 0) return { items: [], total: 0 };

  const from = query.cursor
    ? new Date(
        Math.max(query.from.getTime(), Date.parse(query.cursor.scheduledAt)),
      )
    : query.from;
  const now = new Date();
  const horizon = new Date(now.getTime() + RUN_HORIZON_MS);
  const killSwitch = getEnv().SOKO_BOT_PROACTIVE_PAUSED;
  const byId = new Map(schedules.map((schedule) => [schedule.id, schedule]));
  const largePage = query.limit > LIMITS.MAX_PAGINATION_LIMIT;
  const scheduleId = { in: [...byId.keys()] };
  const runs = (sharedTxAsNetworkDb(scope, scope.sharedDb) ?? scope.networkDb)
    .sokoBotScheduleRun;
  // A page holds at most `limit` entries after the cursor, plus every
  // schedule's entry at the cursor's own time.
  const take = query.limit + 1 + schedules.length;
  const pastRuns = await runs.findMany({
    where: {
      scheduleId,
      scheduledFor: { gte: from, lt: query.to },
    },
    orderBy: [{ scheduledFor: "asc" }, { scheduleId: "asc" }],
    take,
    select: { scheduleId: true, scheduledFor: true, status: true },
  });
  const pastTotal =
    largePage && (from > query.from || pastRuns.length === take)
      ? await runs.count({
          where: {
            scheduleId,
            scheduledFor: { gte: query.from, lt: query.to },
          },
        })
      : pastRuns.length;

  function entry(
    schedule: (typeof schedules)[number],
    { at, originalAt }: EffectiveRun,
    runState: "upcoming" | "running" | "done" | "failed",
  ): CalendarEntry {
    const bot = schedule.sokoBot;
    const shared = bot.userId === null;
    const cuso =
      bot.projectId !== null &&
      bot.versionId !== null &&
      CMO_SOKO_BOT_VERSION_IDS.includes(bot.versionId);
    return sokoBotRunCalendarItemSchema.parse({
      kind: "sokoBotRun",
      automation: true,
      id: `sokobot:${schedule.id}:${at.toISOString()}`,
      scheduledAt: at.toISOString(),
      scheduleId: schedule.id,
      name: schedule.name,
      sokoBotId: bot.id,
      botName: bot.name,
      shared,
      projectName: bot.project?.name ?? null,
      runState,
      originalAt: originalAt.toISOString(),
      canChange: runState === "upcoming" && !cuso && at > now && at <= horizon,
      ...calendarEntrySource({ workspaceId, projectId: bot.projectId }),
      // A personal bot runs for its owner; a shared one for whoever set it up.
      person: calendarPerson(bot.user ?? bot.createdByUser),
    });
  }

  const running = killSwitch
    ? []
    : schedules
        .filter(
          (schedule) =>
            schedule.enabled &&
            schedule.nextRunAt < query.to &&
            schedule.sokoBot.status !== "PAUSED" &&
            !schedule.sokoBot.proactivePaused,
        )
        .map((schedule) => ({
          ...schedule,
          expression:
            largePage && !schedule.runOnce
              ? prepareScheduleCron(schedule, query.from)
              : undefined,
        }));
  const upcoming = upcomingRuns(
    running,
    from,
    query.to,
    // The walk includes runs at the cursor's own time, which the page then
    // drops; one more than a page beyond them tells whether another page
    // follows.
    query.limit + 1,
    query.from,
  ).map(({ schedule, run }) => entry(schedule, run, "upcoming"));
  const upcomingTotal = running.reduce((sum, schedule) => {
    if (schedule.expression === undefined) {
      return (
        sum +
        runTimes(
          schedule,
          largePage ? query.from : from,
          query.to,
          query.limit + 2,
        ).length
      );
    }
    return (
      sum +
      countEffectiveRuns(
        schedule.expression,
        schedule.timezone,
        schedule.runChanges,
        runsAfter(schedule, query.from),
        query.to,
      )
    );
  }, 0);
  const past = pastRuns.flatMap((run) => {
    const schedule = byId.get(run.scheduleId);
    return schedule
      ? [
          entry(
            schedule,
            // History keeps the time a run fired, not the cron time it had.
            { at: run.scheduledFor, originalAt: run.scheduledFor },
            RUN_STATE[run.status],
          ),
        ]
      : [];
  });
  return {
    items: pageInMemory([...past, ...upcoming], ctx).items,
    total: pastTotal + upcomingTotal,
  };
};

/**
 * The runs of every schedule in [from, to), in page order (time, then
 * schedule), until `after` runs fall later than `from` and the time of the
 * last one is complete. Each schedule's runs are computed only as the merge
 * reaches them, so a page costs about its own size, not a page per schedule.
 */
export function upcomingRuns<S extends RunTimesSchedule & { id: string }>(
  schedules: readonly S[],
  from: Date,
  to: Date,
  after: number,
  rangeStart = from,
): { schedule: S; run: EffectiveRun }[] {
  const heads = schedules.flatMap((schedule) => {
    const runs = iterateRunTimes(schedule, from, to, rangeStart);
    const first = runs.next();
    return first.done ? [] : [{ schedule, runs, run: first.value }];
  });
  const out: { schedule: S; run: EffectiveRun }[] = [];
  let later = 0;
  while (heads.length > 0) {
    let min = 0;
    for (let i = 1; i < heads.length; i++) {
      const a = heads[i]!;
      const b = heads[min]!;
      const byTime = a.run.at.getTime() - b.run.at.getTime();
      if (byTime < 0 || (byTime === 0 && a.schedule.id < b.schedule.id)) {
        min = i;
      }
    }
    const head = heads[min]!;
    const last = out[out.length - 1];
    if (
      later >= after &&
      last &&
      head.run.at.getTime() > last.run.at.getTime()
    ) {
      break;
    }
    out.push({ schedule: head.schedule, run: head.run });
    if (head.run.at > from) later++;
    const next = head.runs.next();
    if (next.done) heads.splice(min, 1);
    else head.run = next.value;
  }
  return out;
}

interface RunTimesSchedule {
  cronExpression: string;
  timezone: string;
  runOnce: boolean;
  nextRunAt: Date;
  runChanges: { originalAt: Date; scheduledAt: Date | null }[];
  expression?: CronExpression | null;
}

/**
 * The schedule's first `max` runs in [from, to), as the scheduler fires
 * them: `nextRunAt` itself, even when moved off the cron, then the runs after
 * it with their moves and skips. A one-time schedule runs at `nextRunAt` only.
 */
export function runTimes(
  schedule: RunTimesSchedule,
  from: Date,
  to: Date,
  max: number,
): EffectiveRun[] {
  const runs: EffectiveRun[] = [];
  if (max <= 0) return runs;
  for (const run of iterateRunTimes(schedule, from, to)) {
    runs.push(run);
    if (runs.length >= max) break;
  }
  return runs;
}

/** `runTimes` one run at a time. */
function* iterateRunTimes(
  schedule: RunTimesSchedule,
  from: Date,
  to: Date,
  rangeStart = from,
): Generator<EffectiveRun, void, undefined> {
  const first = schedule.nextRunAt;
  if (schedule.runOnce) {
    if (first >= from && first < to) yield { at: first, originalAt: first };
    return;
  }
  let after = runsAfter(schedule, from);
  if (schedule.expression && from > rangeStart) {
    const day = new CronDate(from, schedule.timezone);
    if (day.isDstTransitionDay()) {
      // Replaying the transition keeps a cursor inside a clock change from
      // introducing a cron time that the first page's walk skipped.
      day.setStartOfDay();
      after = runsAfter(
        schedule,
        new Date(Math.max(rangeStart.getTime(), day.getTime())),
      );
    }
  }
  for (const run of iterateEffectiveRuns(
    schedule,
    schedule.runChanges,
    after,
    to,
    undefined,
    schedule.expression,
  )) {
    if (run.at >= from) yield run;
  }
}

function runsAfter(schedule: RunTimesSchedule, from: Date): Date {
  return new Date(Math.max(from.getTime(), schedule.nextRunAt.getTime()) - 1);
}
