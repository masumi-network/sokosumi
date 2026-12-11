import {
  CronDate,
  type CronExpression,
  CronExpressionParser,
} from "cron-parser";

import { computeNextRun } from "@/helpers/cron";

/**
 * One run of a recurring schedule moved (`scheduledAt`) or skipped (null).
 * `originalAt` is the cron time it had.
 */
export interface ScheduleRunChange {
  originalAt: Date;
  scheduledAt: Date | null;
}

interface CronSchedule {
  cronExpression: string;
  timezone: string;
}

/** A run as it fires: at `at`, for the cron time `originalAt`. */
export interface EffectiveRun {
  at: Date;
  originalAt: Date;
}

export function prepareScheduleCron(
  schedule: CronSchedule & { id: string },
  from: Date,
): CronExpression | null {
  try {
    return CronExpressionParser.parse(schedule.cronExpression, {
      currentDate: from,
      tz: schedule.timezone,
      hashSeed: schedule.id,
    });
  } catch {
    return null;
  }
}

function nextCronDate(
  expression: CronExpression,
  timezone: string,
  after: Date,
) {
  try {
    // Reset the DST state just as computeNextRun does when it reparses.
    expression.reset(after);
    const next = expression.next();
    if (next.getTime() > after.getTime()) return next;

    // On a partial-hour clock rollback, cron-parser can step backward.
    // Check actual instants through the repeated interval before resuming.
    const end = after.getTime() + HOUR_MS;
    let time = Math.floor(after.getTime() / SECOND_MS) * SECOND_MS + SECOND_MS;
    for (; time <= end; time += SECOND_MS) {
      const date = new Date(time);
      if (expression.includesDate(date)) return new CronDate(date, timezone);
    }
    expression.reset(new Date(time - SECOND_MS));
    const resumed = expression.next();
    return resumed.getTime() > end ? resumed : null;
  } catch {
    return null;
  }
}

/**
 * The runs of a recurring schedule strictly after `after`, in time order, at
 * most `max`, before `to`: every cron time with no change, plus every moved
 * run where it now fires. A skipped cron time fires never; a moved one only
 * at its new time. The scheduler and the Calendar both read runs through
 * here, so what the Calendar shows is what fires.
 *
 * `firstCron` is the first cron time after `after` when the caller already
 * has it.
 */
export function effectiveRuns(
  schedule: CronSchedule,
  changes: readonly ScheduleRunChange[],
  after: Date,
  to: Date,
  max: number,
  firstCron?: Date | null,
): EffectiveRun[] {
  const runs: EffectiveRun[] = [];
  if (max <= 0) return runs;
  for (const run of iterateEffectiveRuns(
    schedule,
    changes,
    after,
    to,
    firstCron,
  )) {
    runs.push(run);
    if (runs.length >= max) break;
  }
  return runs;
}

/**
 * `effectiveRuns` one run at a time, so a caller merging many schedules
 * computes only the runs it keeps. A moved run comes before a cron run at the
 * same time.
 */
export function* iterateEffectiveRuns(
  schedule: CronSchedule,
  changes: readonly ScheduleRunChange[],
  after: Date,
  to: Date,
  firstCron?: Date | null,
  expression?: CronExpression | null,
): Generator<EffectiveRun, void, undefined> {
  const changed = new Set(changes.map((change) => change.originalAt.getTime()));
  const moved: EffectiveRun[] = changes
    .flatMap((change) =>
      isMovedIntoRange(change, after, to)
        ? [{ at: change.scheduledAt, originalAt: change.originalAt }]
        : [],
    )
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  let next = 0;
  const nextCron = (from: Date) =>
    expression === undefined
      ? computeNextRun({
          cron: schedule.cronExpression,
          timezone: schedule.timezone,
          from,
        })
      : (expression &&
          nextCronDate(expression, schedule.timezone, from)?.toDate()) ||
        null;
  let cron = firstCron !== undefined ? firstCron : nextCron(after);
  while (cron && cron < to) {
    if (!changed.has(cron.getTime())) {
      while (next < moved.length && moved[next]!.at <= cron) {
        yield moved[next++]!;
      }
      yield { at: cron, originalAt: cron };
    }
    cron = nextCron(cron);
  }
  while (next < moved.length) yield moved[next++]!;
}

