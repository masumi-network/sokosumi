import type { Prisma, SokoBotScheduleRunStatus } from "@sokosumi/database";
import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { CronDate, type CronExpression } from "cron-parser";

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
  type CalendarDay,
  calendarDayStart,
  calendarDays,
  calendarTimeZone,
} from "./read-days.js";
import {
  type CalendarCursor,
  type CalendarEntry,
  type CalendarReader,
  calendarEntrySource,
  calendarPerson,
  collapseRunsByDay,
  compareEntries,
  idFilterAtCursorTime,
  layerPage,
  NO_ENTRIES,
  pageInMemory,
  readWithCalendarTotal,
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
 * The first page counts the whole range separately from that walk.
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
  if (schedules.length === 0) return NO_ENTRIES;

  const position = query.cursor;
  const from = position
    ? new Date(Math.max(query.from.getTime(), Date.parse(position.scheduledAt)))
    : query.from;
  const now = new Date();
  const horizon = new Date(now.getTime() + RUN_HORIZON_MS);
  const killSwitch = getEnv().SOKO_BOT_PROACTIVE_PAUSED;
  const byId = new Map(schedules.map((schedule) => [schedule.id, schedule]));
  const scheduleId = { in: [...byId.keys()] };
  const runs = (net ?? scope.networkDb).sokoBotScheduleRun;
  const baseWhere = {
    scheduleId,
    scheduledFor: { gte: query.from, lt: query.to },
  };
  const historySelect = {
    scheduleId: true,
    scheduledFor: true,
    status: true,
  } as const;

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
          expression: schedule.runOnce
            ? undefined
            : prepareScheduleCron(schedule, query.from),
        }));

  function historyEntry(run: {
    scheduleId: string;
    scheduledFor: Date;
    status: SokoBotScheduleRunStatus;
  }) {
    const schedule = byId.get(run.scheduleId);
    if (!schedule) return [];
    return [
      entry(
        schedule,
        // History keeps the time a run fired, not the cron time it had.
        { at: run.scheduledFor, originalAt: run.scheduledFor },
        RUN_STATE[run.status],
      ),
    ];
  }

  if (query.collapse === "day") {
    const timeZone = calendarTimeZone(query.timeZone);
    const countTotal = ctx.countTotal !== false;
    const start = new Date(
      Math.max(
        query.from.getTime(),
        calendarDayStart(from, timeZone).getTime(),
      ),
    );
    const rangeDays = [
      ...calendarDays(countTotal ? query.from : start, query.to, timeZone),
    ];
    const legacy = ctx.legacyFoldFrom;
    const earliestBySchedule = new Map(
      schedules.map(({ id }) => [id, earliestFoldRun(start, id, legacy)]),
    );
    const past = await readHistoryDays(scope, rangeDays, earliestBySchedule);
    const groups = new Map<
      string,
      { first?: CalendarEntry; parts: (() => CalendarEntry)[] }
    >();
    function add(
      scheduleId: string,
      date: string,
      first?: CalendarEntry,
      withCount?: () => CalendarEntry,
    ) {
      const key = `${scheduleId}:${date}`;
      const group = groups.get(key) ?? { parts: [] };
      if (first && (!group.first || compareEntries(first, group.first) < 0))
        group.first = first;
      if (withCount) group.parts.push(withCount);
      groups.set(key, group);
    }
    for (const run of past) {
      const [item] = run.count ? historyEntry(run) : [];
      add(
        run.scheduleId,
        run.date,
        item,
        item ? () => ({ ...item, count: run.count }) : undefined,
      );
    }
    for (const day of rangeDays) {
      for (const schedule of running) {
        const shownFrom = new Date(
          Math.max(
            earliestBySchedule.get(schedule.id)!.getTime(),
            day.from.getTime(),
          ),
        );
        const first =
          shownFrom < day.to
            ? iterateRunTimes(schedule, shownFrom, day.to, query.from).next()
                .value
            : undefined;
        if (first) {
          const item = entry(schedule, first, "upcoming");
          add(schedule.id, day.date, item, () => ({
            ...item,
            count: countRunTimes(schedule, shownFrom, day.to, query.from),
          }));
        } else if (
          countTotal &&
          shownFrom > day.from &&
          !iterateRunTimes(schedule, day.from, day.to, query.from).next().done
        ) {
          add(schedule.id, day.date);
        }
      }
    }
    const candidates = [...groups.values()]
      .flatMap(({ first, parts }) =>
        first && (!position || compareEntries(first, position) > 0)
          ? [{ first, parts }]
          : [],
      )
      .sort((a, b) => compareEntries(a.first, b.first))
      .slice(0, query.limit + 1);
    const items = collapseRunsByDay(
      candidates
        .flatMap(({ parts }) => parts.map((part) => part()))
        .sort(compareEntries),
      timeZone,
    );
    return layerPage(items, query.limit, countTotal ? groups.size : 0);
  }

  const pastCursor = position && historyCursor(position);
  const [pastRuns, pastTotal] = await readWithCalendarTotal(
    runs.findMany({
      where: pastCursor ? { ...baseWhere, AND: [pastCursor] } : baseWhere,
      orderBy: [{ scheduledFor: "asc" }, { scheduleId: "asc" }],
      take: query.limit + 1,
      select: historySelect,
    }),
    () => runs.count({ where: baseWhere }),
    ctx,
  );
  const upcoming = upcomingRuns(
    running,
    from,
    query.to,
    query.limit + 1,
    query.from,
  ).map(({ schedule, run }) => entry(schedule, run, "upcoming"));
  return {
    ...pageInMemory([...pastRuns.flatMap(historyEntry), ...upcoming], ctx),
    total:
      pastTotal +
      (ctx.countTotal === false
        ? 0
        : running.reduce(
            (sum, schedule) =>
              sum + countRunTimes(schedule, query.from, query.to, query.from),
            0,
          )),
  };
};

