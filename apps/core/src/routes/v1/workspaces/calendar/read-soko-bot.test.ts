import { describe, expect, it } from "vitest";

import { prepareScheduleCron } from "@/lib/soko-bot/schedule-run-changes";

import { runTimes, upcomingRuns } from "./read-soko-bot";

const FROM = new Date("2026-06-01T00:00:00.000Z");
const TO = new Date("2026-06-08T00:00:00.000Z");

describe("runTimes", () => {
  it("starts at the range when the next run is before it", () => {
    const times = runTimes(
      {
        cronExpression: "0 12 * * *",
        timezone: "UTC",
        runOnce: false,
        nextRunAt: new Date("2026-05-20T12:00:00.000Z"),
        runChanges: [],
      },
      FROM,
      TO,
      100,
    );
    expect(times.map((t) => t.at.toISOString())).toEqual([
      "2026-06-01T12:00:00.000Z",
      "2026-06-02T12:00:00.000Z",
      "2026-06-03T12:00:00.000Z",
      "2026-06-04T12:00:00.000Z",
      "2026-06-05T12:00:00.000Z",
      "2026-06-06T12:00:00.000Z",
      "2026-06-07T12:00:00.000Z",
    ]);
  });

  it("stops at max runs for a schedule that runs every minute", () => {
    const times = runTimes(
      {
        cronExpression: "* * * * *",
        timezone: "UTC",
        runOnce: false,
        nextRunAt: FROM,
        runChanges: [],
      },
      FROM,
      TO,
      100,
    );
    expect(times).toHaveLength(100);
    expect(times[0]?.at).toEqual(FROM);
  });

  it("shows a one-time run only inside the range", () => {
    const once = (at: string) => ({
      cronExpression: "0 9 1 6 *",
      timezone: "UTC",
      runOnce: true,
      nextRunAt: new Date(at),
      runChanges: [],
    });
    expect(
      runTimes(once("2026-06-01T09:00:00.000Z"), FROM, TO, 1),
    ).toHaveLength(1);
    expect(runTimes(once("2026-06-08T00:00:00.000Z"), FROM, TO, 1)).toEqual([]);
  });

  it("shows nothing beyond the stored next run for a cron it cannot read", () => {
    expect(
      runTimes(
        {
          cronExpression: "nope",
          timezone: "UTC",
          runOnce: false,
          nextRunAt: FROM,
          runChanges: [],
        },
        FROM,
        TO,
        100,
      ),
    ).toEqual([]);
  });
});

describe("upcomingRuns", () => {
  const schedules = Array.from({ length: 10 }, (_, index) => ({
    id: `schedule-${index}`,
    cronExpression: "*/15 * * * *",
    timezone: "UTC",
    runOnce: false,
    nextRunAt: FROM,
    runChanges:
      index === 0
        ? [
            // Moved onto another cron time, and one skipped.
            {
              originalAt: new Date("2026-06-01T00:15:00.000Z"),
              scheduledAt: new Date("2026-06-01T00:30:00.000Z"),
            },
            {
              originalAt: new Date("2026-06-01T00:45:00.000Z"),
              scheduledAt: null,
            },
          ]
        : [],
  }));
  const key = (scheduleId: string, at: Date) =>
    `${at.toISOString()}|${scheduleId}`;

  it("computes about one page of runs, not a page per schedule, and keeps the page", () => {
    const limit = 1000;
    const runs = upcomingRuns(schedules, FROM, TO, limit + 1);
    // Every schedule walked a page on its own before: about 10 x 672 runs.
    const perSchedule = schedules.flatMap((schedule) =>
      runTimes(schedule, FROM, TO, limit + 2).map((run) =>
        key(schedule.id, run.at),
      ),
    );

    expect(perSchedule.length).toBeGreaterThan(6700);
    // Plus each schedule's run at `from` and the ties at the last time.
    expect(runs.length).toBeLessThanOrEqual(limit + 1 + 2 * schedules.length);
    expect(
      runs
        .map(({ schedule, run }) => key(schedule.id, run.at))
        .slice(0, limit + 1),
    ).toEqual(perSchedule.sort().slice(0, limit + 1));
  });

  it("keeps the same runs when a cursor falls inside a daylight saving transition", () => {
    const from = new Date("2026-10-03T08:00:00Z");
    const to = new Date("2026-10-03T18:00:00Z");
    const cursor = new Date("2026-10-03T15:32:00Z");
    const schedule = {
      ...schedules[1]!,
      timezone: "Australia/Lord_Howe",
      nextRunAt: from,
    };
    const running = [
      { ...schedule, expression: prepareScheduleCron(schedule, from) },
    ];
    const runs = upcomingRuns(running, from, to, 1000);
    const resumed = upcomingRuns(running, cursor, to, 1000, from);

    expect(resumed.map(({ run }) => run.at)).toEqual(
      runs.map(({ run }) => run.at).filter((at) => at >= cursor),
    );
  });
});