function isMovedIntoRange(
  change: ScheduleRunChange,
  after: Date,
  to: Date,
): change is ScheduleRunChange & { scheduledAt: Date } {
  return (
    change.scheduledAt !== null &&
    change.scheduledAt > after &&
    change.scheduledAt < to
  );
}

const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Count the same runs as iterateEffectiveRuns without visiting every cron tick. */
export function countEffectiveRuns(
  expression: CronExpression | null,
  timezone: string,
  changes: readonly ScheduleRunChange[],
  after: Date,
  to: Date,
): number {
  let total = changes.filter((change) =>
    isMovedIntoRange(change, after, to),
  ).length;
  if (!expression) return total;

  const { hour, minute, second } = expression.fields;
  const hours: readonly number[] = hour.values;
  const minutes: readonly number[] = minute.values;
  const seconds = second.values;
  const lastTime =
    hours.at(-1)! * HOUR_MS +
    minutes.at(-1)! * MINUTE_MS +
    seconds.at(-1)! * SECOND_MS;

  function countBefore(time: number): number {
    const h = Math.floor(time / HOUR_MS);
    const m = Math.floor((time % HOUR_MS) / MINUTE_MS);
    const s = (time % MINUTE_MS) / SECOND_MS;
    const earlierHours = hours.filter((hour) => hour < h).length;
    const earlierMinutes = hours.includes(h)
      ? minutes.filter((minute) => minute < m).length
      : 0;
    const earlierSeconds =
      hours.includes(h) && minutes.includes(m)
        ? seconds.filter((second) => second < s).length
        : 0;
    return (
      (earlierHours * minutes.length + earlierMinutes) * seconds.length +
      earlierSeconds
    );
  }

  const changed = new Set(changes.map((change) => change.originalAt.getTime()));
  const originals = [...changed].sort((a, b) => a - b);
  let changeIndex = 0;
  let from = after;
  for (;;) {
    const first = nextCronDate(expression, timezone, from);
    if (!first || first.getTime() >= to.getTime()) return total;
    const at = first.getTime();
    if (first.isDstTransitionDay()) {
      if (!changed.has(at)) total++;
      from = first.toDate();
      continue;
    }

    // On a day with a constant offset, cron's first match establishes that
    // the date is eligible. Every subsequent time in the fields then matches.
    first.setStartOfDay();
    const midnight = first.getTime();
    const end = Math.min(midnight + DAY_MS, to.getTime());
    total += countBefore(end - midnight) - countBefore(at - midnight);
    while (changeIndex < originals.length && originals[changeIndex]! < end) {
      const original = originals[changeIndex++]!;
      if (
        original >= at &&
        original % SECOND_MS === 0 &&
        expression.includesDate(new Date(original))
      ) {
        total--;
      }
    }
    if (end === to.getTime()) return total;
    from = new Date(midnight + lastTime);
  }
}

const FAR_FUTURE = new Date(8.64e15);

/** The schedule's first run strictly after `after`, changes applied. */
export function nextEffectiveRun(
  schedule: CronSchedule,
  changes: readonly ScheduleRunChange[],
  after: Date,
  firstCron?: Date | null,
): Date | null {
  return (
    effectiveRuns(schedule, changes, after, FAR_FUTURE, 1, firstCron)[0]?.at ??
    null
  );
}

/** Whether `at` is one of the schedule's cron times. */
export function isCronTime(schedule: CronSchedule, at: Date): boolean {
  return (
    computeNextRun({
      cron: schedule.cronExpression,
      timezone: schedule.timezone,
      from: new Date(at.getTime() - 1),
    })?.getTime() === at.getTime()
  );
}
