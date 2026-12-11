import { describe, expect, it } from "vitest";

import {
  countEffectiveRuns,
  effectiveRuns,
  isCronTime,
  iterateEffectiveRuns,
  nextEffectiveRun,
  prepareScheduleCron,
} from "./schedule-run-changes";

// Daily at 09:00 UTC.
const DAILY = { cronExpression: "0 9 * * *", timezone: "UTC" };
const at = (iso: string) => new Date(iso);
const START = at("2026-06-01T00:00:00.000Z");
const END = at("2026-06-06T00:00:00.000Z");
const times = (runs: { at: Date; originalAt: Date }[]) =>
  runs.map((run) => [run.at.toISOString(), run.originalAt.toISOString()]);

describe("effectiveRuns", () => {
  it("is the cron when nothing changed", () => {
    expect(
      effectiveRuns(DAILY, [], START, END, 10).map((run) =>
        run.at.toISOString(),
      ),
    ).toEqual([
      "2026-06-01T09:00:00.000Z",
      "2026-06-02T09:00:00.000Z",
      "2026-06-03T09:00:00.000Z",
      "2026-06-04T09:00:00.000Z",
      "2026-06-05T09:00:00.000Z",
    ]);
  });

  it("drops a skipped later run and fires a moved one once, at its new time", () => {
    const runs = effectiveRuns(
      DAILY,
      [
        { originalAt: at("2026-06-03T09:00:00.000Z"), scheduledAt: null },
        // Wednesday's run moved before Tuesday's: order follows the new time.
        {
          originalAt: at("2026-06-04T09:00:00.000Z"),
          scheduledAt: at("2026-06-02T07:30:00.000Z"),
        },
      ],
      START,
      END,
      10,
    );
    expect(times(runs)).toEqual([
      ["2026-06-01T09:00:00.000Z", "2026-06-01T09:00:00.000Z"],
      ["2026-06-02T07:30:00.000Z", "2026-06-04T09:00:00.000Z"],
      ["2026-06-02T09:00:00.000Z", "2026-06-02T09:00:00.000Z"],
      ["2026-06-05T09:00:00.000Z", "2026-06-05T09:00:00.000Z"],
    ]);
  });

  it("keeps a run moved past `after` even when its own time is behind it", () => {
    const runs = effectiveRuns(
      DAILY,
      [
        {
          originalAt: at("2026-06-01T09:00:00.000Z"),
          scheduledAt: at("2026-06-03T18:00:00.000Z"),
        },
      ],
      at("2026-06-02T12:00:00.000Z"),
      END,
      2,
    );
    expect(times(runs)).toEqual([
      ["2026-06-03T09:00:00.000Z", "2026-06-03T09:00:00.000Z"],
      ["2026-06-03T18:00:00.000Z", "2026-06-01T09:00:00.000Z"],
    ]);
  });

  it("drops a run moved behind `after`: it already fired", () => {
    expect(
      times(
        effectiveRuns(
          DAILY,
          [
            {
              originalAt: at("2026-06-04T09:00:00.000Z"),
              scheduledAt: at("2026-06-01T10:00:00.000Z"),
            },
          ],
          at("2026-06-01T12:00:00.000Z"),
          END,
          10,
        ),
      ),
    ).toEqual([
      ["2026-06-02T09:00:00.000Z", "2026-06-02T09:00:00.000Z"],
      ["2026-06-03T09:00:00.000Z", "2026-06-03T09:00:00.000Z"],
      ["2026-06-05T09:00:00.000Z", "2026-06-05T09:00:00.000Z"],
    ]);
  });
});

describe("countEffectiveRuns", () => {
  it.each([
    ["UTC", "10,20 */15 * * * *", "2026-03-29T02:30:20.001Z"],
    ["Europe/Berlin", "*/15 2,3,7 * * *", "2026-03-29T02:30:00.001Z"],
    ["Asia/Kathmandu", "*/15 * L * *", "2026-03-31T02:30:00.001Z"],
    ["Europe/Berlin", "*/15 1,2,3 * * *", "2026-10-25T02:30:00.001Z"],
  ])("matches cron expansion in %s for %s", (timezone, cronExpression, end) => {
    const to = at(end);
    const after = new Date(to.getTime() - 3 * 24 * 60 * 60 * 1000);
    const schedule = { id: "schedule", timezone, cronExpression };
    const original = effectiveRuns(schedule, [], after, to, Infinity);
    const changes = [
      { originalAt: original[0]!.at, scheduledAt: null },
      { originalAt: original.at(-1)!.at, scheduledAt: after },
      {
        originalAt: new Date(after.getTime() - 1),
        scheduledAt: new Date(after.getTime() + 1),
      },
    ];
    const expected = effectiveRuns(schedule, changes, after, to, Infinity);
    const expression = prepareScheduleCron(schedule, after);

    expect(countEffectiveRuns(expression, timezone, changes, after, to)).toBe(
      expected.length,
    );
    expect([
      ...iterateEffectiveRuns(
        schedule,
        changes,
        after,
        to,
        undefined,
        expression,
      ),
    ]).toEqual(expected);
  });

  it("keeps advancing through a rollback that repeats part of an hour", () => {
    const schedule = {
      id: "schedule",
      cronExpression: "*/15 * * * *",
      timezone: "Pacific/Chatham",
    };
    const after = at("2026-04-04T13:00:00Z");
    const to = at("2026-04-04T14:00:00Z");
    const expression = prepareScheduleCron(schedule, after);
    const expanded = [
      ...iterateEffectiveRuns(schedule, [], after, to, undefined, expression),
    ];

    expect(expanded.map((run) => run.at.toISOString())).toEqual([
      "2026-04-04T13:15:00.000Z",
      "2026-04-04T13:30:00.000Z",
      "2026-04-04T13:45:00.000Z",
    ]);
    expect(
      countEffectiveRuns(expression, schedule.timezone, [], after, to),
    ).toBe(3);
  });
});

describe("nextEffectiveRun", () => {
  it("walks past skipped cron times to the next run that fires", () => {
    expect(
      nextEffectiveRun(
        DAILY,
        [
          { originalAt: at("2026-06-01T09:00:00.000Z"), scheduledAt: null },
          { originalAt: at("2026-06-02T09:00:00.000Z"), scheduledAt: null },
        ],
        START,
      ),
    ).toEqual(at("2026-06-03T09:00:00.000Z"));
  });
});

describe("isCronTime", () => {
  it("knows the schedule's own times", () => {
    expect(isCronTime(DAILY, at("2026-06-02T09:00:00.000Z"))).toBe(true);
    expect(isCronTime(DAILY, at("2026-06-02T09:30:00.000Z"))).toBe(false);
  });
});