interface HistoryDay {
  scheduleId: string;
  date: string;
  scheduledFor: Date;
  status: SokoBotScheduleRunStatus;
  count: number;
}

async function readHistoryDays(
  scope: NetworkScope,
  days: readonly CalendarDay[],
  earliestBySchedule: ReadonlyMap<string, Date>,
) {
  const bounds = JSON.stringify(days);
  const starts = JSON.stringify(
    [...earliestBySchedule].map(([id, start]) => ({ id, start })),
  );
  return scope.networkDb.$queryRaw<HistoryDay[]>`
    WITH range_runs AS (
      SELECT r."scheduleId", d.date, r."scheduledFor", r.status,
        r."scheduledFor" >= (s.start AT TIME ZONE 'UTC') AS shown
      FROM jsonb_to_recordset(${bounds}::jsonb) d(date text, "from" timestamptz, "to" timestamptz)
      JOIN ${scope.networkTable("soko_bot_schedule_run")} r
        ON r."scheduledFor" >= (d."from" AT TIME ZONE 'UTC')
        AND r."scheduledFor" < (d."to" AT TIME ZONE 'UTC')
      JOIN jsonb_to_recordset(${starts}::jsonb) s(id uuid, start timestamptz)
        ON r."scheduleId" = s.id
    )
    SELECT DISTINCT ON ("scheduleId", date) "scheduleId", date, "scheduledFor", status::text AS status,
      (COUNT(*) FILTER (WHERE shown) OVER (PARTITION BY "scheduleId", date))::int AS count
    FROM range_runs
    ORDER BY "scheduleId", date, shown DESC, "scheduledFor"
  `;
}

function earliestFoldRun(
  start: Date,
  scheduleId: string,
  legacy: CalendarCursor | undefined,
): Date {
  if (!legacy) return start;
  const time = Date.parse(legacy.scheduledAt);
  const id = `sokobot:${scheduleId}:${legacy.scheduledAt}`;
  return new Date(Math.max(start.getTime(), time + (id <= legacy.id ? 1 : 0)));
}

function historyCursor(
  position: CalendarCursor,
): Prisma.SokoBotScheduleRunWhereInput {
  const at = new Date(position.scheduledAt);
  const atCursorTime = idFilterAtCursorTime("sokobot:", position);
  return {
    OR: [
      { scheduledFor: { gt: at } },
      ...(atCursorTime
        ? [
            {
              scheduledFor: at,
              ...(atCursorTime.id ? { scheduleId: atCursorTime.id } : {}),
            },
          ]
        : []),
    ],
  };
}

function countRunTimes(
  schedule: RunTimesSchedule,
  from: Date,
  to: Date,
  rangeStart: Date,
): number {
  if (schedule.runOnce)
    return Number(schedule.nextRunAt >= from && schedule.nextRunAt < to);
  if (
    from > rangeStart &&
    new CronDate(from, schedule.timezone).isDstTransitionDay()
  ) {
    let total = 0;
    for (const _run of iterateRunTimes(schedule, from, to, rangeStart)) total++;
    return total;
  }
  return countEffectiveRuns(
    schedule.expression ?? null,
    schedule.timezone,
    schedule.runChanges,
    runsAfter(schedule, from),
    to,
  );
}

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
